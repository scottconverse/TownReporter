import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { fileScanLeads, type SqlTag } from "./lead-filing.ts";
import type { DupCheckOutcome } from "./dup-check.ts";

/*
  Item 3 (scan reread): a same-item agenda preview and news lead are linked with
  the desk's existing "Possible duplicate - compare" mechanism
  (`possible_duplicate_of` + `dup_kind='possible'`), not merged and not stamped
  away. The live scan-157 pair is the wording below:

    preview: "Agenda preview: Longmont council to vote Dec. 15 on economic
              incentive for Ursa Major Technologies"
    news:    "Longmont council to weigh up to $1 million in rebates for Ursa
              Major"

  `lead-match.test.ts` pins the word-rule route and strength. These tests pin
  what `fileScanLeads` stores when both sightings arrive in one scan, in either
  order, and when the preview already exists on the desk.
*/

const PLACE = { city: "Longmont", state: "Colorado", county: "Boulder" };
const PREVIEW =
  "Agenda preview: Longmont council to vote Dec. 15 on economic incentive for Ursa Major Technologies";
const NEWS = "Longmont council to weigh up to $1 million in rebates for Ursa Major";
const PREVIEW_URL =
  "https://longmont.primegov.com/Public/CompiledDocument?meetingTemplateId=16823&compileOutputType=1";
const NEWS_URL = "https://www.longmontbrief.com/p/ursa-major-rebates";

const PREVIEW_LEAD = {
  headline: PREVIEW,
  why: "The council will vote Dec. 15 on a sales and use tax rebate for Ursa Major Technologies.",
  topic: "council",
  source_urls: [PREVIEW_URL],
  is_event: true,
};

const NEWS_LEAD = {
  headline: NEWS,
  why: "Longmont is considering up to $1 million in rebates for Ursa Major.",
  topic: "council",
  source_urls: [NEWS_URL],
  is_event: true,
};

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

type Row = {
  id: number;
  headline: string;
  status: string;
  possible_duplicate_of: number | null;
  dup_kind: string | null;
  dup_ai_same: boolean | null;
  dup_ai_target: string | null;
};

async function rows(sql: SqlTag): Promise<Row[]> {
  return sql<Row>`select id, headline, status, possible_duplicate_of, dup_kind,
    dup_ai_same, dup_ai_target from leads order by id`;
}

describe("agenda preview linked to the news lead for the same item", () => {
  it("links the two rows when the preview is filed first in the same scan", async () => {
    const db = await scratch();
    try {
      const sql = makeSql(db);
      const result = await fileScanLeads(
        sql,
        { userId: "test" },
        1,
        901,
        [PREVIEW_LEAD, NEWS_LEAD],
        [],
        PLACE,
      );

      assert.equal(result.leadsCreated, 2, "a preview and a news lead stay two rows");
      assert.equal(result.mergedSameScan, 0, "a preview/news pair is never merged into one row");
      assert.equal(result.possibleMatched, 1);
      const filed = await rows(sql);
      assert.equal(filed[0]!.headline, PREVIEW);
      assert.equal(filed[1]!.headline, NEWS);
      assert.equal(filed[0]!.possible_duplicate_of, null);
      assert.equal(filed[1]!.possible_duplicate_of, filed[0]!.id);
      assert.equal(filed[1]!.dup_kind, "possible");
      assert.equal(filed[1]!.status, "new", "the news lead stays on the desk for comparison");
    } finally {
      await db.close();
    }
  });

  it("links the two rows when the news lead is filed first in the same scan", async () => {
    const db = await scratch();
    try {
      const sql = makeSql(db);
      const result = await fileScanLeads(
        sql,
        { userId: "test" },
        1,
        902,
        [NEWS_LEAD, PREVIEW_LEAD],
        [],
        PLACE,
      );

      assert.equal(result.leadsCreated, 2);
      const filed = await rows(sql);
      assert.equal(filed[0]!.headline, NEWS);
      assert.equal(filed[1]!.headline, PREVIEW);
      assert.equal(filed[0]!.possible_duplicate_of, null);
      assert.equal(filed[1]!.possible_duplicate_of, filed[0]!.id);
      assert.equal(filed[1]!.dup_kind, "possible");
    } finally {
      await db.close();
    }
  });

  it("links a preview and a differently worded news lead when the same-story finder names the pair", async () => {
    const db = await scratch();
    try {
      const sql = makeSql(db);
      const preview = {
        ...PREVIEW_LEAD,
        headline: PREVIEW,
      };
      const differentWording = {
        ...NEWS_LEAD,
        headline: "Council to weigh rebates for Longmont rocket company",
        why: "The council is weighing rebates for a Longmont rocket company.",
      };
      const dupCheck: DupCheckOutcome = {
        decisions: new Map(),
        model: "deepseek-v4.1-flash:1214-cloud",
        failure: null,
        asked: 1,
        skipped: 0,
        sameStory: new Map([
          [
            1,
            {
              kind: "new",
              candidate: 0,
              why: "Both describe the same proposed rebate for the rocket company.",
            },
          ],
        ]),
      };

      const result = await fileScanLeads(
        sql,
        { userId: "test" },
        1,
        904,
        [preview, differentWording],
        [],
        PLACE,
        dupCheck,
      );

      assert.equal(result.leadsCreated, 2, "the model's same-story verdict must not merge these two rows");
      assert.equal(result.mergedSameScan, 0);
      const filed = await rows(sql);
      assert.equal(filed[0]!.headline, PREVIEW);
      assert.equal(filed[1]!.headline, differentWording.headline);
      assert.equal(filed[1]!.possible_duplicate_of, filed[0]!.id);
      assert.equal(filed[1]!.dup_kind, "possible");
    } finally {
      await db.close();
    }
  });

  it("links a new news lead to an existing preview, even when the pair check says no", async () => {
    const db = await scratch();
    try {
      const sql = makeSql(db);
      const seeded = await sql<{ id: number }>`
        insert into leads (user_id, newsroom_id, headline, why, topic, status, source_urls, newsworthiness)
        values (${"test"}, ${1}, ${PREVIEW}, ${PREVIEW_LEAD.why}, ${"council"}, ${"new"},
                ${JSON.stringify([PREVIEW_URL])}, 7)
        returning id
      `;
      const previewId = seeded[0]!.id;
      const existing = [
        {
          id: previewId,
          status: "new",
          headline: PREVIEW,
          source_urls: [PREVIEW_URL],
          topic: "council",
          why: PREVIEW_LEAD.why,
        },
      ];
      const dupCheck: DupCheckOutcome = {
        decisions: new Map([
          [
            0,
            {
              lead: {
                headline: PREVIEW,
                verdict: { same: false, why: "The headlines use different wording." },
              },
            },
          ],
        ]),
        model: "deepseek-v4.1-flash:1214-cloud",
        failure: null,
        asked: 1,
        skipped: 0,
      };

      const result = await fileScanLeads(
        sql,
        { userId: "test" },
        1,
        903,
        [NEWS_LEAD],
        existing,
        PLACE,
        dupCheck,
      );

      assert.equal(result.leadsCreated, 1);
      assert.equal(result.possibleMatched, 1, "the deterministic agenda link is kept");
      assert.equal(result.dupCheckCleared, 0);
      const filed = (await rows(sql)).find((row) => row.id !== previewId)!;
      assert.equal(filed.possible_duplicate_of, previewId);
      assert.equal(filed.dup_kind, "possible");
      assert.equal(filed.status, "new");
      assert.equal(filed.dup_ai_same, false, "the model's answer is still recorded on the row");
      assert.equal(filed.dup_ai_target, PREVIEW);
    } finally {
      await db.close();
    }
  });
});
