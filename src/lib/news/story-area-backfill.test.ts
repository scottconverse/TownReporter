import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { getSql } from "../db.ts";
import { backfillColoradoArea } from "./story-area-backfill.server.ts";

const NEWSROOM = 98472;

async function reset(): Promise<void> {
  const sql = await getSql();
  await sql.query("delete from articles where newsroom_id=$1", [NEWSROOM]);
  await sql.query("delete from paper_settings where newsroom_id=$1", [NEWSROOM]);
  await sql.query(
    "insert into paper_settings(newsroom_id, onboarded, city, state) values($1, true, 'Longmont', 'Colorado')",
    [NEWSROOM],
  );
}

async function addArticle(
  slug: string,
  headline: string,
  body: string,
  area: string | null,
  status = "published",
): Promise<number> {
  const sql = await getSql();
  const [row] = await sql.query<{ id: number }>(
    `insert into articles (user_id, newsroom_id, slug, headline, dek, body, topic, source_urls, status, published_at, area)
     values ('backfill-test', $1, $2, $3, 'A dek.', $4, 'council', '[]', $5, now(), $6)
     returning id`,
    [NEWSROOM, slug, headline, body, status, area],
  );
  return row.id;
}

async function areaOf(id: number): Promise<string | null> {
  const sql = await getSql();
  const [row] = await sql.query<{ area: string | null }>(
    "select area from articles where id=$1",
    [id],
  );
  return row?.area ?? null;
}

beforeEach(async () => {
  await reset();
});

it("moves a null-area Colorado story, leaves Longmont, set rows, and drafts alone, and is idempotent", async () => {
  const colorado = await addArticle(
    "backfill-colorado",
    "Colorado lawmakers advance budget proposal",
    "Lawmakers advanced the proposal on Tuesday.",
    null,
  );
  const longmont = await addArticle(
    "backfill-longmont",
    "Longmont council approves budget",
    "The vote was 5-2.",
    null,
  );
  const alreadySet = await addArticle(
    "backfill-already-set",
    "Colorado regulators finish Xcel tariff talks",
    "New rates start Jan. 8.",
    "longmont",
  );
  const draft = await addArticle(
    "backfill-draft",
    "Colorado lawmakers advance second proposal",
    "The vote was 6-1.",
    null,
    "draft",
  );

  const first = await backfillColoradoArea({ newsroomId: NEWSROOM });
  assert.equal(first.scanned, 2, "only published null-area rows are scanned");
  assert.deepEqual(first.matched.map((m) => m.id), [colorado]);
  assert.equal(first.updated, 1);
  assert.equal(await areaOf(colorado), "colorado");
  assert.equal(await areaOf(longmont), null);
  assert.equal(await areaOf(alreadySet), "longmont");
  assert.equal(await areaOf(draft), null);

  const second = await backfillColoradoArea({ newsroomId: NEWSROOM });
  assert.equal(second.scanned, 1, "the Longmont row is still null and still scanned");
  assert.equal(second.matched.length, 0);
  assert.equal(second.updated, 0);
  assert.equal(await areaOf(colorado), "colorado");
  assert.equal(await areaOf(longmont), null);
});

it("dry run reports the match without changing the row", async () => {
  const colorado = await addArticle(
    "backfill-dry-run",
    "CDOT report finds more motorcycle sideswipe crashes",
    "The report was released Tuesday.",
    null,
  );

  const dry = await backfillColoradoArea({ newsroomId: NEWSROOM, dryRun: true });
  assert.deepEqual(dry.matched.map((m) => m.id), [colorado]);
  assert.equal(dry.updated, 0);
  assert.equal(dry.dryRun, true);
  assert.equal(await areaOf(colorado), null);
});
