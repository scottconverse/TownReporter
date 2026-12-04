import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getSql } from "../db.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";
import { dismissWorthSignalFor, ensureDarkSchema, gatherWorthALook } from "./dark.ts";

/*
  Scott, Dec 4 2026: "Signals to review" on the Dark Desk had no way to remove
  a signal. These drive the real server write (`dismissWorthSignalFor`, what
  `dismissSignal` hands the request context to) against the real schema, one
  kind at a time, and then the real reader (`gatherWorthALook`) to prove the
  row is gone from the pile -- and comes back on Undo.
*/

const NEWSROOM = 99171;
const OTHER_NEWSROOM = 99172;
const USER = "dark-signal-dismiss-editor";

type Row = { id: number };

async function insertAnomaly(summary: string, newsroom = NEWSROOM, user = USER): Promise<number> {
  const sql = await getSql();
  const [row] = await sql<Row>`
    insert into anomalies (user_id, newsroom_id, kind, summary, url, details)
    values (${user}, ${newsroom}, 'changed', ${summary}, null, '')
    returning id
  `;
  return row!.id;
}

async function insertSignal(name: string): Promise<number> {
  const sql = await getSql();
  const [row] = await sql<Row>`
    insert into dark_signals (user_id, newsroom_id, name, posture, signal_type, strength,
      observation, pathway, handoff)
    values (${USER}, ${NEWSROOM}, ${name}, 'assertive', 'pattern', 7,
      'Two records disagree in a way nobody has explained.', 'Read the second record.', 'FOR VERIFICATION')
    returning id
  `;
  return row!.id;
}

async function insertMonitor(url: string): Promise<number> {
  const sql = await getSql();
  const [row] = await sql<Row>`
    insert into source_monitors (user_id, newsroom_id, url, title, last_outcome, enabled)
    values (${USER}, ${NEWSROOM}, ${url}, 'Council agenda', 'changed', true)
    returning id
  `;
  return row!.id;
}

async function insertFrontier(label: string): Promise<number> {
  const sql = await getSql();
  const [inv] = await sql<Row>`
    insert into investigations (user_id, newsroom_id, title, summary)
    values (${USER}, ${NEWSROOM}, 'Fixture investigation', 'Fixture seed')
    returning id
  `;
  const [row] = await sql<Row>`
    insert into frontier_items (user_id, newsroom_id, investigation_id, kind, label, why, status)
    values (${USER}, ${NEWSROOM}, ${inv!.id}, 'url', ${label}, 'Fetched', 'open')
    returning id
  `;
  return row!.id;
}

async function insertLead(headline: string): Promise<number> {
  const sql = await getSql();
  const [row] = await sql<Row>`
    insert into leads (user_id, newsroom_id, headline, why, status, source_urls, evidence, newsworthiness)
    values (${USER}, ${NEWSROOM}, ${headline}, 'Scanner match', 'new', '[]', 'Report', 18)
    returning id
  `;
  return row!.id;
}

async function insertPromise(what: string): Promise<number> {
  const sql = await getSql();
  const [row] = await sql<Row>`
    insert into dark_promises (user_id, newsroom_id, who_promised, what, status)
    values (${USER}, ${NEWSROOM}, 'The city', ${what}, 'open')
    returning id
  `;
  return row!.id;
}

async function worthIds(): Promise<string[]> {
  return (await gatherWorthALook(NEWSROOM)).map((item) => item.id);
}

describe("dismiss a Dark Desk signal", { timeout: 90000 }, () => {
  before(async () => {
    await applyMigrationsToTestPglite();
    await ensureDarkSchema();
  });

  it("dismisses an anomaly, leaves other signals alone, and Undo restores it", async () => {
    const keep = await insertAnomaly("A second page changed without notice.");
    const gone = await insertAnomaly("A monitored page changed without notice.");

    let ids = await worthIds();
    assert.ok(ids.includes(`anomaly:${gone}`), "the anomaly was not offered before dismissal");

    const dismissed = await dismissWorthSignalFor(NEWSROOM, { kind: "changed", id: `anomaly:${gone}` });
    assert.deepEqual(dismissed, { ok: true, restored: false });

    ids = await worthIds();
    assert.ok(!ids.includes(`anomaly:${gone}`), "a dismissed anomaly is still in the pile");
    assert.ok(ids.includes(`anomaly:${keep}`), "dismissing one anomaly hid another");

    const restored = await dismissWorthSignalFor(NEWSROOM, { kind: "changed", id: `anomaly:${gone}`, undo: true });
    assert.deepEqual(restored, { ok: true, restored: true });
    assert.ok((await worthIds()).includes(`anomaly:${gone}`), "Undo did not bring the anomaly back");
  });

  it("dismisses a dark signal and Undo restores it", async () => {
    const signal = await insertSignal("Council agenda omits the promised transit update");
    assert.ok((await worthIds()).includes(`signal:${signal}`));

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "signal", id: `signal:${signal}` })).ok, true);
    assert.ok(!(await worthIds()).includes(`signal:${signal}`));

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "signal", id: `signal:${signal}`, undo: true })).ok, true);
    assert.ok((await worthIds()).includes(`signal:${signal}`));
  });

  it("dismisses a monitor change without pausing or deleting the monitor", async () => {
    const url = `https://example.gov/agenda-${Date.now()}`;
    const monitor = await insertMonitor(url);
    const sql = await getSql();
    assert.ok((await worthIds()).includes(`monitor:${url}`));

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "changed", id: `monitor:${url}` })).ok, true);
    assert.ok(!(await worthIds()).includes(`monitor:${url}`));

    const [after] = await sql<{ enabled: boolean; last_outcome: string; signal_dismissed_at: unknown }>`
      select enabled, last_outcome, signal_dismissed_at from source_monitors where id = ${monitor}
    `;
    assert.equal(after!.enabled, true, "the monitor was paused");
    assert.equal(after!.last_outcome, "changed", "the monitor's own outcome was rewritten");
    assert.ok(after!.signal_dismissed_at, "the dismissal state was not recorded");

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "changed", id: `monitor:${url}`, undo: true })).ok, true);
    assert.ok((await worthIds()).includes(`monitor:${url}`));
  });

  it("closes a frontier item with prior_status kept, and Undo reopens it", async () => {
    const frontier = await insertFrontier(`https://example.gov/frontier-${Date.now()}`);
    const sql = await getSql();
    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "url", id: `frontier:${frontier}` })).ok, true);

    const [closed] = await sql<{ status: string; closed_reason: string | null; prior_status: string | null }>`
      select status, closed_reason, prior_status from frontier_items where id = ${frontier}
    `;
    assert.equal(closed!.status, "closed");
    assert.equal(closed!.closed_reason, "Dismissed by the editor");
    assert.equal(closed!.prior_status, "open");

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "url", id: `frontier:${frontier}`, undo: true })).ok, true);
    const [open] = await sql<{ status: string; closed_reason: string | null; prior_status: string | null }>`
      select status, closed_reason, prior_status from frontier_items where id = ${frontier}
    `;
    assert.equal(open!.status, "open");
    assert.equal(open!.closed_reason, null);
    assert.equal(open!.prior_status, null);
  });

  it("hides a lead from signals without killing it", async () => {
    const lead = await insertLead(`A lead worth hiding ${Date.now()}`);
    const sql = await getSql();

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "lead", id: `lead:${lead}` })).ok, true);
    const [row] = await sql<{ status: string; signal_dismissed_at: unknown }>`
      select status, signal_dismissed_at from leads where id = ${lead}
    `;
    assert.equal(row!.status, "new", "dismissing a signal changed the lead's status");
    assert.ok(row!.signal_dismissed_at);

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "lead", id: `lead:${lead}`, undo: true })).ok, true);
    const [back] = await sql<{ signal_dismissed_at: unknown }>`
      select signal_dismissed_at from leads where id = ${lead}
    `;
    assert.equal(back!.signal_dismissed_at, null);
  });

  it("dismisses a promise and Undo restores it", async () => {
    const promise = await insertPromise(`A promise still open ${Date.now()}`);
    const sql = await getSql();

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "promise", id: `promise:${promise}` })).ok, true);
    assert.ok(!(await worthIds()).includes(`promise:${promise}`));

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "promise", id: `promise:${promise}`, undo: true })).ok, true);
    assert.ok((await worthIds()).includes(`promise:${promise}`));
    const [row] = await sql<{ status: string }>`select status from dark_promises where id = ${promise}`;
    assert.equal(row!.status, "open", "dismissal rewrote the promise's own status");
  });

  it("writes one audit row and refuses a row in another newsroom", async () => {
    const mine = await insertAnomaly("A page changed in my newsroom.");
    const theirs = await insertAnomaly("A page changed elsewhere.", OTHER_NEWSROOM, "other-editor");

    assert.equal((await dismissWorthSignalFor(NEWSROOM, { kind: "changed", id: `anomaly:${mine}` }, USER)).ok, true);

    const sql = await getSql();
    const audits = await sql<{ count: number }>`
      select count(*)::int as count from audit_events
      where action = 'signal-dismiss' and newsroom_id = ${NEWSROOM}
        and detail like ${`%"id":"anomaly:${mine}"%`}
    `;
    assert.equal(audits[0]!.count, 1);

    const refused = await dismissWorthSignalFor(NEWSROOM, { kind: "changed", id: `anomaly:${theirs}` });
    assert.equal(refused.ok, false, "a signal from another newsroom was dismissed");
    const [still] = await sql<{ signal_dismissed_at: unknown }>`
      select signal_dismissed_at from anomalies where id = ${theirs}
    `;
    assert.equal(still!.signal_dismissed_at, null);
  });
});
