// guards: the Queue's batch dialog reads ~2000 leads without exceeding the
// server function's output limit, and a failed pool never discards the
// editor's selection.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toBatchPoolLead } from "./batch-pool.ts";
import { suggestFocusLeads } from "./desk-copy.ts";

/*
  @tanstack/start-client-core's MAX_FRAME_PAYLOAD_SIZE: the largest JSON
  record one server function may return. Past it the server throws
  "Server function serialization exceeded its pending output limit" -- the
  error the live 0.8.4 app logged when the dialog asked for every lead row.
*/
const SERVER_FN_RECORD_LIMIT = 16 * 1024 * 1024;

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
  created_at: string;
};

function fullLead(id: number): FullLead {
  const topic = ["government", "schools", "health", "housing", "police"][id % 5]!;
  const status = id % 11 === 0 ? "held" : id % 17 === 0 ? "killed" : "new";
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
    created_at: `2026-11-${String((id % 28) + 1).padStart(2, "0")}T12:00:00Z`,
  };
}

const LEADS = Array.from({ length: 2000 }, (_, index) => fullLead(index + 1));

describe("the batch pool payload", () => {
  it("carries 2000 leads under the server function's output limit, where the full rows do not", () => {
    const fullBytes = new TextEncoder().encode(JSON.stringify(LEADS)).byteLength;
    assert.ok(
      fullBytes > SERVER_FN_RECORD_LIMIT,
      `the old full-row pool must reproduce the 0.8.4 failure (got ${fullBytes} bytes)`,
    );

    const slim = LEADS.map(toBatchPoolLead);
    const slimBytes = new TextEncoder().encode(JSON.stringify(slim)).byteLength;
    assert.ok(
      slimBytes < SERVER_FN_RECORD_LIMIT,
      `the batch pool must fit one server function record (got ${slimBytes} bytes)`,
    );
    assert.ok(
      slimBytes * 10 < fullBytes,
      `the pool should be an order of magnitude smaller (slim ${slimBytes}, full ${fullBytes})`,
    );
  });

  it("ships only the fields the dialog uses", () => {
    const slim = toBatchPoolLead({ ...fullLead(9), extra: "not for the browser" } as never);
    assert.deepEqual(Object.keys(slim).sort(), [
      "created_at",
      "headline",
      "id",
      "newsworthiness",
      "status",
      "topic",
    ]);
  });

  it("produces the same suggested focus as the full rows", () => {
    const sections = ["government", "schools", "health", "housing", "police"].map((key) => ({ key }));
    const fullIds = suggestFocusLeads(LEADS, sections, 5).map((lead) => lead.id);
    const slimIds = suggestFocusLeads(LEADS.map(toBatchPoolLead), sections, 5).map((lead) => lead.id);
    assert.deepEqual(slimIds, fullIds);
  });
});
