// guards: meeting leads filed before 0.8.4 keep score 0 and a procedural headline forever.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import {
  MEETING_LEAD_BACKFILL_TASK,
  backfillMeetingLeads,
  backfillMeetingLeadScores,
} from "./meeting-lead-backfill.server.ts";

function makeSql(db: PGlite): Sql {
  const tag = async <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.reduce((out, part, i) => out + (i ? `$${i}` : "") + part, "");
    return (await db.query<T>(query, values)).rows;
  };
  return Object.assign(tag, {
    query: async <T>(text: string, params: unknown[] = []) =>
      (await db.query<T>(text, params)).rows,
  }) as Sql;
}

const NOW = new Date("2026-12-05T12:00:00Z");

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create table leads(
      id integer primary key, newsroom_id integer, headline text, why text default '',
      evidence text, newsworthiness integer default 0, score_parts text, status text,
      meeting_lead_purpose text, meeting_video_id text, killed_at timestamptz, notes_json text
    );
    create table meeting_agenda_chunks(newsroom_id integer, video_id text, item text, title text);
    create table meeting_structured_votes(
      newsroom_id integer, video_id text, item text, established boolean,
      motion text, tally text, result text
    );
  `);
  const sql = makeSql(db);
  return { db, sql };
}

async function lead(sql: Sql, id: number) {
  const [row] = await sql.query<{
    newsworthiness: number;
    score_parts: string | null;
    headline: string;
    status: string;
  }>(`select newsworthiness, score_parts, headline, status from leads where id = $1`, [id]);
  return row!;
}

test("an old transcript-story lead gets a real score and the picker's headline from the stored capture", async () => {
  const { db, sql } = await fixture();
  try {
    await sql.query(
      `insert into leads(id,newsroom_id,headline,newsworthiness,status,meeting_lead_purpose,meeting_video_id,killed_at,notes_json)
       values (1,7,'City Council Regular Session - December 1, 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE',0,'new','transcript-story','vid-1',null,$1)`,
      [JSON.stringify({ meeting: { title: "City Council Regular Session - December 1, 2026", date: "2026-12-01T19:00:00Z", videoId: "vid-1" } })],
    );
    await sql.query(
      `insert into meeting_agenda_chunks(newsroom_id,video_id,item,title) values
         (7,'vid-1','2','ROLL CALL - PLEDGE OF ALLEGIANCE'),
         (7,'vid-1','4','Ordinance O-2026-47 on second reading')`,
    );
    await sql.query(
      `insert into meeting_structured_votes(newsroom_id,video_id,item,established,motion,tally,result)
       values (7,'vid-1','4',true,'Approve Ordinance O-2026-47','6-1','Passed')`,
    );

    const report = await backfillMeetingLeads(sql, { now: NOW });
    assert.deepEqual(report, { scored: 1, headlined: 1, noCaptureData: 0 });

    const row = await lead(sql, 1);
    // Council session inside the 7-day window: impact and immediacy floored at 4.
    assert.equal(row.newsworthiness, 12);
    assert.notEqual(row.score_parts, null);
    assert.match(row.headline, /Ordinance O-2026-47/);
    assert.doesNotMatch(row.headline, /ROLL CALL/);
    assert.equal(row.status, "new");
  } finally {
    await db.close();
  }
});

test("killed and published transcript-story leads are never touched", async () => {
  const { db, sql } = await fixture();
  try {
    await sql.query(
      `insert into leads(id,newsroom_id,headline,newsworthiness,status,meeting_lead_purpose,meeting_video_id,notes_json) values
        (2,7,'Old killed lead',0,'killed','transcript-story','vid-2',$1),
        (3,7,'Old published lead',0,'published','transcript-story','vid-3',$1)`,
      [JSON.stringify({ meeting: { title: "Historic Preservation Commission", date: "2026-11-01", videoId: "vid-2" } })],
    );
    const report = await backfillMeetingLeads(sql, { now: NOW });
    assert.deepEqual(report, { scored: 0, headlined: 0, noCaptureData: 0 });
    assert.equal((await lead(sql, 2)).newsworthiness, 0);
    assert.equal((await lead(sql, 3)).newsworthiness, 0);
  } finally {
    await db.close();
  }
});

test("a lead with no stored capture is re-scored and its headline is left alone", async () => {
  const { db, sql } = await fixture();
  try {
    await sql.query(
      `insert into leads(id,newsroom_id,headline,newsworthiness,status,meeting_lead_purpose,meeting_video_id,notes_json)
       values (4,7,'item 10 Comments from HPC Commissioners',0,'held','transcript-story','vid-missing',$1)`,
      [JSON.stringify({ meeting: { title: "Historic Preservation Commission - December 3, 2026", date: "2026-12-03", videoId: "vid-missing" } })],
    );
    const report = await backfillMeetingLeads(sql, { now: NOW });
    assert.deepEqual(report, { scored: 1, headlined: 0, noCaptureData: 1 });
    const row = await lead(sql, 4);
    assert.notEqual(row.newsworthiness, 0);
    assert.equal(row.headline, "item 10 Comments from HPC Commissioners");
    assert.equal(row.status, "held");
  } finally {
    await db.close();
  }
});

test("the boot task runs once per database (marker) and retries only if it failed", async () => {
  const { db, sql } = await fixture();
  try {
    await sql.query(
      `insert into leads(id,newsroom_id,headline,newsworthiness,status,meeting_lead_purpose,meeting_video_id,notes_json)
       values (5,7,'Historic Preservation Commission: item 10 Comments',0,'new','transcript-story',null,$1)`,
      [JSON.stringify({ meeting: { title: "Historic Preservation Commission", date: "2026-12-03" } })],
    );
    const first = await backfillMeetingLeadScores(sql, { now: NOW });
    assert.equal(first.ran, true);
    assert.equal(first.scored, 1);

    // A lead inserted after the marker is not picked up by a later boot.
    await sql.query(
      `insert into leads(id,newsroom_id,headline,newsworthiness,status,meeting_lead_purpose,meeting_video_id,notes_json)
       values (6,7,'Later lead',0,'new','transcript-story',null,'{}')`,
    );
    const second = await backfillMeetingLeadScores(sql, { now: NOW });
    assert.deepEqual(second, { ran: false, scored: 0, headlined: 0, noCaptureData: 0 });
    assert.equal((await lead(sql, 6)).newsworthiness, 0);

    const [marker] = await sql.query<{ name: string }>(
      `select name from _schema_ensure_state where name = $1`,
      [MEETING_LEAD_BACKFILL_TASK],
    );
    assert.equal(marker?.name, MEETING_LEAD_BACKFILL_TASK);
  } finally {
    await db.close();
  }
});
