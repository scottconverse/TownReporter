import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getSql } from "../db.ts";
import type { DeskJob } from "./jobs.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";
import { DUP_CHECK_SYSTEM, SAME_STORY_SYSTEM } from "./dup-check.ts";
import { isRepeatQuestion } from "./repeat-check.ts";

/*
  A page suggested on a website the paper already watches is READ by the scan.

  These run the real `performScanWork` on the test PGlite with a fake model and
  a fake fetch. The watched website is a newsletter front page; each new issue
  is on the list as a suggestion with its own address. The issue is where the
  board-openings item is, and the front page never says it.

  What the run must do:
  - read the recent, never-read suggestion on the watched website and put its
    text in front of the model (asserted on the model's payload, not on "was
    fetched": a read that never reaches the model fixes nothing);
  - also drain at most two older never-read suggestions per website per scan,
    newest of the older first, within the 45-day backlog window;
  - leave a third older suggestion for the next scan, a suggestion older than
    45 days, one already read, one on another website, and one the page itself
    already carried alone on this run;
  - mark what it read so the next run does not read it again, while draining
    the next old suggestion;
  - leave every suggestion's status as it was (no source is accepted);
  - say so in the source's coverage record.
*/

await applyMigrationsToTestPglite();

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/"))
      specifier = new URL("../../" + specifier.slice(2), import.meta.url).href;
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") && !specifier.startsWith("file:")) throw error;
      const url = new URL(specifier, context.parentURL);
      for (const suffix of [".ts", ".tsx"]) {
        if (existsSync(fileURLToPath(url) + suffix)) return nextResolve(url.href + suffix, context);
      }
      throw error;
    }
  },
});

let scan: typeof import("./desk.ts").performScanWork;
before(async () => {
  scan = (await import("./desk.ts")).performScanWork;
});
after(() => hooks.deregister());

const ROOM = 9461;
const USER = "same-site-owner";
const FRONT = "https://www.brief-fixture.test/";
const ISSUE = "https://www.brief-fixture.test/p/top-news-dec-14";
const OLDER_ISSUE_1 = "https://www.brief-fixture.test/p/top-news-dec-01";
const OLDER_ISSUE_2 = "https://www.brief-fixture.test/p/top-news-nov-20";
const OLDER_ISSUE_3 = "https://www.brief-fixture.test/p/top-news-nov-10";
const TOO_OLD_ISSUE = "https://www.brief-fixture.test/p/top-news-oct-01";
const READ_ISSUE = "https://www.brief-fixture.test/p/top-news-dec-13";
const CARRIED = "https://www.brief-fixture.test/p/carried-story";
const ELSEWHERE = "https://elsewhere-fixture.test/p/something";

const issueText =
  "Top News for December 14. " +
  "Filler paragraph about the weather. ".repeat(40) +
  "BOARD OPENINGS: the library board has two openings and applications close Friday.";

it("reads a recent suggestion on a watched website and shows it to the model", async () => {
  const sql = await getSql();
  await sql`insert into newsrooms(id,name) values(${ROOM},'Same site fixture')`;
  await sql`insert into newsroom_members(user_id,newsroom_id,role) values(${USER},${ROOM},'owner')`;
  const [owner] = await sql<{ id: number }>`
    insert into sources(user_id,newsroom_id,url,title,kind,tier,status)
    values(${USER},${ROOM},${FRONT},'Brief fixture','page','C','accepted') returning id`;

  const suggest = async (url: string, ageDays: number, fetchedAlready = false) => {
    const [row] = await sql<{ id: number }>`
      insert into sources(user_id,newsroom_id,url,title,kind,tier,status,proposed_by,
                          created_at,last_fetched_at,review_note,reviewed_at)
      values(${USER},${ROOM},${url},${"Issue " + url},'discovered','C','proposed','scan',
             now() - (${ageDays}::int * interval '1 day'),
             ${fetchedAlready ? new Date().toISOString() : null},
             ${`Same website as source ${owner!.id}.`}, now())
      returning id`;
    return row!.id;
  };
  const issueId = await suggest(ISSUE, 0);
  const older1Id = await suggest(OLDER_ISSUE_1, 10);
  const older2Id = await suggest(OLDER_ISSUE_2, 20);
  const older3Id = await suggest(OLDER_ISSUE_3, 30);
  const tooOldId = await suggest(TOO_OLD_ISSUE, 50);
  const readId = await suggest(READ_ISSUE, 1, true);
  const carriedId = await suggest(CARRIED, 0);
  const elsewhereId = await suggest(ELSEWHERE, 0);

  const fetchedUrls: string[] = [];
  const payloads: string[] = [];
  const grokChat = async (...args: unknown[]) => {
    if ([SAME_STORY_SYSTEM, DUP_CHECK_SYSTEM].includes(String(args[0])) || isRepeatQuestion(String(args[0]))) {
      return { ok: true as const, text: "[]" };
    }
    payloads.push(JSON.stringify(args));
    return {
      ok: true as const,
      text: JSON.stringify({
        editor_summary: "One item.",
        leads: payloads.length === 1
          ? [{ headline: "City staff propose an operating budget", why: "Staff proposed it.", topic: "council", source_urls: [OLDER_ISSUE_1], evidence: "x", newsworthiness: 12, is_event: true, event: "Staff proposed a budget" }]
          : [],
        proposed_sources: [],
      }),
    };
  };
  const run = async () => {
    const [scanRun] = await sql<{ id: number }>`
      insert into scan_runs(user_id,newsroom_id) values(${USER},${ROOM}) returning id`;
    const [job] = await sql<DeskJob>`
      insert into desk_jobs(user_id,newsroom_id,subject_id,kind,model_choice,model_choice_source,status,claim_token)
      values(${USER},${ROOM},${scanRun!.id},'scan','grok','editor','running',${`same-site-${scanRun!.id}`})
      returning *`;
    await scan(job!, {
      ingestUrl: async (url: string) => {
        fetchedUrls.push(url);
        if (url === FRONT)
          return { text: "Front page of the brief. Read the latest issue.", titleHint: "Brief", extras: [CARRIED] };
        if (url === ISSUE) return { text: issueText, titleHint: "Top News - Dec 14", extras: [] };
        if (url === OLDER_ISSUE_1)
          return {
            text: "City staff propose an operating budget. ".repeat(20),
            titleHint: "Budget",
            extras: [],
            pageDates: { published: "2020-09-02", modified: null },
          };
        return { text: `Backlog page text for ${url}. `.repeat(20), titleHint: "Other", extras: [] };
      },
      grokChat: grokChat as never,
      setJobStage: async () => {},
      setJobModelChoice: async () => {},
    });
    return scanRun!.id;
  };

  const firstRun = await run();

  assert.ok(fetchedUrls.includes(ISSUE), "the new issue was read");
  assert.deepEqual(
    [OLDER_ISSUE_1, OLDER_ISSUE_2].filter((u) => fetchedUrls.includes(u)),
    [OLDER_ISSUE_1, OLDER_ISSUE_2],
    "the two newest older suggestions, within 45 days, were drained",
  );
  assert.ok(!fetchedUrls.includes(OLDER_ISSUE_3), "only two older suggestions are drained per scan");
  assert.ok(!fetchedUrls.includes(TOO_OLD_ISSUE), "a suggestion older than 45 days is never drained");
  assert.ok(!fetchedUrls.includes(READ_ISSUE), "a suggestion already read is not read again");
  assert.ok(!fetchedUrls.includes(ELSEWHERE), "a suggestion on another website is not this source's");
  assert.equal(
    fetchedUrls.filter((u) => u === CARRIED).length,
    1,
    "a page the source already carried as a linked article is read once, as its own extra",
  );
  const payloadText = payloads.join("\n");
  assert.ok(payloadText.includes("library board has two openings"), "the late item in the issue reached the model's payload");
  assert.ok(payloadText.includes(OLDER_ISSUE_1), "the first drained backlog page reached the model's payload");
  assert.ok(payloadText.includes(OLDER_ISSUE_2), "the second drained backlog page reached the model's payload");

  // Dec 29 2026: the page says it is from 2020, so its lead is held, with the reason.
  assert.match(payloadText, /PUBLISHED: 2020-09-02 \(OLD ARTICLE/);
  const oldLeads = await sql<{ status: string; why: string }>`select status, why from leads where newsroom_id=${ROOM}`;
  assert.deepEqual(oldLeads, [
    { status: "held", why: "Old news: the source page is dated September 2, 2020. Staff proposed it." },
  ]);

  const rows = await sql<{ id: number; status: string; last_fetched_at: unknown }>`
    select id,status,last_fetched_at from sources where newsroom_id=${ROOM} and status='proposed'`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  assert.equal(byId.size, 8, "every suggestion is still a suggestion; none was accepted");
  assert.ok(byId.get(issueId)!.last_fetched_at, "the issue is marked read");
  assert.ok(byId.get(older1Id)!.last_fetched_at, "the first older issue is marked read");
  assert.ok(byId.get(older2Id)!.last_fetched_at, "the second older issue is marked read");
  assert.equal(byId.get(older3Id)!.last_fetched_at, null, "the third older issue waits for the next scan");
  assert.equal(byId.get(tooOldId)!.last_fetched_at, null, "an issue older than 45 days stays unread");
  assert.equal(byId.get(elsewhereId)!.last_fetched_at, null);
  assert.equal(byId.get(carriedId)!.last_fetched_at, null, "the carried page was not read as a suggestion");
  assert.ok(byId.get(readId)!.last_fetched_at);

  const [saved] = await sql<{ source_coverage: unknown }>`
    select source_coverage from scan_runs where id=${firstRun}`;
  const coverage = (typeof saved!.source_coverage === "string"
    ? JSON.parse(saved!.source_coverage)
    : saved!.source_coverage) as { sourceId: number; status: string; reason: string | null }[];
  const entry = coverage.find((c) => Number(c.sourceId) === Number(owner!.id));
  assert.equal(entry?.status, "read");
  assert.match(String(entry?.reason), /Also read 3 new pages suggested on this website: .*top-news-dec-14.*top-news-dec-01.*top-news-nov-20/);

  // Read once: the next run reads none of the pages already drained, and takes
  // the third older suggestion left for it.
  fetchedUrls.length = 0;
  await run();
  assert.ok(!fetchedUrls.includes(ISSUE), "the issue is not read a second time");
  assert.ok(!fetchedUrls.includes(OLDER_ISSUE_1), "the first older issue is not read again");
  assert.ok(!fetchedUrls.includes(OLDER_ISSUE_2), "the second older issue is not read again");
  assert.ok(fetchedUrls.includes(OLDER_ISSUE_3), "the remaining older issue is drained on the next scan");
  assert.ok(!fetchedUrls.includes(TOO_OLD_ISSUE), "an issue older than 45 days is still never drained");
});
