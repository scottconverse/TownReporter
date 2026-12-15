import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { fileScanLeads, type SqlTag } from "./lead-filing.ts";
import { formatAgendaDigestBlocks } from "./agenda-preview.ts";
import { scanHeadlineKey } from "./scan-batches.ts";

/*
  Item 1 (scan reread): the "Agenda preview:" prefix is enforced when a lead
  is filed, from the AGENDA ITEMS digest the model actually saw. The prompt
  still asks for the label, but a model that omits it no longer breaks the
  preview/story link. These tests use a real scratch PGlite table so the stored
  headline is what the Queue and the later matching see.

  The negative cases matter as much as the positive one: an unrelated item
  from the same watched source, and a lead about a past meeting item, must not
  gain the label. A headline that already carries it must not get a second one.
*/

const PLACE = { city: "Longmont", state: "Colorado", county: "Boulder" };
const TODAY = "2026-12-15";
const UPCOMING_AGENDA =
  "https://sample.primegov.test/Public/CompiledDocument?meetingTemplateId=71";
const PAST_AGENDA =
  "https://sample.primegov.test/Public/CompiledDocument?meetingTemplateId=70";

const UPCOMING_DIGEST = formatAgendaDigestBlocks([
  {
    url: UPCOMING_AGENDA,
    header: "SAMPLE CITY COUNCIL REGULAR SESSION AGENDA - December 20, 2026 - 7:00 PM",
    meetingDate: "2026-12-20",
    items: [
      "9K. O-2027-01, A Bill For An Ordinance Approving An Economic Incentive Agreement With Ursa Major Technologies First reading. The agreement provides a sales and use tax rebate of up to $1,200,000 over ten years.",
      "9L. Board and Commission Appointments: reappoint three members to the Library Board and appoint two to the Planning Commission",
    ],
  },
]);

const PAST_DIGEST = formatAgendaDigestBlocks([
  {
    url: PAST_AGENDA,
    header: "SAMPLE CITY COUNCIL REGULAR SESSION AGENDA - December 10, 2026 - 7:00 PM",
    meetingDate: "2026-12-10",
    items: [
      "9K. Ordinance approving the Lakeside development agreement",
    ],
  },
]);

function makeSql(db: PGlite): SqlTag {
  return async <T>(parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.reduce((out, part, i) => out + (i ? `$${i}` : "") + part, "");
    return (await db.query<T>(query, values)).rows;
  };
}

async function scratch(): Promise<PGlite> {
  const db = new PGlite();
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
  return db;
}

describe("agenda preview label enforcement", () => {
  it("adds the label once to an upcoming agenda item and leaves other leads alone", async () => {
    const db = await scratch();
    try {
      const sql = makeSql(db);
      const unlabelled = "Council to consider Ursa Major Technologies economic incentive";
      const alreadyLabelled =
        "Agenda preview: Council to vote on Library Board appointments Dec. 20";
      const unrelated = "Sample City police arrest suspect in Main Street burglary";
      const past = "Council to consider Lakeside development agreement";

      const digests = new Map([
        [scanHeadlineKey(unlabelled), UPCOMING_DIGEST],
        [scanHeadlineKey(alreadyLabelled), UPCOMING_DIGEST],
        [scanHeadlineKey(unrelated), UPCOMING_DIGEST],
        [scanHeadlineKey(past), PAST_DIGEST],
      ]);

      const result = await fileScanLeads(
        sql,
        { userId: "test" },
        1,
        901,
        [
          {
            headline: unlabelled,
            why: "The council votes Dec. 20 on a sales tax rebate for Ursa Major Technologies.",
            topic: "council",
            source_urls: [UPCOMING_AGENDA],
            is_event: true,
          },
          {
            headline: alreadyLabelled,
            why: "The council votes Dec. 20 on three Library Board reappointments.",
            topic: "council",
            source_urls: [UPCOMING_AGENDA],
            is_event: true,
          },
          {
            headline: unrelated,
            why: "Police arrested a suspect after a Main Street burglary.",
            topic: "public-safety",
            source_urls: [UPCOMING_AGENDA],
            is_event: true,
          },
          {
            headline: past,
            why: "The council approved the Lakeside development agreement last week.",
            topic: "council",
            source_urls: [PAST_AGENDA],
            is_event: true,
          },
        ],
        [],
        PLACE,
        null,
        undefined,
        undefined,
        { digestsByHeadline: digests, timezone: "America/Denver", today: TODAY },
      );

      assert.equal(result.leadsCreated, 4);
      const rows = await sql<{ headline: string }>`select headline from leads order by id`;
      assert.deepEqual(rows.map((row) => row.headline), [
        `Agenda preview: ${unlabelled}`,
        alreadyLabelled,
        unrelated,
        past,
      ]);
    } finally {
      await db.close();
    }
  });
});
