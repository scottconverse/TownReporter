import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { fileScanLeads, type SqlTag } from "./lead-filing.ts";
import { parseDupCheckReply, SAME_STORY_SYSTEM, type DupCheckChat, type DupCheckOutcome, type DupCheckPair, type DupCheckPrinted } from "./dup-check.ts";
import { matchStrength, type MatchCandidateLead } from "./lead-match.ts";
import { isRepeatQuestion, REPEAT_FINAL_SYSTEM, repeatRecordsJson, runRepeatCheck } from "./repeat-check.ts";
import { printedDupChip, repeatHoldReason, scanDecisionsSentence } from "./desk-copy.ts";

/*
 * DUP-4 (Dec 30 2026). Each case below is a way the check failed on a real
 * scan, or a way it was attacked on purpose. The measure of how WELL the model
 * judges is the replay of 23 real scans, not this file.
 */

const PLACE = { city: "Longmont", state: "Colorado", county: "Boulder" };
const noWait = async () => {};
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

type Shown = { n: number; headline: string; near: { ref: string; headline: string; facts?: string }[]; facts?: string };
type Final = { new_lead: { headline: string; facts: string }; earlier: Shown["near"] };

/** Judges by a rule on the text shown; the long-list finder answers nothing. */
const judging = (pick: (item: Shown) => string | null, seen: Shown[] = []): DupCheckChat =>
  async (system, user) => {
    if (system === SAME_STORY_SYSTEM) return { ok: true, text: "[]" };
    assert.ok(isRepeatQuestion(system));
    if (system === REPEAT_FINAL_SYSTEM) {
      const { new_lead, earlier } = JSON.parse(user) as Final;
      const item: Shown = { n: 0, ...new_lead, near: earlier };
      seen.push(item);
      return { ok: true, text: JSON.stringify({ why: "same facts", same_as: pick(item) }), model: "deepseek" };
    }
    const items = JSON.parse(user) as Shown[];
    seen.push(...items);
    return {
      ok: true,
      text: JSON.stringify(items.map((item) => ({ n: item.n, why: "same thing", same_as: pick(item) }))),
      model: "deepseek",
    };
  };
const refOf = (item: Shown, part: string) => item.near.find((row) => row.headline.includes(part))?.ref ?? null;

const lead = (id: number, headline: string, why = "", days = 3): MatchCandidateLead => ({
  id, status: "new", headline, why, topic: "news", source_urls: [`https://example.com/${id}`], created_at: daysAgo(days),
});
const found = (headline: string, why = "") => ({
  headline, why, topic: "news", source_urls: [`https://example.org/${encodeURIComponent(headline)}`],
});

function makeSql(db: PGlite): SqlTag {
  return async <T>(parts: TemplateStringsArray, ...values: unknown[]) =>
    (await db.query<T>(parts.reduce((out, part, i) => out + (i ? `$${i}` : "") + part, ""), values)).rows;
}

async function file(candidates: ReturnType<typeof found>[], existing: MatchCandidateLead[], outcome: DupCheckOutcome) {
  const db = new PGlite();
  try {
    await db.exec(`create table leads (
      id serial primary key, user_id text, newsroom_id integer, scan_run_id integer,
      headline text, why text, topic text, source_urls text, evidence text,
      newsworthiness integer, score_parts jsonb, status text, possible_duplicate_of integer,
      topic_unchosen boolean, resurfaced_count integer default 0, last_resurfaced_at timestamptz,
      last_resurfaced_scan_run_id integer, dup_kind text,
      dup_ai_same boolean, dup_ai_why text, dup_ai_target text,
      dup_ai_printed_same boolean, dup_ai_printed_why text, dup_ai_printed_slug text,
      dup_ai_model text, dup_ai_checked_at timestamptz, repeat_unchecked boolean not null default false
    ); alter sequence leads_id_seq restart with 5000;`);
    const sql = makeSql(db);
    const result = await fileScanLeads(sql, { userId: "u" }, 1, 1, candidates, [...existing], PLACE, outcome);
    const rows = await sql<{
      id: number; headline: string; status: string; possible_duplicate_of: number | null;
      dup_ai_same: boolean | null; dup_ai_why: string | null; dup_ai_printed_same: boolean | null; repeat_unchecked: boolean;
    }>`select * from leads order by id`;
    return { result, rows };
  } finally {
    await db.close();
  }
}

describe("what the repeat check reads", () => {
  it("shows an older item that 400 newer ones would have pushed off the long list", async () => {
    const seen: Shown[] = [];
    const old = lead(1, "RTD board forms an ad hoc paratransit committee", "", 50);
    const newer = Array.from({ length: 400 }, (_, i) => lead(i + 2, `Unrelated club ${i} meets on Tuesday`, "", 1));
    const outcome = await runRepeatCheck({
      candidates: [found("RTD creates paratransit oversight committee")],
      existing: [...newer, old],
      printed: [],
      chat: judging((item) => refOf(item, "ad hoc"), seen),
    });
    assert.deepEqual(outcome.sameStory?.get(0), { kind: "lead", leadId: 1, why: "same thing" });
  });

  it("finds a printed story through the words of the lead it came from", async () => {
    const printed: DupCheckPrinted[] = [{
      slug: "a", headline: "A quieter way to cross town", dek: "The bridge opens.", published_at: daysAgo(4),
      lead_headline: "Longmont opens Boston Avenue footbridge",
    }];
    const outcome = await runRepeatCheck({
      candidates: [found("Boston Avenue footbridge now open")], existing: [], printed,
      chat: judging((item) => refOf(item, "quieter")),
    });
    assert.equal(outcome.sameStory?.get(0)?.kind, "printed");
  });

  it("shows the start of a printed story, where the repeated fact often is", async () => {
    const seen: Shown[] = [];
    await runRepeatCheck({
      candidates: [found("Judge halts the Red Hill spraying")], existing: [],
      printed: [{ slug: "a", headline: "Drones over the hill", dek: "A plan stops.", published_at: daysAgo(4), body: "A federal judge\n\nstopped the spraying." }],
      chat: judging(() => null, seen),
    });
    assert.match(JSON.stringify(seen), /A plan stops\. \/ A federal judge stopped the spraying\./);
  });

  it("shows the item the word rule matched, also past the twelfth place", async () => {
    const near = Array.from({ length: 14 }, (_, i) => lead(i + 1, `Longmont picks a new flag design number ${i}`));
    const seen: Shown[] = [];
    await runRepeatCheck({
      candidates: [found("Longmont picks a new flag design")], existing: [...near, lead(99, "Crash on 21st Avenue")], printed: [],
      pairs: [{ key: "k", id: 1, candidate: 0, kind: "lead", headline: "", why: "", otherHeadline: "", otherWhy: "", target: "Crash on 21st Avenue" }],
      chat: judging(() => null, seen),
    });
    assert.equal(seen[0]!.near.length, 13);
    assert.ok(refOf(seen[0]!, "Crash"));
  });

  it("files a lead open when the AI calls it new beside a killed lead with a few shared words", async () => {
    const killed = { ...lead(486, "Pickup and Motorcycle in 'Serious' Crash on North Longmont's 21st Avenue"), status: "killed" };
    const news = found("21st Avenue Railroad Crossing to Reopen Nov. 25 After Quiet Zone Work");
    const answer = await runRepeatCheck({ candidates: [news], existing: [killed], printed: [], chat: judging(() => null) });
    assert.equal((await file([news], [killed], answer)).rows[0]!.status, "new");
    const silent = await runRepeatCheck({ candidates: [news], existing: [killed], printed: [], wait: noWait, chat: async () => ({ ok: false, error: "down" }) });
    assert.equal((await file([news], [killed], silent)).rows[0]!.status, "held");
    // The same two items, rated a strong match by the words.
    const strong = { ...news, topic: "transportation", source_urls: ["https://longmontcolorado.gov/news/21st-railroad-crossing-reopen-nov-25/", "https://www.longmontcolorado.gov/"] };
    const crash = { ...killed, topic: "public-safety", source_urls: ["https://www.dailycamera.com/news/crime-public-safety/"] };
    const read = await runRepeatCheck({ candidates: [strong], existing: [crash], printed: [], chat: judging(() => null) });
    assert.equal(matchStrength(strong, crash, PLACE), "strong");
    assert.equal((await file([strong], [crash], read)).rows[0]!.status, "new");
  });

  it("gives an item the finder names a place on the short list, even with no shared word", async () => {
    const existing = [
      lead(1, "Deputies take suspect into custody"),
      ...Array.from({ length: 30 }, (_, i) => lead(i + 2, `Sheriff arrests man number ${i}`)),
    ];
    const chat: DupCheckChat = async (system, user) =>
      system === SAME_STORY_SYSTEM
        ? { ok: true, text: '[{"n":1,"same_as":"L1","why":"same arrest"}]' }
        : judging((item) => refOf(item, "custody"))(system, user, 1);
    const outcome = await runRepeatCheck({ candidates: [found("Sheriff arrests man, 39")], existing, printed: [], chat });
    assert.deepEqual(outcome.sameStory?.get(0), { kind: "lead", leadId: 1, why: "same thing" });
  });

  it("compares each new lead with every earlier one of a 200-lead scan, never a later one", async () => {
    const seen: Shown[] = [];
    const candidates = Array.from({ length: 200 }, (_, i) => found(`Fire at mill number ${100 + (i % 100)}`));
    const outcome = await runRepeatCheck({
      candidates, existing: [], printed: [],
      chat: judging((item) => item.near.find((row) => row.headline === item.headline)?.ref ?? null, seen),
    });
    assert.equal(outcome.unchecked.size, 0);
    assert.equal(outcome.sameStory?.size, 100);
    for (const [candidate, answer] of outcome.sameStory!)
      assert.deepEqual([candidate, answer.kind === "new" && answer.candidate], [candidate, candidate - 100]);
  });
});

describe("when the model answers badly or not at all", () => {
  const candidates = [found("Council adopts the flag"), found("Library closes at 5 p.m."), found("Dog bites courier")];
  const existing = [lead(1, "Council adopts new flag"), lead(2, "Library closing early"), lead(3, "Courier bitten by dog")];
  const check = (chat: DupCheckChat, more = {}) =>
    runRepeatCheck({ candidates, existing, printed: [], chat, wait: noWait, ...more });

  it("keeps the whole answers of a cut-off reply and asks again for the rest", async () => {
    let cut = 0;
    const chat: DupCheckChat = async (system, user, max) => {
      if (system === SAME_STORY_SYSTEM) return { ok: true, text: "[]" };
      if ((JSON.parse(user) as Shown[]).length > 1 && cut++ === 0)
        return { ok: true, text: '[{"n":1,"why":"same flag","same_as":"1a"},{"n":2,"why":"the libr' };
      return judging(() => null)(system, user, max);
    };
    const outcome = await check(chat, { groupSize: 6, secondLook: false });
    assert.equal(outcome.sameStory?.get(0)?.why, "same flag");
    assert.equal(outcome.unchecked.size, 0);
  });

  it("reads one object per line with no list around them", async () => {
    const chat: DupCheckChat = async (system) => ({
      ok: true,
      text: system === SAME_STORY_SYSTEM ? "" : '{"n":1,"why":"a","same_as":null}\n{"n":2,"why":"b {c}","same_as":"2a"}\n{"n":3,"why":"c","same_as":"null"}',
    });
    const outcome = await check(chat, { groupSize: 6 });
    assert.equal(outcome.unchecked.size, 0);
    assert.deepEqual([...outcome.sameStory!.keys()], [1]);
  });

  for (const [name, text] of [
    ["an empty reply", ""],
    ["prose", "They all look new to me."],
    ["a ref nobody sent", '[{"n":1,"why":"x","same_as":"L77"}]'],
    ["an answer about another item", '[{"n":9,"why":"x","same_as":null}]'],
    ["no decision", '[{"n":1,"why":"x"}]'],
  ] as const)
    it(`counts ${name} as not checked, never as new`, async () => {
      const outcome = await check(async () => ({ ok: true, text }));
      assert.equal(outcome.unchecked.size, 3);
      assert.match(outcome.failure!, /no answer for 3 of 3/);
      assert.deepEqual(outcome.records.map((row) => row.repeat_of), ["unchecked", "unchecked", "unchecked"]);
    });

  for (const [given, held] of [
    ["yes yes", true], ["no no", false], ["yes no yes no yes", true], ["no yes no yes no", false], ["no yes yes yes yes", true],
    ["yes no no yes yes", true], ["yes no yes no no", false],
  ] as const)
    it(`two looks, and the final question when they differ: ${given}`, async () => {
      const says = given.split(" ");
      let look = 0;
      const outcome = await runRepeatCheck({
        candidates: [candidates[0]!], existing, printed: [], wait: noWait,
        chat: judging((item) => (says[look++] === "yes" ? refOf(item, "new flag") : null)),
      });
      assert.equal(look, says.length);
      assert.equal(outcome.sameStory?.get(0)?.kind === "lead", held);
      assert.equal(outcome.foundNew.has(0), !held);
    });

  it("asks the final question about the named item only, with the facts of both", async () => {
    const seen: Shown[] = [];
    let look = 0;
    await runRepeatCheck({
      candidates: [{ ...found("Longmont picks a new flag"), evidence: "The council chose the design on Tuesday." }],
      existing: [{ ...lead(1, "Longmont chooses new flag"), evidence: "The vote was 6-1." }, lead(2, "Longmont flag survey closes")],
      printed: [], wait: noWait, chat: judging((item) => (look++ ? refOf(item, "chooses") : null), seen),
    });
    assert.equal(seen.length, 5);
    assert.deepEqual(seen[4]!.near.map((row) => row.headline), ["Longmont chooses new flag"]);
    assert.match(seen[4]!.near[0]!.facts!, /6-1/);
    assert.match(seen[4]!.facts!, /on Tuesday/);
  });

  it("asks in two wordings and shows the list from the other end the second time", async () => {
    const systems: string[] = [];
    const seen: Shown[] = [];
    const answer = judging(() => null, seen);
    await runRepeatCheck({
      candidates: [found("Longmont picks a new flag")], printed: [], wait: noWait,
      existing: [lead(1, "Longmont picks new flag"), lead(2, "Longmont flag survey closes"), lead(3, "Longmont council meets")],
      chat: async (system, user, max) => { if (isRepeatQuestion(system)) systems.push(system); return answer(system, user, max); },
    });
    assert.equal(new Set(systems).size, 2);
    const [first, second] = seen.map((item) => item.near.map((row) => row.headline));
    assert.equal(first!.length, 3);
    assert.deepEqual(second, [...first!].reverse());
  });

  it("names the printed story when one look names an item of the same scan", async () => {
    let look = 0;
    const outcome = await runRepeatCheck({
      candidates: [found("Longmont picks a new flag"), found("Longmont council picks its new flag")], existing: [], wait: noWait, concurrency: 1,
      printed: [{ slug: "flag", headline: "Longmont chooses a new flag", published_at: daysAgo(2) }],
      chat: judging((item) => (item.headline.includes("council") ? refOf(item, look++ ? "chooses" : "picks a new") : null)),
    });
    assert.equal(outcome.sameStory?.get(1)?.kind, "printed");
  });

  it("does not hold a lead on one final answer out of three", async () => {
    let look = 0;
    let final = 0;
    const answer = judging((item) => (look++ ? refOf(item, "new flag") : null));
    const outcome = await runRepeatCheck({
      candidates: [candidates[0]!], existing, printed: [], wait: noWait,
      chat: async (system, user, max) =>
        system === REPEAT_FINAL_SYSTEM && final++ ? { ok: true, text: "I cannot say" } : answer(system, user, max),
    });
    assert.equal(final, 3);
    assert.equal(outcome.sameStory?.size, 0);
  });

  it("keeps a lead open when nobody answers the final question", async () => {
    let look = 0;
    const answer = judging((item) => (look++ ? refOf(item, "new flag") : null));
    const outcome = await runRepeatCheck({
      candidates: [candidates[0]!], existing, printed: [], wait: noWait,
      chat: async (system, user, max) => (system === REPEAT_FINAL_SYSTEM ? { ok: true, text: "I cannot say" } : answer(system, user, max)),
    });
    assert.equal(outcome.sameStory?.size, 0);
    assert.equal(outcome.unchecked.size, 0);
  });

  it("waits and asks again when the server is busy", async () => {
    let calls = 0;
    const waits: number[] = [];
    const outcome = await check(
      async (system, user, max) =>
        ++calls % 2 ? { ok: false, error: "429 Too many requests" } : judging(() => null)(system, user, max),
      { concurrency: 1, wait: async (ms: number) => void waits.push(ms) },
    );
    assert.equal(outcome.unchecked.size, 0);
    assert.ok(waits.length >= 3);
  });

  it("does not wait for an account that is used up", async () => {
    const waits: number[] = [];
    const outcome = await check(async () => ({ ok: false, error: "429 you have reached your monthly usage limit" }), {
      wait: async (ms: number) => void waits.push(ms),
    });
    assert.equal(waits.length, 0);
    assert.equal(outcome.unchecked.size, 3);
  });

  it("stops asking a server that is down, and never throws", async () => {
    let calls = 0;
    const outcome = await runRepeatCheck({
      candidates: Array.from({ length: 60 }, (_, i) => found(`Item ${i} about the mill`)),
      existing, printed: [], concurrency: 1, wait: noWait,
      chat: async () => { calls += 1; throw new Error("connect ECONNREFUSED"); },
    });
    assert.equal(calls, 4, "two long lists, then two short questions");
    assert.equal(outcome.unchecked.size, 60);
  });

  it("asks nothing more once the editor cancels", async () => {
    let calls = 0;
    await check(
      async (system, user, max) => { calls += 1; return judging(() => null)(system, user, max); },
      { concurrency: 1, cancelled: () => calls >= 2 },
    );
    assert.equal(calls, 2);
  });

  it("still judges each lead when the server cannot take the long list", async () => {
    const outcome = await runRepeatCheck({
      candidates: Array.from({ length: 60 }, (_, i) => found(`Item ${i} about the mill`)),
      existing, printed: [], concurrency: 1, wait: noWait,
      chat: async (system, user, max) =>
        system === SAME_STORY_SYSTEM ? { ok: false, error: "request too large" } : judging(() => null)(system, user, max),
    });
    assert.equal(outcome.unchecked.size, 0);
  });

  it("says which earlier items a new lead was compared with", async () => {
    const outcome = await check(judging(() => null));
    assert.deepEqual([...outcome.foundNew.get(1)!].sort(), ["lead 1", "lead 2", "lead 3", "new 0"]);
  });

  it("keeps the answers it has when the model is lost half way", async () => {
    let calls = 0;
    const outcome = await check(
      async (system, user, max) =>
        ++calls > 2 ? { ok: false, error: "model switched off" } : judging((item) => item.near[0]!.ref)(system, user, max),
      { concurrency: 1 },
    );
    assert.equal(outcome.sameStory?.size, 1);
    assert.equal(outcome.unchecked.size, 2);
  });
});

describe("what the answer does to the row", () => {
  it("a weak word match to an unrelated lead does not cancel the answer", async () => {
    const existing = [
      lead(2615, "St. Vrain Valley Schools posts Unified Champion Schools national attention item", "Two schools were named."),
      lead(2717, "Teacher pipeline featured in Washington Post series", "The P-TEACH program is featured."),
    ];
    const { rows } = await file(
      [found("St. Vrain Valley Schools posts P-TEACH national media attention item", "The feed says P-TEACH got national attention.")],
      existing,
      { decisions: new Map(), model: "m", failure: null, asked: 1, skipped: 0,
        sameStory: new Map([[0, { kind: "lead", leadId: 2717, why: "same feature" }]]) },
    );
    assert.equal(rows[0]!.status, "held");
    assert.equal(rows[0]!.possible_duplicate_of, 2717);
    assert.equal(rows[0]!.dup_ai_same, true);
    assert.equal(repeatHoldReason(rows[0]!), "Held as a repeat. same feature");
  });

  it("keeps a row for every repeat of one lead, so a wrong answer loses nothing", async () => {
    const { rows } = await file(
      [found("Workers rally over cuts"), found("Union protests at county building")],
      [lead(7, "Boulder County layoffs draw protest")],
      { decisions: new Map(), model: "m", failure: null, asked: 2, skipped: 0,
        sameStory: new Map([0, 1].map((i) => [i, { kind: "lead" as const, leadId: 7, why: "same protest" }])) },
    );
    assert.deepEqual(rows.map((row) => [row.status, row.possible_duplicate_of]), [["held", 7], ["held", 7]]);
  });

  it("files an unchecked lead open and marks it", async () => {
    const { rows, result } = await file([found("Dog bites courier"), found("Library closes at 5 p.m.")], [], {
      decisions: new Map(), model: null, failure: "down", asked: 2, skipped: 0, unchecked: new Set([1]),
    });
    assert.deepEqual(rows.map((row) => [row.status, row.repeat_unchecked]), [["new", false], ["new", true]]);
    assert.equal(result.repeatUnchecked, 1);
    assert.equal(
      scanDecisionsSentence({ standingPageDropped: 0, noEventDropped: 0, repeatsStamped: 0, repeatUnchecked: 1 }),
      "The AI did not answer, so 1 new lead was not checked for repeats.",
    );
  });
});

describe("an older rule against the repeat check", () => {
  const old = lead(20, "Longmont council has two closed-door executive sessions on the books for late September", "They are Sept. 22 and Sept. 29, eight days apart.");
  old.source_urls = ["https://longmontleader.com/agenda/sept-council"];
  const again = {
    ...found("Council books two executive sessions in eight days -- Sept. 22 and Sept. 29 -- with packets already posted"),
    source_urls: ["https://longmontleader.com/agenda/sept-council"],
  };
  const pairYes = new Map([[0, { lead: { headline: old.headline, verdict: { same: true, why: "same sessions" } } }]]);
  const base = { model: "m", failure: null, asked: 1, skipped: 0 };
  const shown = (...keys: string[]) => new Map([[0, new Set(keys)]]);

  it("control: with no repeat check, a pair-check yes stamps the lead away", async () => {
    const { rows } = await file([again], [old], { ...base, decisions: pairYes });
    assert.equal(rows.length, 0);
  });

  it("new, compared with that item: files open, and the overruled yes is not stored", async () => {
    const { rows } = await file([again], [old], { ...base, decisions: pairYes, foundNew: shown("lead 20") });
    assert.deepEqual([rows[0]!.status, rows[0]!.possible_duplicate_of, rows[0]!.dup_ai_same], ["new", 20, null]);
  });

  it("new, but never compared with that item: the pair-check yes holds it", async () => {
    const { rows, result } = await file([again], [old], { ...base, decisions: pairYes, foundNew: shown("lead 99") });
    assert.deepEqual([rows[0]!.status, rows[0]!.possible_duplicate_of, rows[0]!.dup_ai_same], ["held", 20, true]);
    assert.equal(result.leadsCreated, 1);
    assert.equal(result.dupCheckHeld, 1, "the summary counts it as held");
  });

  it("no answer: the pair-check yes holds it and does not drop it", async () => {
    const { rows } = await file([again], [old], { ...base, decisions: pairYes, unchecked: new Set([0]) });
    assert.deepEqual([rows[0]!.status, rows[0]!.repeat_unchecked], ["held", true]);
  });

  it("a repeat of another lead stands over a pair-check yes about this one", async () => {
    const { rows, result } = await file([again], [old, lead(21, "Closed meetings set")], {
      ...base, decisions: pairYes, sameStory: new Map([[0, { kind: "lead", leadId: 21, why: "same meetings" }]]),
    });
    assert.deepEqual([rows[0]!.status, rows[0]!.possible_duplicate_of, rows[0]!.dup_ai_why], ["held", 21, "same meetings"]);
    assert.equal(result.dupCheckHeld, 1);
    assert.equal(result.possibleMatched, 0);
  });

  it("an overruled yes about a printed story neither holds the lead nor is stored", async () => {
    const decisions = new Map([[0, { printed: { slug: "mill", verdict: { same: true, why: "same mill" } } }]]);
    const filed = async (key: string) =>
      (await file([found("Mill plan returns")], [], { ...base, decisions, foundNew: shown(key) })).rows[0]!;
    const overruled = await filed("story mill");
    assert.deepEqual([overruled.status, overruled.dup_ai_printed_same], ["new", null]);
    const stands = await filed("story other");
    assert.deepEqual([stands.status, stands.dup_ai_printed_same], ["held", true]);
  });

  it("two leads linked to one older lead both keep a row when the check called them new", async () => {
    const second = { ...again, headline: "Two closed council sessions booked for September, packets already posted" };
    const { rows, result } = await file([again, second], [old], {
      ...base, decisions: new Map(), foundNew: new Map([[0, new Set(["lead 20"])], [1, new Set(["lead 20", "new 0"])]]),
    });
    assert.equal(rows.length + result.mergedSameScan, 2);
    assert.equal(result.mergedSameScan, 0);
  });

  it("a preview that shares words does not cancel a repeat of another lead", async () => {
    const preview = lead(30, "Agenda preview: Council to vote on the Hover Street rezoning");
    preview.source_urls = ["https://longmont.example/agenda/1"];
    const { rows } = await file(
      [{ ...found("Council to vote on the Hover Street rezoning"), source_urls: preview.source_urls }],
      [preview, lead(31, "Rezoning at Hover goes to a vote")],
      { ...base, decisions: new Map(), sameStory: new Map([[0, { kind: "lead", leadId: 31, why: "same vote" }]]) },
    );
    assert.deepEqual([rows[0]!.status, rows[0]!.possible_duplicate_of], ["held", 31]);
  });

  it("the row names the printed story the AI named, not the one that shares words", () => {
    const published = [
      { slug: "other", headline: "Bohn Farm well water tests find nitrates", topic: "news", published_at: daysAgo(2) },
      { slug: "right", headline: "Neighbors win their fight over the creek", topic: "news", published_at: daysAgo(3) },
    ];
    const row = { headline: "Bohn Farm rezoning dropped", topic: "news", dup_ai_printed_same: true, dup_ai_printed_slug: "right", dup_ai_printed_why: "same decision" };
    assert.equal(printedDupChip(row, published, PLACE)?.slug, "right");
    assert.equal(printedDupChip({ ...row, dup_ai_printed_same: null, dup_ai_printed_slug: null }, published, PLACE)?.slug, "other");
  });

  it("a story held for its new facts is not called a repeat", () => {
    const row = { status: "held", dup_ai_same: true, dup_ai_why: "same case" };
    assert.equal(repeatHoldReason(row), "Held as a repeat. same case");
    assert.equal(repeatHoldReason({ ...row, dup_kind: "developing" }), null);
  });

  it("saves a record whose headline was cut in the middle of an emoji", async () => {
    const db = new PGlite();
    const json = repeatRecordsJson([{ headline: `Fire out ${"\u{1F525}".slice(0, 1)}`, repeat_of: null, why: "ok \u{1F525} \u0000" }]);
    const { rows } = await db.query<{ r: { headline: string; why: string }[] }>("select $1::jsonb as r", [json]);
    await db.close();
    assert.equal(rows[0]!.r[0]!.headline, "Fire out \uFFFD");
    assert.match(rows[0]!.r[0]!.why, /\u{1F525}/u);
  });

  it("the scan summary counts the held repeats", () => {
    assert.equal(
      scanDecisionsSentence({ standingPageDropped: 0, noEventDropped: 0, repeatsStamped: 0, repeatsHeld: 2 }),
      "This scan held 2 repeats.",
    );
  });
});

describe("a damaged pair-check reply", () => {
  const pairs = [1, 2].map((id) => ({ id, key: `k${id}` })) as unknown as DupCheckPair[];
  it("uses positions only when the whole list was readable", () => {
    assert.equal(parseDupCheckReply('[{"same":true,"why":"a"},{"same":false,"why":"b"}]', pairs).size, 2);
    assert.equal(parseDupCheckReply('[{"same":tru},{"same":false,"why":"b"}', pairs).size, 0);
    assert.deepEqual([...parseDupCheckReply('[{"id":2,"same":true,"why":"b"},{"id":1,"sa', pairs).keys()], ["k2"]);
  });
});
