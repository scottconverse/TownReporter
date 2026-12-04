import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import {
  MEETING_AUTO_DRAFT_ACTION,
  MEETING_AUTO_DRAFT_MAX_ATTEMPTS,
  tickMeetingAutoDrafts,
} from "./meeting-auto-draft-retry.server.ts";

/**
 * The hourly retry for a council meeting's automatic draft (Dec 4 2026).
 *
 * The capture path presses once. When that press is refused because no model is
 * ready, the story must not be lost: the unattended tick tries again, at most
 * three automatic attempts, and never touches a lead that already has a draft,
 * a live job, a kill/hold, or that is not a City Council session.
 */
function makeSql(db: PGlite): Sql {
  const tag = (async <T>(parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.reduce((out, part, i) => out + (i ? `$${i}` : "") + part, "");
    return (await db.query<T>(text, values)).rows;
  }) as unknown as Sql;
  tag.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await db.query<T>(text, params)).rows;
  return tag;
}

const HEADLINE = "City Council Regular Session - December 1, 2026: item 6 CITY MANAGER'S REPORT";

async function freshDb() {
  const db = new PGlite();
  await db.exec(`
    create table leads (
      id serial primary key,
      user_id text not null default 'owner-1',
      newsroom_id integer not null default 1,
      headline text not null,
      topic text,
      status text not null default 'new',
      meeting_video_id text,
      meeting_artifact_id integer,
      meeting_lead_purpose text,
      created_at timestamptz not null default now(),
      edited_at timestamptz
    );
    create table drafts (id serial primary key, lead_id integer, newsroom_id integer);
    create table desk_jobs (
      id serial primary key, newsroom_id integer, kind text, subject_id integer, status text
    );
    create table audit_events (
      id serial primary key, user_id text not null, action text not null,
      detail text not null default '', created_at timestamptz not null default now(),
      newsroom_id integer not null default 1, subject_kind text, subject_id integer
    );
  `);
  return { db, sql: makeSql(db) };
}

async function addLead(
  db: PGlite,
  overrides: Partial<{
    headline: string;
    status: string;
    purpose: string | null;
    artifact: number | null;
    video: string | null;
    ageDays: number;
    topic: string | null;
  }> = {},
) {
  const o = {
    headline: HEADLINE,
    status: "new",
    purpose: "transcript-story",
    artifact: 407,
    video: "BHtiLFBd9N4",
    ageDays: 0,
    topic: "council",
    ...overrides,
  };
  const rows = await db.query<{ id: number }>(
    `insert into leads (headline, topic, status, meeting_video_id, meeting_artifact_id,
                        meeting_lead_purpose, created_at)
     values ($1,$2,$3,$4,$5,$6, now() - ($7 || ' days')::interval) returning id`,
    [o.headline, o.topic, o.status, o.video, o.artifact, o.purpose, String(o.ageDays)],
  );
  return rows.rows[0]!.id;
}

function harness(outcome: "started" | "refused" | "failed" | "skipped" = "started") {
  const calls: { leadId: number }[] = [];
  const startDraft = (async (_sql: Sql, input: { leadId: number }) => {
    calls.push({ leadId: input.leadId });
    return outcome;
  }) as unknown as typeof import("./meeting-lead-draft.server.ts").startMeetingDraft;
  return { calls, startDraft };
}

describe("the hourly tick retries a refused council meeting draft", () => {
  it("picks a council lead that has no draft and starts the same automatic draft", async () => {
    const { db, sql } = await freshDb();
    try {
      const id = await addLead(db);
      const h = harness("started");
      const result = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.deepEqual(h.calls, [{ leadId: id }]);
      assert.equal(result.started, 1);
      const audits = await db.query<{ detail: string }>(
        "select detail from audit_events where action=$1 and subject_id=$2",
        [MEETING_AUTO_DRAFT_ACTION, id],
      );
      assert.equal(audits.rows.length, 1, "each attempt is recorded");
      assert.equal(JSON.parse(audits.rows[0]!.detail).outcome, "started");
    } finally {
      await db.close();
    }
  });

  it("skips a lead that already has a draft", async () => {
    const { db, sql } = await freshDb();
    try {
      const id = await addLead(db);
      await db.query("insert into drafts (lead_id, newsroom_id) values ($1, 1)", [id]);
      const h = harness();
      const result = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.equal(h.calls.length, 0);
      assert.equal(result.considered, 0);
    } finally {
      await db.close();
    }
  });

  it("skips a lead with a queued or running draft job", async () => {
    const { db, sql } = await freshDb();
    try {
      const queued = await addLead(db);
      const running = await addLead(db);
      await db.query("insert into desk_jobs (newsroom_id, kind, subject_id, status) values (1,'draft',$1,'queued')", [queued]);
      await db.query("insert into desk_jobs (newsroom_id, kind, subject_id, status) values (1,'draft',$1,'running')", [running]);
      const h = harness();
      const result = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.equal(h.calls.length, 0);
      assert.equal(result.considered, 0);
    } finally {
      await db.close();
    }
  });

  it("stops after three automatic attempts and counts them", async () => {
    const { db, sql } = await freshDb();
    try {
      const id = await addLead(db);
      const h = harness("refused");
      for (let i = 0; i < MEETING_AUTO_DRAFT_MAX_ATTEMPTS; i++) {
        await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      }
      // The fourth tick has no attempt left.
      const fourth = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.equal(h.calls.length, MEETING_AUTO_DRAFT_MAX_ATTEMPTS);
      assert.equal(fourth.skipped, 1);
      const count = await db.query<{ n: number }>(
        "select count(*)::int as n from audit_events where action=$1 and subject_id=$2",
        [MEETING_AUTO_DRAFT_ACTION, id],
      );
      assert.equal(count.rows[0]!.n, MEETING_AUTO_DRAFT_MAX_ATTEMPTS);
    } finally {
      await db.close();
    }
  });

  it("never drafts a killed or held lead", async () => {
    const { db, sql } = await freshDb();
    try {
      await addLead(db, { status: "killed" });
      await addLead(db, { status: "held" });
      const h = harness();
      await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.equal(h.calls.length, 0);
    } finally {
      await db.close();
    }
  });

  it("never drafts a board or commission, nor a lead filed outside the three-day window", async () => {
    const { db, sql } = await freshDb();
    try {
      await addLead(db, { headline: "Historic Preservation Commission - December 3, 2026: item 10 Comments" });
      await addLead(db, { ageDays: 4 });
      const h = harness();
      const result = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.equal(h.calls.length, 0);
      assert.equal(result.considered, 0);
    } finally {
      await db.close();
    }
  });

  it("counts a refused attempt and tries again on the next tick", async () => {
    const { db, sql } = await freshDb();
    try {
      const id = await addLead(db);
      const h = harness("refused");
      const first = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      const second = await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.equal(first.refused, 1);
      assert.equal(second.refused, 1);
      assert.equal(h.calls.length, 2);
      const count = await db.query<{ n: number }>(
        "select count(*)::int as n from audit_events where action=$1 and subject_id=$2",
        [MEETING_AUTO_DRAFT_ACTION, id],
      );
      assert.equal(count.rows[0]!.n, 2);
    } finally {
      await db.close();
    }
  });

  it("reads a lead revised inside the window even when it was first filed earlier", async () => {
    const { db, sql } = await freshDb();
    try {
      const id = await addLead(db, { ageDays: 30 });
      await db.query("update leads set edited_at = now() where id = $1", [id]);
      const h = harness();
      await tickMeetingAutoDrafts(sql, { startDraft: h.startDraft });
      assert.deepEqual(h.calls, [{ leadId: id }]);
    } finally {
      await db.close();
    }
  });
});
