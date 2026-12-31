import { sanitizePublicUrls } from "./schema.ts";
import { storableText } from "./storable-text.ts";
import {
  AGENDA_PREVIEW_LABEL,
  isAgendaPreviewHeadline,
  isAgendaPreviewNewsPair,
  localDayInTimeZone,
  parseAgendaDigestBlocks,
} from "./agenda-preview.ts";
import { matchAgendaItemText } from "./agenda-item-match.ts";
import { scanHeadlineKey } from "./scan-batches.ts";
import { sourceIdentity } from "./url-guard.ts";
import { withStoryUrlsForListSources } from "./lead-source-page.ts";
import { noEventVerdict, standingPageStamp, type LeadEventFields } from "./lead-newsworthiness.ts";
import type { ScoreParts } from "./lead-score.ts";
import { OLD_NEWS_MARK, oldNewsDay, plainDay, withoutOldNewsReason } from "./page-date.ts";
import { earlierItemKey, type DupCheckOutcome } from "./dup-check.ts";
import {
  findMatchingLead,
  matchStrength,
  restatesSourcedFacts,
  MATCHABLE_STATUSES,
  newFactsIn,
  normalizeSourceUrl,
  sameStoryForMerge,
  type MatchCandidateLead,
  type NewsroomPlace,
} from "./lead-match.ts";

/**
 * The narrow slice of `Sql` (src/lib/db.ts) this module actually calls: the
 * tagged-template form only. Declared locally, with no `@/lib/db` import, so
 * this file -- and the integration test that exercises `fileScanLeads`
 * directly -- can run under plain `node --test` without a bundler resolving
 * the `@/*` path alias. The real `Sql` interface satisfies this structurally;
 * callers pass their own `getSql()` result straight through.
 */
export interface SqlTag {
  <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
}

/** A source the scan read this run: its row id, its own URL, and the pages it
 * read under it (feed items, linked agenda pages, newsletter issues). A page
 * also carries the article links it held, with their link text, so filing can
 * put a lead's own story page on `source_urls` when the model cited only the
 * list page (see `withStoryUrlsForListSources`, ./lead-source-page.ts). */
export type ScanReadSource = {
  id: number;
  url: string;
  extras?: { url: string }[];
  storyLinks?: { url: string; title: string }[];
};

function urlPath(identity: string): { host: string; path: string } {
  const slash = identity.indexOf("/");
  return slash < 0
    ? { host: identity, path: "" }
    : { host: identity.slice(0, slash), path: identity.slice(slash).toLowerCase() };
}

/**
 * Dynamic sources unit 1 (D169, spec 4b): which source a new lead came from.
 * The model returns only URLs, so the lead's URLs, in order, are matched to
 * the sources this run read:
 *   1. a lead URL that IS a page the scan read for a source (the source's own
 *      page or a page read under it) -- "the row it was reading";
 *   2. else the source on the same site whose path is the longest start of
 *      the lead URL's path (a lead on /local-news/x goes to /local-news);
 *   3. else any source read on that site, the first one;
 *   4. else null.
 * URLs are compared by `sourceIdentity` (host without www, path, no query).
 */
export function leadSourceId(leadUrls: readonly string[], read: readonly ScanReadSource[]): number | null {
  if (!read.length) return null;
  const ids = leadUrls.map(sourceIdentity).filter((id): id is string => Boolean(id));
  for (const id of ids) {
    for (const src of read) {
      const pages = [src.url, ...(src.extras ?? []).map((extra) => extra.url)];
      if (pages.some((page) => sourceIdentity(page) === id)) return src.id;
    }
  }
  for (const id of ids) {
    const lead = urlPath(id);
    let best: { id: number; length: number } | null = null;
    for (const src of read) {
      const identity = sourceIdentity(src.url);
      if (!identity) continue;
      const source = urlPath(identity);
      if (source.host !== lead.host) continue;
      const prefix = !source.path || lead.path === source.path || lead.path.startsWith(source.path + "/");
      const length = prefix ? source.path.length : -1;
      if (!best || length > best.length) best = { id: src.id, length };
    }
    if (best) return best.id;
  }
  return null;
}

function parseLeadSourceUrls(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

/** Union two source-URL lists, keeping every URL once, compared the way the
 * matcher compares them (normalizeSourceUrl) so a trailing slash or a `www.`
 * cannot smuggle in a second copy of the same page. Order: the existing lead's
 * URLs first, then anything the second sighting adds -- merging must never
 * drop a source an editor could need. */
function mergeSourceUrls(a: string[], b: string[]): string[] {
  const out = [...a];
  const seen = new Set(a.map(normalizeSourceUrl).filter(Boolean));
  for (const url of b) {
    const key = normalizeSourceUrl(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

/** One AI-returned lead, as parsed out of the scan model's JSON. */
export type ScanAiLead = {
  headline?: string;
  why?: string;
  topic?: string;
  source_urls?: string[];
  evidence?: string;
  newsworthiness?: number;
  /**
   * True when `topic` is the desk's fallback rather than the section the model
   * named (`parseScanResult`, ./schema.ts). Absent means the model chose the
   * section, which is what every caller written before this flag meant.
   */
  topicUnchosen?: boolean;
  /** The four-part score (./lead-score.ts); null or absent for a lead scored as one number. */
  scoreParts?: ScoreParts | null;
} & LeadEventFields;

/**
 * The lead-filing half of `performScanWork` (src/lib/news/desk.ts), pulled
 * out so it can be tested directly against a real scratch database without
 * spinning up a whole scan (fetch sources, call the AI, etc). For every
 * AI-returned lead that `findMatchingLead` (./lead-match.ts) finds is the
 * same story as something already in `existing`, `matchStrength` decides how
 * hard to trust that:
 *
 *   - "strong" -- stamp the existing row's resurfaced columns instead of
 *     inserting a duplicate (the original 0.6.1/0.6.4 behaviour). A killed
 *     match counts toward `resurfacedKilled`, an open (new/held/drafted)
 *     match toward `resurfacedOpen`.
 *   - "possible" (GauntletGate QA-1, round 3) -- lexical overlap real enough
 *     to flag but not strong enough to trust blindly (see matchStrength's
 *     doc comment for why a binary decision merged different agenda items).
 *     The candidate is filed as its own lead, but
 *     with `possible_duplicate_of` pointing at the existing lead so the
 *     editor -- not the matcher -- decides. A possible match to a killed
 *     lead starts held for review, rather than returning to NEW. Other
 *     possible matches start new. Counts toward `possibleMatched`.
 *     The existing row is NOT stamped.
 *   - no match at all -- insert as a plain new lead, same as before this
 *     feature existed.
 *
 * `existing` is mutated in place with each newly-inserted lead so two
 * AI-returned leads that are the same story within one scan don't both get
 * inserted.
 *
 * Unit AK items 1 and AK2 item 2 (2026-09-26) -- that promise used to hold
 * only for the "strong" tier. A pair the matcher flagged as "possible" fell
 * through to the insert below, so one story found twice in one scan run was
 * filed twice: leads 207 and 212, same city page, same second, one of them
 * later published while the other sat on the Queue under a "≈ PRINTED" badge.
 * Any candidate that `sameStoryForMerge` says is the same story as a lead THIS
 * RUN already inserted is now merged into it instead: the later sighting's
 * source URLs are unioned onto the row that already exists, `mergedSameScan`
 * is counted so the scan summary can say it happened, and no second row is
 * created.
 *
 * AK item 1 merged only "strong" pairs, which did NOT cover 207/212: with the
 * real 212 headline ("...to offer free evening meals beginning Oct. 2") the
 * pair scores 0.43 content-token Jaccard and is merely "possible". AK2 item 2
 * adds the evidence that actually decides it -- a shared page addressing ONE
 * story (`sharesStoryPageUrl`) -- and `sameStoryForMerge` states the rule and
 * the exclusions in full. A shared section front or a shared agenda/packet/
 * minutes document is deliberately NOT that evidence.
 *
 * The merge only ever looks at leads this call inserted -- never at a row an
 * editor has already seen, killed or held.
 *
 * Unit U26b (2026-09-30): `place` is the newsroom's own city/state/county, and
 * it is threaded to every matcher call below so this desk's region words are
 * its own (`getPaperPlace`, ./paper-settings.ts) and never the shipped
 * paper's. Omitted, the matcher uses the generic civic vocabulary only.
 *
 * Unit U28 (2026-09-30): `dupCheck` is the answer to the one question the
 * matcher cannot settle -- see ./dup-check.ts, which asks the desk's model
 * about every borderline pair in ONE batched call before this function runs.
 * Two things change when it is present:
 *
 *   - a "possible" match the check says is NOT the same story is not linked at
 *     all. The candidate files as a plain new lead, `possible_duplicate_of` and
 *     `dup_kind` stay null, and the Queue draws no chip. This is the ONLY
 *     behaviour in this function a verdict can remove, and it is a chip, not a
 *     row: nothing here merges, kills or hides anything (the operator's binding
 *     requirement, and dup-check.ts's header says the same).
 *   - a verdict that says the two ARE the same story, or that clears the chip
 *     against a published article, is recorded on the row it is about
 *     (migration 0113) with the model's own sentence, so the Queue can say WHY.
 *
 * A verdict is applied only to the candidate index it was reached for, and only
 * when the matcher this run agrees about who the other side is -- a stale or
 * mismatched verdict is simply not found and the word rule stands. Omitting
 * `dupCheck` is exactly the pre-U28 behaviour, which is what the check's own
 * failure path relies on: a call that failed, timed out or answered unusably
 * leaves this argument's decisions empty and files the scan by the word rule.
 *
 * Scan quality (2026-10-03): before any of the above, a candidate that is a
 * standing PAGE rather than a news EVENT is dropped -- the cheap rules and the
 * model's own `is_event` verdict, both in ./lead-newsworthiness.ts. The scan
 * had been filing obituaries indexes, directory pages and hours pages as leads;
 * an event is what makes a lead news (Galtung & Ruge 1965; Harcup & O'Neill
 * 2017), and a page watcher's news is the CHANGE to a standing page, never the
 * page (The Marshall Project's Klaxon). Dropped candidates are counted
 * (`standingPageDropped`, `noEventDropped`) and the first is named in
 * `firstDroppedReason` so the run can say what it left out and why.
 */
export async function fileScanLeads(
  sql: SqlTag,
  context: { userId: string; newsroomId?: number },
  newsroomId: number,
  runId: number,
  aiLeads: ScanAiLead[],
  existing: MatchCandidateLead[],
  place?: NewsroomPlace | null,
  dupCheck?: DupCheckOutcome | null,
  /*
    Scott, Oct 19 2026 (D162): a manual scan files each batch's leads as soon as
    that batch is read, so this function runs once per batch. `insertedEarlier`
    is the list of rows the SAME scan filed in earlier calls; a candidate is
    merged into one of them exactly as it is merged into a row this call filed
    (`mergedSameScan`), and every row this call files is appended to it.
  */
  insertedEarlier?: MatchCandidateLead[],
  /*
    Dynamic sources unit 1 (D169): the sources this run read. Each NEW lead
    gets `leads.source_id` from them (`leadSourceId`) and one `produced-lead`
    observation for that source. Absent: nothing is recorded, as before.
  */
  readSources?: readonly ScanReadSource[],
  /*
    Item 1 (scan reread): the AGENDA ITEMS digest(s) the batch that produced
    each lead carried, keyed by scanHeadlineKey of the model's headline, plus
    the paper's timezone and (for tests) today's local day YYYY-MM-DD. When a
    digest item for a not-yet-past meeting matches the lead's headline/summary,
    the "Agenda preview:" label is enforced here instead of being left to the
    model's compliance. Optional: absent means no labelling, exactly as before.
  */
  agendaContext?: {
    digestsByHeadline?: ReadonlyMap<string, string>;
    timezone?: string;
    today?: string;
  },
  /* Dec 29 2026: the day of each page this scan opened (page-date.ts). A lead
     whose pages are all old is filed HELD with the reason first in its `why`.
     Absent: nothing is held for age, as before. */
  pageAges?: { read: ReadonlyMap<string, string | null>; today: string },
): Promise<{
  leadsCreated: number;
  resurfacedKilled: number;
  resurfacedOpen: number;
  /** QA-1 round 3: candidates filed (not discarded) because matchStrength
   * judged the overlap "possible" rather than "strong" -- see
   * matchStrength's doc comment in ./lead-match.ts. Included in
   * `leadsCreated`. */
  possibleMatched: number;
  /** Unit AK item 2: candidates filed HELD, linked to a KILLED lead, because
   * the finding carries facts that killed lead did not have (`newFactsIn`,
   * ./lead-match.ts) -- a story the editor killed has developed, so it is back
   * on the desk with the old kill reason next to it rather than discarded.
   * Included in `leadsCreated`; the killed row is also stamped, which is what
   * makes "Came back N times" true on its row. */
  developingFiled: number;
  /** QA-1: the headline of the first AI-returned candidate this call
   * discarded as a STRONG match, so the caller can name it in the scan
   * summary rather than let a merge -- right or wrong -- pass with no
   * trace. A "possible" match is never discarded -- it is filed -- so it
   * never sets this. */
  firstDiscardedHeadline?: string;
  /** Unit AK item 1: how many AI-returned candidates were the same story as
   * a lead this same run had already inserted, and were merged into it
   * instead of becoming a second row for one story. Not included in
   * `leadsCreated`. */
  mergedSameScan: number;
  /** Unit U28: candidates the desk's duplicate check cleared -- the matcher
   * rated the pair "possible", the model read both and said they are not the
   * same story, so no `possible_duplicate_of` link and no chip. Counted
   * separately from `possibleMatched` (which is links actually made) so the
   * scan's own arithmetic still adds up: these file as plain new leads.
   * Always 0 when no check ran. */
  dupCheckCleared: number;
  /** Candidates filed HELD because the same-story finder matched a printed
   * story (or the old pair check's printed verdict did). Included in
   * `leadsCreated`; kept separate from `possibleMatched` and
   * `developingFiled` so each filed row contributes to exactly one of the
   * summary's non-new categories. */
  dupCheckHeld: number;
  /** Candidates dropped as standing pages by the cheap rules in
   * ./lead-newsworthiness.ts (an obituaries index, a directory/index, a
   * projects index, an events listing) -- a page that exists, not an event.
   * Not filed, not counted in `leadsCreated`. */
  standingPageDropped: number;
  /** Candidates the model itself said were not news events (`is_event: false`)
   * and that no cheap rule caught. Not filed; not counted in `leadsCreated`. */
  noEventDropped: number;
  /** Leads filed HELD because every page they cite is old. Included in
   * `leadsCreated`, and in no other non-new category. */
  oldNewsHeld: number;
  /** Leads the repeat check got no answer for. Filed as usual, and marked. */
  repeatUnchecked: number;
  firstOldNews?: { headline: string; day: string };
  /** The first dropped candidate's headline and the one-line reason, so the
   * scan summary can tell the editor what the pass deliberately left out. */
  firstDroppedReason?: { headline: string; reason: string };
  /**
   * FC18: every headline this call actually FILED, in filing order. The scan
   * summary names one example beside the "filed as new" count, and that
   * example has to be a title the editor can find in the Queue. Before this,
   * the only headline to hand was `firstDiscardedHeadline` -- a candidate the
   * run had just DISCARDED as a repeat -- and the summary printed it under
   * "filed as new", which is how the 2026-10-11 walk read a grand-reopening
   * title that was not in the newest filed set. The caller checks its example
   * against this list rather than trusting that the two agree.
   */
  filedHeadlines: string[];
}> {
  let leadsCreated = 0;
  let resurfacedKilled = 0;
  let resurfacedOpen = 0;
  let possibleMatched = 0;
  let developingFiled = 0;
  let mergedSameScan = 0;
  let dupCheckCleared = 0;
  let dupCheckHeld = 0;
  let standingPageDropped = 0;
  let noEventDropped = 0;
  let oldNewsHeld = 0;
  let repeatUnchecked = 0;
  let firstOldNews: { headline: string; day: string } | undefined;
  let firstDiscardedHeadline: string | undefined;
  let firstDroppedReason: { headline: string; reason: string } | undefined;
  /* Leads THIS call inserted, newest last. A candidate is only ever merged
   * into one of these -- see sameStoryForMerge's doc comment for why a row an
   * editor has already seen is never touched. */
  const insertedThisRun: MatchCandidateLead[] = [];
  /* The row each candidate of THIS call became: an inserted row, or the row
   * an earlier candidate was merged into. The same-story finder's N<ref> is
   * only useful if the later candidate can find that row again. A candidate
   * that was stamped points at the lead it was stamped onto. One that was
   * dropped has no entry, so an N ref to it is never guessed. */
  const filedByCandidate = new Map<number, MatchCandidateLead>();
  /* Unit U28: this candidate's 0-based position in `aiLeads`, which is how the
   * duplicate check keys its verdicts (dup-check.ts's `collectDupPairs` numbers
   * the same list the same way). Counted at the top of the loop, before every
   * `continue`, so a skipped or merged candidate cannot shift the numbering for
   * the candidates after it. */
  let candidateIndex = -1;

  for (const lead of aiLeads) {
    candidateIndex += 1;
    /*
      Sanitize ONCE, at the top, and read from these locals for the rest of the
      loop -- matching included.

      These are the fields a model wrote, and the insert at the bottom of this
      loop is where they become Postgres `text`. A NUL in any one of them does
      not spoil one field: Postgres refuses the whole statement with "invalid
      byte sequence for encoding UTF8: 0x00", that fails the transaction, and
      the entire scan -- every lead it found, every source it touched -- is lost
      to one stray byte the model emitted. SCAN-001.

      Doing it here rather than at the insert matters for the matching too: the
      candidates this loop compares against (`existing`) were read back from
      the database and are therefore already clean, so a candidate still
      carrying its NUL is not the same string the desk matched on.

      `storableText`, not `postgresText`: this is model-written editorial text,
      not captured evidence, so the byte is dropped rather than turned into a
      visible U+FFFD. See storable-text.ts for the policy.
    */
    let headline = storableText(lead.headline);
    const why = storableText(lead.why ?? "");
    const topic = storableText(lead.topic ?? "council");
    const evidence = storableText(lead.evidence ?? "");
    /*
      G26-HP-2 (walk 2026-11-19): a lead filed only against the front or list
      page it was read on gave the editor nowhere to check the story. The scan
      already fetched that page and kept the article links it carried; for a
      list page, filing now adds the one link whose text plainly names this
      lead's story, ahead of the list page, and keeps the list page too. No
      clear match, no addition -- see withStoryUrlsForListSources.
    */
    const candidateUrls = sanitizePublicUrls(
      withStoryUrlsForListSources(headline, sanitizePublicUrls(lead.source_urls), readSources ?? []),
    );

    /*
      The headline is judged AFTER cleaning, not before.

      A headline the model wrote out of C0 bytes alone -- a NUL and a BEL, two
      characters rather than none -- is not empty, so the trim check that used
      to sit at the top of this loop passed it. `storableText` then dropped
      both bytes, so the row filed below carried headline `""`: a lead on the
      Queue with nothing to read, counted as one the run found. Nothing about
      such a candidate is usable, so it is skipped the way every other unusable
      model lead is skipped -- no row, no count, nothing for an editor to open.

      This is SCAN-001's sibling. The NUL is gone either way; here the whole
      candidate was nothing but NUL.

      It also has to be `headline` and not `lead.headline`: the string matched
      against `existing` a few lines below must be the string that would be
      stored.
    */
    if (!headline.trim()) continue;

    /*
      Item 1: the "Agenda preview:" prefix used to be only a request in the
      prompt. Enforce it deterministically here, from the AGENDA ITEMS digest
      the batch actually carried: prepend the label when the lead's headline or
      summary matches an item of a meeting that has not passed. Never double
      an existing label, and never label unrelated news or a past meeting from
      the same digest. The digest is keyed by the headline the model returned.
    */
    if (!isAgendaPreviewHeadline(headline)) {
      const digests = agendaContext?.digestsByHeadline?.get(scanHeadlineKey(headline));
      if (digests) {
        const today =
          agendaContext?.today ??
          localDayInTimeZone(new Date(), agendaContext?.timezone ?? "UTC");
        const leadText = `${headline} ${why}`;
        const matchesUpcomingItem = parseAgendaDigestBlocks(digests).some(
          (block) =>
            block.meetingDate != null &&
            block.meetingDate >= today &&
            block.items.some(
              (item) => matchAgendaItemText(leadText, `${block.header} ${item}`, place) !== null,
            ),
        );
        if (matchesUpcomingItem) headline = `${AGENDA_PREVIEW_LABEL} ${headline}`;
      }
    }

    /*
      Is this a news EVENT, or a page that exists?

      Two layers, cheapest first, both in ./lead-newsworthiness.ts:

      1. The cheap deterministic rules (an obituaries index, a directory/index
         page, a projects index, an events listing) run first, on the cleaned
         headline and the sanitized URLs. A page that exists has no event, so
         it is dropped here with no model tokens spent and no lead row.
      2. The model's own verdict (`is_event: false`) drops the rest that the
         patterns could not settle. Only an explicit false counts -- a reply
         written before the field existed files exactly as it always did.

      Both sit BEFORE the merge and match steps on purpose: a dropped page must
      not resurface a killed lead, merge into a sibling, or draw a duplicate
      chip. Dropping is counted, not silent: `firstDroppedReason` reaches the
      scan summary so the editor can read what the pass left out and why
      (Reuters Tracer's explainability rule, ./lead-newsworthiness.ts).
    */
    const pageStamp = standingPageStamp({ headline, source_urls: candidateUrls });
    const verdict = pageStamp ? { reason: pageStamp.reason } : noEventVerdict(lead);
    if (verdict) {
      if (pageStamp) standingPageDropped += 1;
      else noEventDropped += 1;
      firstDroppedReason ??= { headline, reason: verdict.reason };
      continue;
    }

    const oldDay = pageAges
      ? oldNewsDay({
          urls: candidateUrls,
          eventDate: lead.event_date,
          read: pageAges.read,
          today: pageAges.today,
        })
      : null;
    /* A fresh sighting of a story this scan held as old: it is news after all.
       A row held for another reason too (a possible repeat) stays held. */
    const releaseOldNews = async (row: MatchCandidateLead) => {
      if (!pageAges || oldDay) return;
      const [filed] = await sql<{ why: string | null; possible_duplicate_of: number | null; dup_ai_printed_same: boolean | null }>`
        select why, possible_duplicate_of, dup_ai_printed_same from leads
        where id = ${row.id} and newsroom_id = ${newsroomId} and status = 'held'
      `;
      const current = filed?.why ?? "";
      const plain = withoutOldNewsReason(current);
      if (plain === current) return;
      const status = filed!.possible_duplicate_of != null || filed!.dup_ai_printed_same === true ? "held" : "new";
      await sql`
        update leads set why = ${plain}, status = ${status}
        where id = ${row.id} and newsroom_id = ${newsroomId}
      `;
      row.status = status;
      oldNewsHeld -= 1;
    };

    const sibling = [...(insertedEarlier ?? []), ...insertedThisRun].find((prior) =>
      sameStoryForMerge({ headline, source_urls: candidateUrls, topic }, prior, place),
    );
    if (sibling) {
      const merged = mergeSourceUrls(sibling.source_urls, candidateUrls);
      await sql`
          update leads set source_urls = ${JSON.stringify(merged)}
          where id = ${sibling.id} and newsroom_id = ${newsroomId}
        `;
      // Same object as the one in `existing`: keeping it in step means a third
      // sighting later in this run sees the union, not the first URL list.
      sibling.source_urls = merged;
      await releaseOldNews(sibling);
      filedByCandidate.set(candidateIndex, sibling);
      mergedSameScan += 1;
      continue;
    }

    const matchId = findMatchingLead({ headline, source_urls: candidateUrls, topic }, existing, place);

    let possibleDuplicateOf: number | null = null;
    let initialStatus = "new";
    let dupKind: "possible" | "developing" | null = null;
    /* The one non-new bucket this row belongs to. The summary subtracts each
     * bucket once; a row can carry both a lead link and a printed verdict, so
     * the first (word-rule / developing) reason owns the count rather than
     * letting one row make `filedNew` go negative. */
    let filedCategory: "possible" | "developing" | "repeat" | "old" | null = null;
    // The headline this candidate actually matched, kept for the verdict
    // lookup below (`matched` itself does not outlive the block).
    let matchedHeadline: string | null = null;

    /*
      DUP-4 (Dec 30 2026): the repeat check's "same news" decides whatever the
      word rule thought. Before this, any weak word match, even to an unrelated
      lead, threw the answer away. The AI is sometimes wrong, so a repeat only
      it saw is held with its reason, never dropped. A strong word match
      settles a lead only when the repeat check did not call it new beside that
      same item ("21st Avenue" in a crash and in a crossing's reopening). Once the repeat check has said anything about a
      lead (a repeat, new, or no answer), no weaker rule below may drop that
      lead or fold it into another row.
    */
    const wordMatch = matchId != null ? existing.find((l) => l.id === matchId)! : null;
    /* The pair check sees one pair and no dates. When the repeat check compared
     * the lead with that same earlier item and called it new, a pair-check yes
     * neither holds the lead nor is stored: the lead files open and keeps its
     * chip for the editor. */
    const comparedWith = dupCheck?.foundNew?.get(candidateIndex);
    const calledNewBeside = (row: MatchCandidateLead) =>
      comparedWith != null &&
      (comparedWith.has(earlierItemKey({ kind: "lead", leadId: row.id })) ||
        [...filedByCandidate].some(
          ([candidate, filed]) => filed.id === row.id && comparedWith.has(earlierItemKey({ kind: "new", candidate })),
        ));
    const calledNew = wordMatch != null && calledNewBeside(wordMatch);
    const ruled =
      comparedWith != null ||
      dupCheck?.unchecked?.has(candidateIndex) === true ||
      dupCheck?.sameStory?.has(candidateIndex) === true;
    const settledByWords =
      wordMatch != null &&
      matchStrength(
        { headline, source_urls: candidateUrls, topic },
        { headline: wordMatch.headline, source_urls: wordMatch.source_urls, topic: wordMatch.topic },
        place,
      ) === "strong" && !calledNew;
    const sameStory = settledByWords ? null : dupCheck?.sameStory?.get(candidateIndex) ?? null;
    const repeatOf =
      sameStory?.kind === "new"
        ? filedByCandidate.get(sameStory.candidate) ?? null
        : sameStory?.kind === "lead"
          ? existing.find((lead) => lead.id === sameStory.leadId && MATCHABLE_STATUSES.has(lead.status)) ?? null
          : null;
    if (repeatOf) {
      possibleDuplicateOf = repeatOf.id;
      dupKind = "possible";
      if (isAgendaPreviewNewsPair(headline, repeatOf.headline)) {
        /* A preview and the news lead about the same item are two rows for the
         * editor to compare, linked by the possible-duplicate chip. */
        if (repeatOf.status === "killed") initialStatus = "held";
      } else {
        initialStatus = "held";
        if (repeatOf.status === "killed" && newFactsIn({ headline, why, evidence }, repeatOf, place)) dupKind = "developing";
        if ([...(insertedEarlier ?? []), ...insertedThisRun].includes(repeatOf)) {
          const merged = mergeSourceUrls(repeatOf.source_urls, candidateUrls);
          await sql`
              update leads set source_urls = ${JSON.stringify(merged)}
              where id = ${repeatOf.id} and newsroom_id = ${newsroomId}
            `;
          repeatOf.source_urls = merged;
          await releaseOldNews(repeatOf);
        }
      }
      filedCategory = initialStatus === "held" && dupKind === "possible" ? "repeat" : dupKind;
    }

    if (wordMatch && !repeatOf) {
      const matched = wordMatch;
      matchedHeadline = matched.headline;
      const previewNewsPair = isAgendaPreviewNewsPair(headline, matched.headline);
      if (previewNewsPair) {
        /*
         * Item 3: a preview and a news lead about the same agenda item are
         * linked by the deterministic item matcher, never merged or stamped
         * away, and never unlinked by a pair-check "no" -- the preview was
         * filed from the agenda, the news lead from the article, and both
         * belong on the desk with the "Possible duplicate - compare" chip.
         * The verdict is still recorded below. Other pairs keep every rule
         * they had.
         */
        possibleDuplicateOf = matched.id;
        if (matched.status === "killed") initialStatus = "held";
        dupKind = "possible";
        filedCategory = "possible";
      } else if (settledByWords) {
        // Unit AK item 2: a strong match against a KILLED lead is normally
        // discarded -- only the stamp below moves. When the new finding says
        // something the killed lead never said, that would drop a real
        // development, so it is filed for review instead (still stamped, so
        // the killed row's "came back" count stays true).
        const killedWithNewFacts =
          matched.status === "killed" &&
          newFactsIn({ headline, why, evidence }, matched, place);
        await sql`
            update leads
            set resurfaced_count = resurfaced_count + 1,
                last_resurfaced_at = now(),
                last_resurfaced_scan_run_id = ${runId}
            where id = ${matchId} and newsroom_id = ${newsroomId}
          `;
        if (killedWithNewFacts) {
          possibleDuplicateOf = matched.id;
          initialStatus = "held";
          dupKind = "developing";
          filedCategory = "developing";
        } else {
          if (matched.status === "killed") resurfacedKilled += 1;
          else resurfacedOpen += 1;
          firstDiscardedHeadline ??= headline;
          filedByCandidate.set(candidateIndex, matched);
          continue;
        }
      } else {
        /*
          "possible" (or, defensively, a null that findMatchingLead's looser
          rule somehow disagreed with) -- file it, linked to the match, do NOT
          stamp the existing row.

          R2 item 1: two verdicts carve out of that default. A "same" with no
          new fact is a resurfacing and is stamped (below). A "not the same" is
          cleared and files plain (U28, next paragraph). Only a "same" WITH a
          new fact -- or no verdict at all -- files the linked row this tier
          was written for.

          U28: unless the desk's duplicate check read both and said they are
          not the same story. Then the link is not made at all -- no
          `possible_duplicate_of`, no `dup_kind`, no "Possible duplicate ·
          compare" chip -- and the candidate files as the plain new lead the
          words could not prove it was not. The row still records the verdict
          and its sentence (below), so "why is this one not linked?" is
          answerable from the row itself.

          The verdict is looked up by THIS candidate's position AND the
          matched lead's headline, so a verdict reached for a different pair
          -- or for a target this run matched differently -- is not found, and
          the word rule stands. See dup-check.ts.

          L2 of the pre-merge audit: the headline half of that sentence was
          stated in the comment and not done in the code. The map is keyed by
          candidate index, and two candidates cannot collide, but the TARGET
          can differ -- `collectDupPairs` records the headline it matched
          against, and this loop matches independently. Comparing them is what
          makes "the verdict is about the pair we are filing" a property of the
          code rather than of the ordering.
        */
        const leadAnswer = dupCheck?.decisions.get(candidateIndex)?.lead ?? null;
        const verdict =
          leadAnswer && leadAnswer.headline === matched.headline ? leadAnswer.verdict : null;
        /* Oct 31 2026 (dev run 107, lead 976): a "no" is not believed when the
         * candidate cites the lead's own source and restates every dated or
         * counted fact in the lead's headline. It files held and linked, and
         * the "no" stays on the row. See restatesSourcedFacts. */
        const noOverruled =
          verdict != null &&
          !verdict.same &&
          restatesSourcedFacts(headline, candidateUrls, matched.headline, matched.source_urls, place);
        if (verdict && !verdict.same && !noOverruled) {
          dupCheckCleared += 1;
        } else if (verdict && verdict.same && !ruled && !newFactsIn({ headline, why, evidence }, matched, place)) {
          /*
            R2 item 1 (2026-10-03): the word rule rates the pair "possible", and
            the desk's duplicate check then READ BOTH and answered "same story"
            -- and the finding carries no fact the existing row did not already
            state. Filing it anyway puts one story on the desk twice: the live
            run did that for 8 of 19 filed leads, each of them a repeat of a lead
            already on the desk or in the paper.

            So this is the case the "possible" tier was waiting for, spelled out:
            a verdict of `same` with no genuinely new fact is a RESURFACING, and
            a resurfacing is a stamp, not a row. The existing lead's
            `resurfaced_count` goes up and its `last_resurfaced_at` moves, exactly
            as the "strong" tier does above, and nothing is filed.

            What still files: a verdict of `same` where `newFactsIn` finds an
            anchor the existing row does not state -- a new date, a different
            amount, a number that moved (`newFactsIn`, ./lead-match.ts). That is
            a development of a story the desk already has, and a development is
            worth a row (filed below, linked and held as before). A reworded
            headline, a fresh source URL, or extra background is NOT a new fact:
            the anchors are dates/amounts/counts, so a paraphrase folds to the
            same tokens and lands here, in the stamp.

            Nor is a lead the repeat check has read (`ruled`, DUP-4): that lead is
            filed below, held when the pair check says yes, so a wrong yes loses
            nothing.

            No verdict at all (`null`) is not this case: the desk did not ask,
            and "did not ask" must never be read as "same" -- see dup-check.ts.
          */
          await sql`
            update leads
            set resurfaced_count = resurfaced_count + 1,
                last_resurfaced_at = now(),
                last_resurfaced_scan_run_id = ${runId}
            where id = ${matchId} and newsroom_id = ${newsroomId}
          `;
          if (matched.status === "killed") resurfacedKilled += 1;
          else resurfacedOpen += 1;
          firstDiscardedHeadline ??= headline;
          filedByCandidate.set(candidateIndex, matched);
          continue;
        } else {
          possibleDuplicateOf = matched.id;
          // DUP-4: "possible" is a few shared words ("21st Avenue"). When the
          // repeat check compared the two and called the lead new, those words
          // do not hold it, also when the older lead was killed.
          if ((matched.status === "killed" && !calledNew) || (verdict?.same && !calledNew) || noOverruled) initialStatus = "held";
          dupKind = "possible";
          filedCategory = (verdict?.same && !calledNew) || noOverruled ? "repeat" : "possible";
        }
      }
    }

    /*
      U28: the duplicate check's verdict on this candidate's borderline pairs,
      if the desk asked about them. `decision` is undefined for every candidate
      the check did not cover -- no borderline pair, past the pair cap, or a
      scan whose check failed -- and then all eight columns stay null, which is
      what leaves the word rule exactly as it was (see dup-check.ts's header:
      "the desk did not ask" and "the model said no" must never be the same
      stored value).

      `dup_ai_target` is the headline of the lead the link's verdict is about,
      written even when the verdict is what cleared the link, so the row keeps
      its own answer to "not linked to what?".
    */
    const decision = dupCheck?.decisions.get(candidateIndex);
    // L2 of the audit, the same guard the link above applies: a verdict for a
    // target this run did not match is not this row's verdict, and recording it
    // would put another pair's answer in `dup_ai_same`/`dup_ai_target`.
    const leadAnswer = decision?.lead ?? null;
    const matchedVerdict = leadAnswer && leadAnswer.headline === matchedHeadline ? leadAnswer.verdict : null;
    // A yes the repeat check overruled is not this row's answer.
    const leadVerdict = matchedVerdict?.same && calledNew ? null : matchedVerdict;
    const printedOverruled =
      decision?.printed != null &&
      decision.printed.verdict.same &&
      comparedWith?.has(earlierItemKey({ kind: "printed", slug: decision.printed.slug })) === true;
    const pairPrintedVerdict = printedOverruled ? null : decision?.printed?.verdict ?? null;
    const directLeadAnswer = repeatOf ? sameStory : null;
    /* The repeat check reads more than the pair check does, so its yes stands
     * over a pair-check "no" about any printed story. */
    const directPrintedAnswer = sameStory?.kind === "printed" ? sameStory : null;
    const printedVerdict = directPrintedAnswer ? null : pairPrintedVerdict;

    /* A printed match is a hold, never an Open-list duplicate. This applies to
     * the old pair check's yes and to the repeat check's. */
    if (printedVerdict?.same === true || directPrintedAnswer) {
      initialStatus = "held";
      if (filedCategory !== "developing") filedCategory = "repeat";
    }

    /*
      G26-DU-1 (2026-11-03): one story, filed two or three times in ONE run.

      Scan 97 filed leads 837, 853 and 858 for the Lyons school ranking. Every
      one of them was a "possible duplicate" of the same older lead 782 -- two
      from `svvsd.org/feed/`, one from the article -- and none of them was
      merged with the others. The same-story finder above could not catch them:
      they share no STORY page (a feed is an index page, see isIndexPageUrl)
      and their wording is only a "possible" match, so sameStoryForMerge said
      no to every pair.

      What those sightings DO share is the older lead they all restate. Two
      rows this run filed against the same prior story are two rows for one
      story -- the editor's Queue then shows the same finding two or three
      times and must kill each copy by hand. So a candidate that is about to be
      filed LINKED to an older lead (a "possible" match, or a development the
      duplicate check found) is folded into any row this run already filed
      against that SAME lead: its source URLs are unioned onto the kept row
      (nothing is dropped), `mergedSameScan` is counted, and no row is written.

      Deliberately NOT covered: two in-run sightings that are only a prose
      "possible" match of each other with no older lead in common and no shared
      story page. Merging those is exactly the pair QA-1 spent three rounds
      proving are different stories (NEG-7 east/west county schools, NEG-8
      ambulance/brush truck -- see sameStoryForMerge's doc comment), and they
      share a meeting page, not a story. Today's behaviour for them is two
      linked rows, which is still what they get.

      Across runs nothing changes: a later scan's sighting is still filed as its
      own lead carrying `possible_duplicate_of` for the editor to judge. This
      rule only ever looks at rows this scan run filed -- never at a row an
      editor has already seen.

      DUP-4: a lead the repeat check has ruled on is never folded here. The
      check compared it with the other rows of its own scan, so its answer is
      the better one, and a fold would drop the lead without a trace.
    */
    if (possibleDuplicateOf != null && !ruled) {
      const twin = [...(insertedEarlier ?? []), ...insertedThisRun].find(
        (prior) => prior.possible_duplicate_of === possibleDuplicateOf,
      );
      if (twin && !isAgendaPreviewNewsPair(headline, twin.headline)) {
        const merged = mergeSourceUrls(twin.source_urls, candidateUrls);
        await sql`
            update leads set source_urls = ${JSON.stringify(merged)}
            where id = ${twin.id} and newsroom_id = ${newsroomId}
          `;
        twin.source_urls = merged;
        await releaseOldNews(twin);
        filedByCandidate.set(candidateIndex, twin);
        mergedSameScan += 1;
        continue;
      }
    }

    const aiModel = decision || directLeadAnswer || directPrintedAnswer ? (dupCheck?.model ?? null) : null;
    const aiCheckedAt = decision || directLeadAnswer || directPrintedAnswer ? new Date().toISOString() : null;

    if (oldDay) {
      initialStatus = "held";
      filedCategory = "old";
      firstOldNews ??= { headline, day: oldDay };
    }
    const filedWhy = oldDay
      ? `${OLD_NEWS_MARK}the source page is dated ${plainDay(oldDay)}. ${why}`
      : why;

    const urls = JSON.stringify(candidateUrls);
    const inserted = await sql<{ id: number; status: string; headline: string }>`
        insert into leads (user_id, newsroom_id, scan_run_id, headline, why, topic, source_urls, evidence, newsworthiness, score_parts, status, possible_duplicate_of, topic_unchosen, dup_kind,
          dup_ai_same, dup_ai_why, dup_ai_target,
          dup_ai_printed_same, dup_ai_printed_why, dup_ai_printed_slug,
          dup_ai_model, dup_ai_checked_at)
        values (
          ${context.userId}, ${newsroomId}, ${runId}, ${headline.slice(0, 180)},
          ${filedWhy.slice(0, 800)},
          ${topic.slice(0, 40)},
          ${urls},
          ${evidence.slice(0, 2000)},
          ${Number(lead.newsworthiness) || 0},
          ${lead.scoreParts ? JSON.stringify(lead.scoreParts) : null},
          ${initialStatus},
          ${possibleDuplicateOf},
          ${lead.topicUnchosen === true},
          ${dupKind},
          ${directLeadAnswer ? true : leadVerdict ? leadVerdict.same : null},
          ${storableText((directLeadAnswer ?? leadVerdict)?.why ?? "").slice(0, 400) || null},
          ${storableText(repeatOf ? repeatOf.headline : leadVerdict ? leadAnswer!.headline : "").slice(0, 180) || null},
          ${printedVerdict ? printedVerdict.same : directPrintedAnswer ? true : null},
          ${printedVerdict ? storableText(printedVerdict.why).slice(0, 400) || null : directPrintedAnswer ? storableText(directPrintedAnswer.why).slice(0, 400) || null : null},
          ${directPrintedAnswer?.slug ?? (printedVerdict ? decision!.printed!.slug : null)},
          ${aiModel ? storableText(aiModel).slice(0, 120) : null},
          ${aiCheckedAt}
        )
        returning id, status, headline
      `;
    leadsCreated += 1;
    if (filedCategory === "possible") possibleMatched += 1;
    else if (filedCategory === "developing") developingFiled += 1;
    else if (filedCategory === "repeat") dupCheckHeld += 1;
    else if (filedCategory === "old") oldNewsHeld += 1;
    if (dupCheck?.unchecked?.has(candidateIndex)) {
      repeatUnchecked += 1;
      await sql`update leads set repeat_unchecked = true where id = ${inserted[0]!.id}`;
    }
    const sourceId = readSources ? leadSourceId(candidateUrls, readSources) : null;
    if (sourceId != null) {
      await sql`update leads set source_id = ${sourceId} where id = ${inserted[0]!.id}`;
      await sql`
        insert into source_observations (newsroom_id, source_id, kind, note, lead_id, scan_run_id, observed_by)
        values (${newsroomId}, ${sourceId}, 'produced-lead', ${inserted[0]!.headline.slice(0, 200)}, ${inserted[0]!.id}, ${runId}, 'scan')
      `;
    }
    const insertedRow: MatchCandidateLead = {
      id: inserted[0]!.id,
      status: inserted[0]!.status,
      headline: inserted[0]!.headline,
      topic,
      source_urls: candidateUrls,
      created_at: new Date().toISOString(),
      // `== null` rather than the sanitized "" on purpose: a model that wrote
      // no `why` at all must still read as absent here, exactly as before.
      why: lead.why == null ? null : why,
      evidence: lead.evidence == null ? null : evidence,
      // G26-DU-1: carried on the in-memory row so a later sighting in this
      // same run (or, for a batched scan, in a later batch) can see which
      // older lead this one was filed against.
      possible_duplicate_of: possibleDuplicateOf,
    };
    existing.push(insertedRow);
    insertedThisRun.push(insertedRow);
    insertedEarlier?.push(insertedRow);
    filedByCandidate.set(candidateIndex, insertedRow);
  }

  return {
    leadsCreated,
    resurfacedKilled,
    resurfacedOpen,
    possibleMatched,
    developingFiled,
    mergedSameScan,
    dupCheckCleared,
    dupCheckHeld,
    firstDiscardedHeadline,
    standingPageDropped,
    noEventDropped,
    firstDroppedReason,
    oldNewsHeld,
    repeatUnchecked,
    firstOldNews,
    // FC18: the rows this call inserted, in order -- the only set a "filed as
    // new" example may be drawn from.
    filedHeadlines: insertedThisRun.map((row) => row.headline),
  };
}

export type ScanFilingCounts = Awaited<ReturnType<typeof fileScanLeads>>;

/** The empty tally a scan starts from before its first batch is filed. */
export function emptyScanFilingCounts(): ScanFilingCounts {
  return {
    leadsCreated: 0,
    resurfacedKilled: 0,
    resurfacedOpen: 0,
    possibleMatched: 0,
    developingFiled: 0,
    mergedSameScan: 0,
    dupCheckCleared: 0,
    dupCheckHeld: 0,
    firstDiscardedHeadline: undefined,
    standingPageDropped: 0,
    noEventDropped: 0,
    firstDroppedReason: undefined,
    oldNewsHeld: 0,
    repeatUnchecked: 0,
    firstOldNews: undefined,
    filedHeadlines: [],
  };
}

/**
 * D162: one scan's filing done in several calls (one per batch, then the final
 * commit) adds up to the receipt one call would have written. Counts are summed,
 * the "first" headlines keep the earliest, and filed headlines keep filing order.
 */
export function addScanFilingCounts(a: ScanFilingCounts, b: ScanFilingCounts): ScanFilingCounts {
  return {
    leadsCreated: a.leadsCreated + b.leadsCreated,
    resurfacedKilled: a.resurfacedKilled + b.resurfacedKilled,
    resurfacedOpen: a.resurfacedOpen + b.resurfacedOpen,
    possibleMatched: a.possibleMatched + b.possibleMatched,
    developingFiled: a.developingFiled + b.developingFiled,
    mergedSameScan: a.mergedSameScan + b.mergedSameScan,
    dupCheckCleared: a.dupCheckCleared + b.dupCheckCleared,
    dupCheckHeld: a.dupCheckHeld + b.dupCheckHeld,
    firstDiscardedHeadline: a.firstDiscardedHeadline ?? b.firstDiscardedHeadline,
    standingPageDropped: a.standingPageDropped + b.standingPageDropped,
    noEventDropped: a.noEventDropped + b.noEventDropped,
    firstDroppedReason: a.firstDroppedReason ?? b.firstDroppedReason,
    oldNewsHeld: a.oldNewsHeld + b.oldNewsHeld,
    repeatUnchecked: a.repeatUnchecked + b.repeatUnchecked,
    firstOldNews: a.firstOldNews ?? b.firstOldNews,
    filedHeadlines: [...a.filedHeadlines, ...b.filedHeadlines],
  };
}

export { parseLeadSourceUrls };
