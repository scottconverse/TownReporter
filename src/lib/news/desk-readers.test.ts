// guards: no desk screen may load every full lead row. The server refuses one
// framed answer past 16 MB, which is what made the batch dialog believe a
// whole selection was gone on a live desk. Each reader below is measured at
// 5000 leads -- the size the brief names -- against that same limit.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  asDeskHomeData,
  deskHomeHeld,
  deskHomeOpen,
  toDeskHomeIndexRow,
  toDeskSearchRow,
  toSourceKillRow,
} from "./desk-readers.ts";
import { toBatchPoolLead } from "./batch-pool.ts";
import { badSourceKillsBySource } from "./editor-dialog-logic.ts";
import { openLeads, workingLeads } from "./desk-copy.ts";

/*
  @tanstack/start-client-core's MAX_FRAME_PAYLOAD_SIZE: the largest JSON record
  one server function may return. Past it the server throws "Server function
  serialization exceeded its pending output limit".
*/
const SERVER_FN_RECORD_LIMIT = 16 * 1024 * 1024;
const LEADS = 5000;

type FullLead = {
  id: number;
  headline: string;
  why: string;
  topic: string;
  status: string;
  source_urls: string;
  evidence: string;
  notes_json: string;
  newsworthiness: number;
  score_parts: null;
  created_at: string;
  article_slug: string | null;
  story_headline: string | null;
  investigation_id: number | null;
  scan_run_id: number | null;
  origin: string | null;
  killed_at: string | null;
  kill_reason: string | null;
  possible_duplicate_of: number | null;
  possible_duplicate: null;
  dup_kind: null;
  dup_ai_same: null;
  dup_ai_why: null;
  dup_ai_printed_slug: null;
  dup_ai_printed_same: null;
  dup_ai_printed_why: null;
  resurfaced_count: number;
  last_resurfaced_at: string | null;
};

function fullLead(id: number): FullLead {
  const topic = ["government", "schools", "health", "housing", "police"][id % 5]!;
  const status = id % 11 === 0 ? "held" : id % 17 === 0 ? "killed" : id % 23 === 0 ? "published" : "new";
  return {
    id,
    headline: `Council item ${id}: a street, a budget line and the residents it affects`,
    why: `Lead ${id}. `.repeat(60),
    topic,
    status,
    source_urls: JSON.stringify([`https://example.org/records/${id}`, `https://example.org/agenda/${id}`]),
    // Real leads carry quoted evidence from every source the scan read.
    evidence: JSON.stringify(
      Array.from({ length: 12 }, (_, n) => ({
        url: `https://example.org/records/${id}/${n}`,
        quote: `Residents told the council that item ${id} on ${topic} would change their street. `.repeat(8),
      })),
    ),
    notes_json: JSON.stringify({ editor: null, scan: { run: 7, section: topic }, history: [id, id - 1] }),
    newsworthiness: id % 21,
    score_parts: null,
    created_at: `2026-11-${String((id % 28) + 1).padStart(2, "0")}T12:00:00Z`,
    article_slug: status === "published" ? `item-${id}` : null,
    story_headline: status === "published" ? `Council item ${id}, printed` : null,
    investigation_id: null,
    scan_run_id: id % 3 === 0 ? null : 7,
    origin: id % 5 === 0 ? "import" : null,
    killed_at: status === "killed" ? "2026-11-20T12:00:00Z" : null,
    kill_reason: status === "killed" ? "Unreadable page" : null,
    possible_duplicate_of: null,
    possible_duplicate: null,
    dup_kind: null,
    dup_ai_same: null,
    dup_ai_why: null,
    dup_ai_printed_slug: null,
    dup_ai_printed_same: null,
    dup_ai_printed_why: null,
    resurfaced_count: 0,
    last_resurfaced_at: null,
  };
}

const ALL = Array.from({ length: LEADS }, (_, index) => fullLead(index + 1));
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** What Today's server function now returns. */
const homePayload = () => ({
  rows: ALL.map(toDeskHomeIndexRow),
  open: deskHomeOpen(ALL),
  held: deskHomeHeld(ALL),
});

describe("Today's reader", () => {
  it("sends the index plus sixteen rows, far under the limit at 5000 leads, where full rows fail", () => {
    const fullBytes = bytes(ALL);
    assert.ok(fullBytes > SERVER_FN_RECORD_LIMIT, `full rows must reproduce the failure (got ${fullBytes})`);

    const payload = homePayload();
    const payloadBytes = bytes(payload);
    assert.ok(payloadBytes < SERVER_FN_RECORD_LIMIT, `home payload must fit (got ${payloadBytes})`);
    assert.ok(
      payloadBytes * 10 < fullBytes,
      `home payload should be an order of magnitude smaller (home ${payloadBytes}, full ${fullBytes})`,
    );
    assert.equal(payload.open.length, 8);
    assert.equal(payload.held.length, 8);
    assert.equal(payload.rows.length, LEADS, "every lead still answers a count");
  });

  it("ships only the index fields the counts read", () => {
    const row = toDeskHomeIndexRow({ ...fullLead(9), extra: "not for the browser" } as never);
    assert.deepEqual(Object.keys(row).sort(), [
      "article_slug",
      "created_at",
      "headline",
      "id",
      "status",
    ]);
  });

  it("chooses the same rows the screen chose before", () => {
    const before = openLeads(ALL)
      .sort((a, b) => (b.newsworthiness ?? 0) - (a.newsworthiness ?? 0))
      .slice(0, 8);
    assert.deepEqual(deskHomeOpen(ALL).map((lead) => lead.id), before.map((lead) => lead.id));
    assert.deepEqual(
      deskHomeHeld(ALL).map((lead) => lead.id),
      workingLeads(ALL).filter((lead) => lead.status === "held").slice(0, 8).map((lead) => lead.id),
    );
  });

  it("still answers the counts from an index-only array", () => {
    const home = asDeskHomeData(ALL.map(toDeskHomeIndexRow));
    assert.equal(home.rows.length, LEADS);
    assert.deepEqual(home.open, []);
    assert.deepEqual(asDeskHomeData(undefined).rows, []);
  });
});

describe("the desk search's reader", () => {
  it("stays under the limit at 5000 leads and ships only what the palette reads", () => {
    // The server ships the first 600 characters of `why` (see listLeadSearchRows).
    const rows = ALL.map((lead) => toDeskSearchRow({ ...lead, why: lead.why.slice(0, 600) }));
    const rowBytes = bytes(rows);
    assert.ok(rowBytes < SERVER_FN_RECORD_LIMIT, `search rows must fit (got ${rowBytes})`);
    assert.deepEqual(Object.keys(rows[0]!).sort(), [
      "headline",
      "id",
      "status",
      "story_headline",
      "topic",
      "why",
    ]);
  });
});

describe("Sources' kill-pattern counts", () => {
  it("counts the same kills from the slim kill rows as from full rows", () => {
    const watched = [
      { id: 1, url: "https://example.org/records/1" },
      { id: 2, url: "https://example.org/agenda/2" },
    ];
    const fromFull = badSourceKillsBySource(watched, ALL);
    const fromSlim = badSourceKillsBySource(watched, ALL.map(toSourceKillRow));
    assert.deepEqual([...fromSlim], [...fromFull]);
  });

  it("sends counts, not leads", () => {
    const watched = [
      { id: 1, url: "https://example.org/records/1" },
      { id: 2, url: "https://example.org/agenda/2" },
    ];
    const wire = [...badSourceKillsBySource(watched, ALL.map(toSourceKillRow))];
    assert.ok(bytes(wire) < 100_000, `the gate's answer must be a few counts (got ${bytes(wire)})`);
  });
});

describe("the import screen's reader", () => {
  it("is the batch pool: six fields, under the limit at 5000 leads", () => {
    const rows = ALL.map(toBatchPoolLead);
    assert.ok(bytes(rows) < SERVER_FN_RECORD_LIMIT);
    assert.deepEqual(Object.keys(rows[0]!).sort(), [
      "created_at",
      "headline",
      "id",
      "newsworthiness",
      "status",
      "topic",
    ]);
  });
});
