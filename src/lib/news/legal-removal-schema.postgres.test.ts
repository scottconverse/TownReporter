import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "pg";
import {
  integrationRequested,
  probePostgres,
  resolveAdminUrl,
  withDatabase,
} from "../test-support/pg-admin.ts";

/**
 * Two callers can reach ensureLegalSchema() on a fresh database at the same
 * moment: the boot warm-up, a first request after a restart, or two requests
 * that both call ensureRoutineNoticeCheckSchema(). PostgreSQL's
 * `create table if not exists` is not atomic against a concurrent creator --
 * both sessions can try to register the table's row type and one loses with
 * 23505 on pg_type_typname_nsp_index (or 42P07). This resets the legal schema
 * and its marker before every round so the setup really runs from scratch,
 * then checks the same first-use path with sixteen parallel callers.
 */

const adminUrl = integrationRequested() ? resolveAdminUrl() : "";
const probe = integrationRequested()
  ? await probePostgres(adminUrl)
  : { ok: false as const, reason: "set TEST_POSTGRES_ADMIN_URL; CI runs this concurrency proof" };
const skip = probe.ok ? false : probe.reason;
const dbName = `townreporter_legal_schema_race_${process.pid}_${Date.now()}`;
const ROUNDS = 30;
const CALLERS = 16;

let db: typeof import("../db.ts");
let ensureLegalSchema: typeof import("./legal-removal-schema.ts").ensureLegalSchema;
let created = false;

/**
 * Return the disposable database to the fresh-state shape: migrations have
 * created the tables ensureLegalSchema guards, but the legal schema objects
 * and `_schema_ensure_state` marker are absent, so concurrent callers all try
 * to create them at once.
 */
async function resetLegalSchema(sql: Awaited<ReturnType<typeof db.getSql>>) {
  await sql.query(`
    drop table if exists _schema_ensure_state;
    drop table if exists
      legal_removal_events,
      legal_removal_backups,
      legal_removal_targets,
      legal_removal_slugs,
      legal_removal_urls,
      legal_removal_copies,
      legal_removals,
      legal_removal_rooms
      cascade;
    drop function if exists prevent_legal_resurrection() cascade;
    drop function if exists legal_search_article_urls(jsonb) cascade;
    drop function if exists legal_article_url_identity(text) cascade;
    drop function if exists legal_decode_url_path(text) cascade;
  `);
}

if (probe.ok) {
  before(async () => {
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`create database ${dbName}`);
      created = true;
    } finally {
      await admin.end();
    }
    process.env.DATABASE_URL = withDatabase(adminUrl, dbName);
    db = await import("../db.ts");
    ({ ensureLegalSchema } = await import("./legal-removal-schema.ts"));

    const sql = await db.getSql();
    for (const name of readdirSync(resolve(process.cwd(), "migrations"))
      .filter((value) => /^\d+.*\.sql$/.test(value))
      .sort()) {
      await sql.query(readFileSync(resolve(process.cwd(), "migrations", name), "utf8"));
    }
  }, { timeout: 60_000 });

  after(async () => {
    await db?.closePoolForTests();
    if (!created) return;
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query("select pg_terminate_backend(pid) from pg_stat_activity where datname=$1", [dbName]);
      await admin.query(`drop database ${dbName}`);
    } finally {
      await admin.end();
    }
  }, { timeout: 30_000 });
}

test(
  "concurrent first calls of the legal schema setup all succeed",
  { skip, timeout: 120_000 },
  async () => {
    const sql = await db.getSql();
    for (let round = 1; round <= ROUNDS; round += 1) {
      await resetLegalSchema(sql);
      try {
        await Promise.all(Array.from({ length: CALLERS }, () => ensureLegalSchema()));
      } catch (error) {
        const detail = error as { code?: string; constraint?: string; message?: string };
        throw new Error(
          `concurrent ensureLegalSchema failed in round ${round}/${ROUNDS}: ` +
            `code=${detail.code ?? "unknown"} constraint=${detail.constraint ?? "none"} ` +
            `message=${detail.message ?? String(error)}`,
          { cause: error },
        );
      }
      const [marker] = await sql.query<{ fingerprint: string }>(
        "select fingerprint from _schema_ensure_state where name='legal-removal'",
      );
      assert.match(
        marker?.fingerprint ?? "",
        /^[0-9a-f]{64}$/,
        `round ${round}/${ROUNDS} did not leave a completed legal-removal marker`,
      );
    }
  },
);
