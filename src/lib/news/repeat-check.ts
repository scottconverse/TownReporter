/**
 * Is each new lead news the desk or the paper already has? (DUP-4, Dec 30 2026)
 *
 * The finder in dup-check.ts sends the model one long list and reads one long
 * reply. A replay of 15 real scans showed it misses about one repeat in four:
 * the list stopped at the newest 300 leads and 150 stories, and one cut-off or
 * oddly wrapped reply lost every answer in the scan. Here each new lead gets
 * its own short list of the most similar earlier items, picked from everything
 * in the match window, and the model judges one lead per call. The finder
 * still runs first, because it can name an earlier item that shares no words;
 * what it names joins that lead's short list. The model's answer here is final.
 */
import { throwIfJobAborted } from "./job-abort.ts";
import {
  collectSameStoryPromptData,
  DECIDE_FROM_THE_TEXT,
  earlierItemKey,
  jsonObjectsIn,
  parseSameStoryReply,
  readReason,
  SAME_STORY_SYSTEM,
  sameStoryPromptUser,
  type DupCheckCandidate,
  type DupCheckChat,
  type DupCheckOutcome,
  type DupCheckPair,
  type DupCheckPrinted,
  type SameStoryAnswer,
} from "./dup-check.ts";
import { sanitizeJsonLeaves } from "./storable-text.ts";
import { MATCHABLE_STATUSES, MATCH_LOOKBACK_DAYS, type MatchCandidateLead } from "./lead-match.ts";

/** Earlier items shown beside each new lead. */
export const REPEAT_NEAR = 12;
/** New leads judged in one call. With several, the model compared them with
 * each other and named the wrong earlier item. */
export const REPEAT_GROUP = 1;
/** Characters shown from the start of a printed story. */
const PRINTED_OPENING = 500;
/** Characters of facts shown for each item in the final question. */
const FINAL_FACTS = 1800;
/** For a slow model on this machine: fewer calls, a little less exact. */
export const REPEAT_LOCAL_GROUP = 6;
/** New leads per call of the long-list finder. */
export const REPEAT_FINDER_GROUP = 20;
export const REPEAT_MAX_TOKENS = 3000;
/** Calls in flight at once on a cloud model; a model on this machine gets one. */
export const REPEAT_CONCURRENCY = 4;

/** A busy server is asked again after these waits. */
const BUSY_WAITS_MS = [3_000, 10_000, 30_000];
const BUSY = /\b(429|503|529)\b|too many requests|rate.?limit|overloaded/i;

/** Waiting does not bring back an account that is used up. */
const USED_UP = /usage limit|quota|credit|billing/i;

export type RepeatRecord = {
  headline: string;
  /** What the lead repeats, null when it is new, "unchecked" when no answer came. */
  repeat_of: string | null;
  why: string;
};

export type RepeatCheckOutcome = DupCheckOutcome & {
  /** 0-based candidates that no model answered for. */
  unchecked: ReadonlySet<number>;
  foundNew: ReadonlyMap<number, ReadonlySet<string>>;
  records: RepeatRecord[];
};

/** The records as JSON that Postgres accepts. A headline cut in the middle of
 * an emoji leaves half a character, which jsonb refuses, and that would fail
 * the scan's whole write. */
export const repeatRecordsJson = (records: Iterable<RepeatRecord>): string =>
  JSON.stringify(sanitizeJsonLeaves([...records]), (_key, value: unknown) =>
    typeof value === "string" ? value.replace(/\p{Surrogate}/gu, "\uFFFD") : value,
  );

/* Two wordings of one question. Each misses a few repeats, and not the same
 * ones, so a lead is read once with each. */
const repeatSystem = (planRule: string): string => [
  "You are the copy desk's repeat checker for a local news site.",
  DECIDE_FROM_THE_TEXT,
  "Each new item comes with a list of earlier items that share words with it: stories already printed or already on the desk.",
  "For each new item decide whether one of ITS earlier items is about the SAME news: the same event, decision, announcement, notice, case or project step, so the editor would not run both. That earlier item must itself report the new item's main fact.",
  "It is a repeat when the words differ, when it comes from another outlet, when it covers a part of what the earlier item covered, or when it adds only a small detail (a price, an hour, a name, a quote, a sponsor).",
  "Mind the order in time. When the new item reports a step that comes AFTER everything its earlier items report (first planned, now done; first decided, now filed, opened or paid), it is NOT a repeat. When an earlier item already reports that step or one after it, the new item is a repeat." + planRule,
  "It is NOT a repeat when something new has happened since (a vote taken, a later session of a hearing, a ruling, an arrest, an opening, an official filing, a cancellation, a changed date or amount), when it is somebody's opinion, reaction or claim about earlier news, or when it is a different event, place, agency, date or person, even on the same topic or from the same newsletter.",
  "A yearly or repeating thing with a different date, holiday or year is not a repeat.",
  "Judge every new item you are given, echoing its n. First name the deciding fact in one short sentence, then decide.",
  'Reply with a JSON list only: [{"n": <item n>, "why": "<one short sentence>", "same_as": "<ref of the earlier item>" or null}]',
].join(" ");
export const REPEAT_SYSTEM = repeatSystem("");
export const REPEAT_SYSTEM_PLANS = repeatSystem(
  " An item about a vote, meeting or deadline that is still to come reports only the plan, so it is a repeat when an earlier item already gave that plan.",
);
/* Asked when the two looks differ: one lead beside the earlier item it may
 * repeat, with the facts of both. More looks at the same headlines did not
 * settle these leads; the facts do. */
export const REPEAT_FINAL_SYSTEM = [
  "You are the assignment editor of a local news site. One new lead came in, and the desk is not sure that it is news. You get the new lead and the earlier items that may already have it, each with its facts.",
  DECIDE_FROM_THE_TEXT,
  "Work in this order. Name the main fact of the new lead. Look for that fact in the earlier items, and name what they say about it. Then decide.",
  "It is a repeat when a reader of the earlier item already knows the main fact, also when the new lead uses other words, comes from another outlet, covers one part of the earlier item, announces again a date that was already given, or adds a small detail (an hour, a price, a name, a quote).",
  "It is not a repeat when the main fact itself is new: a vote, ruling, arrest, opening, cancellation or changed date that the earlier item could not know, or another event, place, agency or person. A yearly or repeating event on another date is not a repeat.",
  'Reply with JSON only: {"new_fact": "<the main fact of the new lead, short>", "earlier_says": "<what the earlier item says about that fact, short>", "why": "<one short sentence>", "same_as": "<ref of the earlier item>" or null}',
].join(" ");
export const isRepeatQuestion = (system: string): boolean =>
  system === REPEAT_SYSTEM || system === REPEAT_SYSTEM_PLANS || system === REPEAT_FINAL_SYSTEM;

type Target =
  | { kind: "lead"; leadId: number }
  | { kind: "printed"; slug: string }
  | { kind: "new"; candidate: number };

type Doc = {
  target: Target;
  date: string;
  headline: string;
  why: string;
  /** All we know of the item, for the final question. */
  facts: string;
  weights: Map<string, number>;
  norm: number;
};

const COMMON = new Set("the and for with from that this its are was were has have had into after will new says said who how why not but over".split(" "));

function wordsOf(text: string): Set<string> {
  const found = text.toLowerCase().replace(/[\u2018\u2019']/g, "").match(/[\p{L}\p{N}$.]{3,}/gu) ?? [];
  const out = new Set<string>();
  for (const raw of found) {
    const word = raw.replace(/\.+$/, "").replace(/(ing|ies|es|ed|s)$/, "");
    if (word.length > 2 && !COMMON.has(word)) out.add(word);
  }
  return out;
}

const factsOf = (parts: readonly unknown[]): string =>
  parts.map((part) => String(part ?? "").trim()).filter(Boolean).join(" / ").replace(/\s+/g, " ").slice(0, FINAL_FACTS);

/** Every earlier item each candidate may repeat, most similar first. */
export function nearestEarlierItems(input: {
  candidates: readonly DupCheckCandidate[];
  existing: readonly MatchCandidateLead[];
  printed: readonly DupCheckPrinted[];
}): Doc[][] {
  const cutoff = Date.now() - MATCH_LOOKBACK_DAYS * 86_400_000;
  const recent = (value: string | null | undefined) => {
    const time = Date.parse(value ?? "");
    return !Number.isFinite(time) || time >= cutoff;
  };
  const today = new Date().toISOString();
  type Draft = Omit<Doc, "weights" | "norm"> & { head: Set<string>; words: Set<string> };
  const draft = (target: Target, date: unknown, headline: unknown, why: unknown, facts: readonly unknown[], extra = ""): Draft => {
    const h = String(headline ?? "").trim();
    const w = String(why ?? "").trim();
    const day = date instanceof Date ? date.toISOString() : String(date ?? "");
    return { target, date: day.slice(0, 10), headline: h, why: w, facts: factsOf(facts), head: wordsOf(h), words: wordsOf(`${h} ${w} ${extra}`) };
  };
  const earlier = [
    ...input.existing
      .filter((lead) => MATCHABLE_STATUSES.has(lead.status) && recent(lead.created_at))
      .map((lead) => draft({ kind: "lead", leadId: lead.id }, lead.created_at, lead.headline, lead.why, [lead.why, lead.evidence])),
    ...input.printed
      .filter((story) => recent(story.published_at))
      .map((story) =>
        draft({ kind: "printed", slug: story.slug }, story.published_at, story.headline,
          [story.dek, String(story.body ?? "").replace(/\s+/g, " ").slice(0, PRINTED_OPENING)].filter(Boolean).join(" / "),
          [story.dek, story.body],
          `${story.lead_headline ?? ""} ${story.lead_why ?? ""}`)),
  ];
  const drafts = [
    ...earlier,
    ...input.candidates.map((lead, candidate) => draft({ kind: "new", candidate }, today, lead.headline, lead.why, [lead.why, lead.evidence])),
  ];
  const seenIn = new Map<string, number>();
  for (const doc of drafts) for (const word of doc.words) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);
  const docs: Doc[] = drafts.map(({ head, words, ...doc }) => {
    const weights = new Map<string, number>();
    let sum = 0;
    for (const word of words) {
      const weight = Math.log((drafts.length + 1) / seenIn.get(word)!) * (head.has(word) ? 2 : 1);
      weights.set(word, weight);
      sum += weight * weight;
    }
    return { ...doc, weights, norm: Math.sqrt(sum) || 1 };
  });
  return input.candidates.map((_, candidate) => {
    const me = docs[earlier.length + candidate]!;
    return docs
      .slice(0, earlier.length + candidate)
      .filter((doc) => doc.headline)
      .map((doc) => {
        let dot = 0;
        for (const [word, weight] of me.weights) dot += weight * (doc.weights.get(word) ?? 0);
        return { doc, score: dot / me.norm / doc.norm };
      })
      .sort((a, b) => b.score - a.score)
      .map(({ doc }) => doc);
  });
}

/** Runs `work` over `items`, a few at a time. */
async function inTurn<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(width, items.length)) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

const groupsOf = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Never throws. A lead with no answer is in `unchecked`, never read as "new". */
export async function runRepeatCheck(input: {
  candidates: readonly DupCheckCandidate[];
  existing: readonly MatchCandidateLead[];
  printed: readonly DupCheckPrinted[];
  /** What the word rule matched. Each joins its lead's short list, so the
   * answer here covers it too. */
  pairs?: readonly DupCheckPair[];
  chat: DupCheckChat;
  concurrency?: number;
  /** New leads judged in one call. */
  groupSize?: number;
  /** Ask twice and settle a difference with the final question, asked three times. Default true. */
  secondLook?: boolean;
  /** True once the editor cancelled the scan: no further call is made. */
  cancelled?: () => boolean;
  /** A seam for the tests. */
  wait?: (ms: number) => Promise<void>;
}): Promise<RepeatCheckOutcome> {
  const width = input.concurrency ?? REPEAT_CONCURRENCY;
  const wait = input.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const asked = input.candidates.flatMap((lead, index) => (String(lead.headline ?? "").trim() ? [index] : []));
  type Answer = { target: Target | null; why: string };
  const votes = new Map<number, Answer[]>(asked.map((candidate) => [candidate, []]));
  const finals = new Map<number, Answer[]>();
  let model: string | null = null;
  let lastError = "";
  /* A server that is down must not hold the scan for every lead in turn. The
   * finder and the judge count apart: a long list the server cannot take must
   * not stop the short questions. */
  type Breaker = { answered: number; failedInRow: number };
  const finder: Breaker = { answered: 0, failedInRow: 0 };
  const judging: Breaker = { answered: 0, failedInRow: 0 };
  const ask = async (system: string, user: string, breaker: Breaker): Promise<string | null> => {
    if (breaker.failedInRow >= (breaker.answered === 0 ? 2 : 4)) return null;
    for (const pause of [...BUSY_WAITS_MS, null]) {
      if (input.cancelled?.()) return null;
      try {
        const reply = await input.chat(system, user, REPEAT_MAX_TOKENS);
        if (reply.ok) {
          breaker.answered += 1;
          breaker.failedInRow = 0;
          model ??= reply.model ?? null;
          return reply.text;
        }
        lastError = reply.error;
      } catch (error) {
        throwIfJobAborted();
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (pause == null || !BUSY.test(lastError) || USED_UP.test(lastError)) break;
      await wait(pause);
    }
    breaker.failedInRow += 1;
    return null;
  };

  const ranked = nearestEarlierItems(input);
  const near = ranked.map((docs) => docs.slice(0, REPEAT_NEAR));
  for (const { candidate, kind, target } of input.pairs ?? []) {
    const matched = ranked[candidate]?.find((doc) =>
      doc.target.kind === "printed" ? kind === "printed" && doc.target.slug === target
        : doc.target.kind === "lead" && kind === "lead" && doc.headline === target.trim());
    if (matched && !near[candidate]!.includes(matched)) near[candidate]!.push(matched);
  }

  const all = collectSameStoryPromptData(input);
  if (all.leads.length || all.printed.length || all.items.length > 1) {
    await inTurn(groupsOf(all.items, REPEAT_FINDER_GROUP), width, async (items) => {
      const data = { ...all, items };
      const text = await ask(SAME_STORY_SYSTEM, sameStoryPromptUser(data), finder);
      if (text == null) return;
      for (const [candidate, answer] of parseSameStoryReply(text, data)) {
        const key = earlierItemKey(answer);
        if (near[candidate]!.some((doc) => earlierItemKey(doc.target) === key)) continue;
        const named = ranked[candidate]!.find((doc) => earlierItemKey(doc.target) === key);
        if (named) near[candidate]!.push(named);
      }
    });
  }

  /** One look at a few leads. The second look has the other wording and shows
   * the list from the other end. */
  const judge = async (group: readonly number[], number: number) => {
    const system = number ? REPEAT_SYSTEM_PLANS : REPEAT_SYSTEM;
    const order = (docs: Doc[]) => (number ? [...docs].reverse() : docs);
    const heard = new Set<number>();
    const refs = new Map<string, Target>();
    const user = JSON.stringify(
      group.map((candidate, position) => ({
        n: position + 1,
        headline: String(input.candidates[candidate]!.headline ?? "").trim(),
        why: String(input.candidates[candidate]!.why ?? "").trim(),
        near: order(near[candidate]!).map((doc, index) => {
          const ref = `${position + 1}${String.fromCharCode(97 + index)}`;
          refs.set(ref, doc.target);
          return { ref, date: doc.date, headline: doc.headline, why: doc.why };
        }),
      })),
    );
    const text = await ask(system, user, judging);
    if (text == null) return;
    for (const row of jsonObjectsIn(text)) {
      const n = Number(row.n);
      const candidate = group[n - 1];
      if (candidate == null || heard.has(candidate) || !("same_as" in row)) continue;
      const why = readReason(row.why);
      const ref = row.same_as == null ? "" : String(row.same_as).trim();
      let answer: Answer | null = null;
      if (!ref || /^(null|none)$/i.test(ref)) answer = { target: null, why };
      // A ref from another item's list, or one never sent, is not an answer.
      else if (refs.has(ref) && ref.startsWith(String(n))) answer = { target: refs.get(ref)!, why: why || "same story" };
      if (!answer) continue;
      heard.add(candidate);
      votes.get(candidate)!.push(answer);
    }
  };
  /** The final question about one lead whose two looks differ. */
  const settle = async (candidate: number) => {
    const named = votes.get(candidate)!.flatMap(({ target }) => (target ? [earlierItemKey(target)] : []));
    const docs = near[candidate]!.filter((doc) => named.includes(earlierItemKey(doc.target)));
    const lead = input.candidates[candidate]!;
    const text = await ask(REPEAT_FINAL_SYSTEM, JSON.stringify({
      new_lead: { date: new Date().toISOString().slice(0, 10), headline: String(lead.headline).trim(), facts: factsOf([lead.why, lead.evidence]) },
      earlier: docs.map(({ date, headline, facts }, index) => ({ ref: String.fromCharCode(97 + index), date, headline, facts })),
    }), judging);
    const row = text == null ? undefined : jsonObjectsIn(text).find((found) => "same_as" in found);
    if (!row) return;
    const ref = row.same_as == null ? "" : String(row.same_as).trim();
    const same = docs[ref.charCodeAt(0) - 97];
    const isNew = !ref || /^(null|none)$/i.test(ref);
    if (!isNew && (ref.length !== 1 || !same)) return;
    const why = readReason(row.why);
    finals.set(candidate, [
      ...(finals.get(candidate) ?? []),
      isNew ? { target: null, why } : { target: same!.target, why: why || "same story" },
    ]);
  };
  for (const candidate of asked)
    if (!near[candidate]!.length) votes.get(candidate)!.push({ target: null, why: "nothing earlier to compare" });
  const compared = asked.filter((candidate) => near[candidate]!.length);
  const size = input.groupSize ?? REPEAT_GROUP;
  const look = (candidates: readonly number[], number: number, groupSize = size) =>
    inTurn(groupsOf(candidates, groupSize), width, (group) => judge(group, number));
  const missing = () => asked.filter((candidate) => !votes.get(candidate)!.length);
  const split = (candidate: number) => {
    const repeats = votes.get(candidate)!.filter((answer) => answer.target).length;
    return repeats > 0 && repeats * 2 === votes.get(candidate)!.length;
  };
  await look(compared, 0);
  if (input.secondLook ?? true) {
    await look(compared, 1);
    const unsettled = compared.filter(split);
    await inTurn([...unsettled, ...unsettled, ...unsettled], width, settle);
  }
  // Ask once more, one at a time, for whatever came back cut off or unreadable.
  await look(missing(), 0, 1);

  /* The majority decides, and the final question overrules the looks. A
   * difference nobody settled counts as new: the lead shows in Open, where the
   * editor sees it. */
  const answers = new Map<number, Answer>();
  for (const [candidate, looks] of votes) {
    // One answer out of three is no majority.
    const settled = finals.get(candidate) ?? [];
    const given = settled.length > 1 ? settled : looks;
    if (!given.length) continue;
    const repeats = given.filter((answer) => answer.target);
    const isRepeat = repeats.length * 2 > given.length;
    // The looks may name different items. An item of this same scan may still be
    // dropped at filing, so an earlier lead or a printed story goes first.
    const named = repeats.find((answer) => answer.target!.kind !== "new") ?? repeats[0]!;
    answers.set(candidate, isRepeat ? named : given.find((answer) => !answer.target)!);
  }
  const unchecked = new Set(missing());
  const sameStory = new Map<number, SameStoryAnswer>();
  for (const [candidate, { target, why }] of answers) if (target) sameStory.set(candidate, { ...target, why });
  const label = (target: Target) =>
    target.kind === "new" ? `new item: ${String(input.candidates[target.candidate]?.headline ?? "").trim()}` : earlierItemKey(target);
  return {
    decisions: new Map(),
    model,
    failure: unchecked.size
      ? `repeat check got no answer for ${unchecked.size} of ${asked.length} leads${lastError ? `: ${lastError}` : ""}`
      : null,
    asked: asked.length,
    skipped: 0,
    sameStory,
    unchecked,
    foundNew: new Map(
      [...answers].flatMap(([candidate, { target }]) =>
        target ? [] : [[candidate, new Set(near[candidate]!.map((doc) => earlierItemKey(doc.target)))] as const],
      ),
    ),
    records: asked.map((candidate) => {
      const answer = answers.get(candidate);
      return {
        headline: String(input.candidates[candidate]!.headline ?? "").trim(),
        repeat_of: answer ? (answer.target ? label(answer.target) : null) : "unchecked",
        why: answer?.why ?? "",
      };
    }),
  };
}
