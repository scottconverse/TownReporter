import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { buildScanUserMessage, scanDecisionsSentence } from "./desk-copy.ts";
import { fileScanLeads, type SqlTag } from "./lead-filing.ts";
import { eventDay, oldNewsDay, pageDay, pageKey, publishedLine, readPageDates, urlDay, WATCHED_PAGE } from "./page-date.ts";
import { REPORT_WRITE_SYSTEM, reportAndDraft } from "./report.ts";
import type { LeadRow } from "./types.ts";

/* Dec 29 2026: a scan filed three "new" leads from a Sept. 2 article. */
const TODAY = "2026-12-29";
const OLD = "https://brief.example/p/budget-waits-for-election";
const HEAD = `<head><meta property="article:published_time" content="2026-09-02T08:20:02.862Z">
<meta content="2026-09-02T20:05:06Z" property="article:modified_time"></head>`;

test("a page's own date is read from its meta tags or its own JSON-LD, never from a related story", () => {
  assert.deepEqual(readPageDates(HEAD), { published: "2026-09-02", modified: "2026-09-02" });
  const ld = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
  assert.equal(readPageDates(ld({ "@graph": [{ datePublished: "2026-11-23T01:00:00Z" }] })).published, "2026-11-23");
  assert.equal(readPageDates(ld({ itemListElement: [{ datePublished: "2026-01-01" }] })).published, null);
  assert.deepEqual(readPageDates("<p>No date</p><script type='application/ld+json'>{bad</script>"), {
    published: null,
    modified: null,
  });
  assert.equal(urlDay("https://a.example/2026/12/24/story"), "2026-12-24");
  assert.equal(urlDay("https://a.example/news/2026-12-24/story"), "2026-12-24");
  assert.equal(urlDay("https://a.example/uploads/2026/01/minutes.pdf"), null);
  assert.equal(pageDay(OLD, { published: "2020-01-01", modified: "2026-12-20" }), "2026-12-20");
});

test("an event date with no year is read from the article's own date", () => {
  assert.equal(eventDay("2027-01-14", "2026-09-02"), "2027-01-14");
  assert.equal(eventDay("Jan. 14", "2026-09-02"), "2027-01-14");
  assert.equal(eventDay("November 3", "2026-09-02"), "2026-11-03");
  assert.equal(eventDay("December 2026", "2026-09-02"), "2026-12-31");
  assert.equal(eventDay("2026", "2026-09-02"), null);
  assert.equal(eventDay("", "2026-09-02"), null);
});

test("old news needs an old page and no recent or coming event", () => {
  const read = new Map<string, string | null>([
    [pageKey(OLD), "2026-09-02"],
    [pageKey("https://city.example/"), null],
    [pageKey("https://brief.example/"), WATCHED_PAGE],
    [pageKey("https://news.example/story?id=1"), "2026-09-02"],
    [pageKey("https://news.example/story?id=2"), "2026-12-28"],
  ]);
  const day = (urls: string[], eventDate = "") =>
    oldNewsDay({ urls, eventDate, read, today: TODAY });
  assert.equal(day([OLD]), "2026-09-02");
  assert.equal(day([OLD], "2026-09-01"), "2026-09-02");
  assert.equal(day([OLD], "2027-01-14"), null, "a coming event is news");
  assert.equal(day([OLD], "12/30/2026"), null);
  assert.equal(day([OLD], "2027-01"), null);
  assert.equal(day([OLD, "https://www.brief.example/"]), "2026-09-02", "the list page it was on is not a second source");
  assert.equal(day(["https://a.example/2026/09/02/x", "https://brief.example/"]), null, "another site's watched page is");
  assert.equal(day(["https://news.example/story?id=1"]), "2026-09-02");
  assert.equal(day(["https://news.example/story?id=2"]), null);
  assert.equal(day([OLD], "2026-12-19"), null, "a rule that just took effect is news");
  assert.equal(day([OLD, "https://city.example/"]), null, "an undated page the scan read may be fresh");
  assert.equal(day([OLD, "https://a.example/2026/12/24/story"]), null, "one fresh page is enough");
  assert.equal(day(["https://a.example/2026/11/23/vote"]), null, "36 days is not old");
  assert.equal(day(["https://a.example/undated"]), null, "no date never holds a lead");
});

test("the scan prompt carries today's date and each page's age", () => {
  assert.equal(
    publishedLine(OLD, readPageDates(HEAD), TODAY),
    "PUBLISHED: 2026-09-02 (OLD ARTICLE: 118 days ago)\n",
  );
  assert.equal(publishedLine("https://a.example/x", null, TODAY), "");
  const message = buildScanUserMessage({
    city: "Longmont", state: "Colorado", reread: false, memory: [], payload: "x", today: TODAY,
  });
  assert.match(message, /Today is 2026-12-29/);
});

test("filing holds the old lead with its reason and leaves the others alone", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create table leads (
      id serial primary key, user_id text, newsroom_id integer, scan_run_id integer,
      headline text, why text, topic text, source_urls text, evidence text,
      newsworthiness integer, score_parts jsonb, status text, possible_duplicate_of integer,
      topic_unchosen boolean not null default false,
      resurfaced_count integer default 0, last_resurfaced_at timestamptz,
      last_resurfaced_scan_run_id integer, dup_kind text,
      dup_ai_same boolean, dup_ai_why text, dup_ai_target text,
      dup_ai_printed_same boolean, dup_ai_printed_why text, dup_ai_printed_slug text,
      dup_ai_model text, dup_ai_checked_at timestamptz
    )`);
    const sql: SqlTag = async <T>(parts: TemplateStringsArray, ...values: unknown[]) =>
      (await db.query<T>(parts.reduce((out, part, i) => out + (i ? `$${i}` : "") + part, ""), values)).rows;
    const result = await fileScanLeads(
      sql, { userId: "test" }, 1, 181,
      [
        { headline: "City proposes $547.5 million operating budget", why: "Staff proposed it.", topic: "council", source_urls: [OLD] },
        { headline: "Library opens a makerspace Jan. 14", why: "It opens.", topic: "community", source_urls: ["https://library.example/makerspace"], event_date: "January 14" },
      ],
      [], null, null, undefined, undefined, undefined,
      {
        read: new Map([
          [pageKey(OLD), "2026-09-02"],
          [pageKey("https://library.example/makerspace"), "2026-09-10"],
        ]),
        today: TODAY,
      },
    );
    const rows = (await db.query<{ status: string; why: string }>("select status, why from leads order by id")).rows;
    assert.deepEqual(rows, [
      { status: "held", why: "Old news: the source page is dated September 2, 2026. Staff proposed it." },
      { status: "new", why: "It opens." },
    ]);
    assert.equal(result.leadsCreated, 2);
    assert.equal(result.oldNewsHeld, 1);
    assert.match(scanDecisionsSentence({ ...result, repeatsStamped: 0 }), /held 1 old story .*September 2, 2026/);

    // A later batch finds the same story on a fresh page: it is news after all.
    const early = [{ id: 1, status: "held", headline: "City proposes $547.5 million operating budget", topic: "council",
      source_urls: [OLD], created_at: new Date().toISOString(), why: "Staff proposed it.", evidence: null, possible_duplicate_of: null }];
    const later = await fileScanLeads(
      sql, { userId: "test" }, 1, 181,
      [{ headline: "City proposes $547.5 million operating budget", why: "Council votes.", topic: "council", source_urls: ["https://city.example/2026/12/28/budget", OLD] }],
      [], null, null, early, undefined, undefined, { read: new Map(), today: TODAY },
    );
    const [first] = (await db.query<{ status: string; why: string }>("select status, why from leads where id = 1")).rows;
    assert.deepEqual(first, { status: "new", why: "Staff proposed it." });
    assert.equal(later.mergedSameScan, 1);
    assert.equal(result.oldNewsHeld + later.oldNewsHeld, 0);
  } finally {
    await db.close();
  }
});

test("the simpler writer is told the source is old, looks for newer facts, and warns the editor first", async () => {
  const lead: LeadRow = {
    id: 1, headline: "City proposes $547.5 million operating budget", why: "Old news: the source page is dated September 2, 2026. Staff proposed it.", topic: "council",
    status: "new", source_urls: JSON.stringify([OLD]), evidence: "", newsworthiness: 12, created_at: TODAY,
  };
  const run = async (published: string) => {
    const searches: string[] = [];
    let packet = "";
    const result = await reportAndDraft(
      { userId: "old-source", lead, urls: [OLD], memory: [], researchScope: "public", modelChoice: "claude-frontier" },
      {
        paper: async () => ({ name: "TownReporter", city: "Longmont", state: "Colorado", officialDomains: [] }),
        search: async (query: string) => { searches.push(query); return []; },
        ingest: async (url: string) => ({
          url, title: "Budget", text: "City staff proposed a $547.5 million operating budget.", extras: [],
          pageDates: { published, modified: null },
        }),
        capture: async () => ({ version_id: 1, capture_event_id: 1 }),
        hydrate: async () => [],
        chat: async (system: string, user: string) => {
          if (system === REPORT_WRITE_SYSTEM) packet = user;
          return {
            ok: true as const,
            text: JSON.stringify({
              headline: lead.headline, body: "City staff proposed a $547.5 million operating budget.",
              topic: "council", source_urls: [OLD], found: [], unanswered: [],
            }),
          };
        },
      },
    );
    assert.ok(!("error" in result), JSON.stringify(result));
    return { notes: result.integrity_notes, body: result.body, dek: result.dek, packet, searches };
  };
  const old = await run("2020-09-02");
  assert.match(old.notes.split("\n")[0]!, /^OLD SOURCE: .*September 2, 2020/);
  assert.match(old.packet, /dated September 2, 2020/);
  assert.ok(old.searches.some((query) => query.startsWith(lead.headline) && /20\d\d$/.test(query)));
  assert.doesNotMatch(old.body, /OLD SOURCE/);
  assert.doesNotMatch(old.dek + old.packet, /Old news:/, "the hold reason never reaches the story");
  const fresh = await run(new Date().toISOString());
  assert.doesNotMatch(fresh.notes + fresh.packet, /OLD SOURCE|DAYS OLD/);
});
