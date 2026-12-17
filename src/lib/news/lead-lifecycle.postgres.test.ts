import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import {
  integrationRequested,
  probePostgres,
  resolveAdminUrl,
  withDatabase,
} from "../test-support/pg-admin.ts";

/*
  W467-5, on real PostgreSQL: releasing a held lead goes through the same
  restore write as a hold's Undo. A lead that still has a written draft returns
  to `drafted` after the drafted warning is approved; a lead with no draft
  returns directly to `new`.

  The first call for the drafted lead must not write: the warning is the desk's
  ordinary "warn, never block" gate, and the approved retry is the write that
  carries the override. Before the held-lead inference in
  `restoreKilledLeadForEditor`, that retry wrote `new` and orphaned the draft.
*/
const adminUrl = integrationRequested() ? resolveAdminUrl() : "";
const probe = integrationRequested()
  ? await probePostgres(adminUrl)
  : {
      ok: false as const,
      reason: "set TEST_POSTGRES_ADMIN_URL; W467-5 runs against the throwaway PostgreSQL",
    };
const skip = probe.ok ? false : probe.reason;
const databaseName = `town_w467_release_${process.pid}_${Date.now()}`;
let created = false;
let db: typeof import("../db.ts");
let restoreKilledLeadForEditor: typeof import("./lead-lifecycle.ts").restoreKilledLeadForEditor;

if (probe.ok) {
  before(async () => {
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`create database ${databaseName}`);
      created = true;
    } finally {
      await admin.end();
    }
    process.env.DATABASE_URL = new URL(withDatabase(adminUrl, databaseName)).toString();
    db = await import("../db.ts");
    ({ restoreKilledLeadForEditor } = await import("./lead-lifecycle.ts"));
    const sql = await db.getSql();
    const migrationDir = resolve(process.cwd(), "migrations");
    for (const name of readdirSync(migrationDir)
      .filter((entry) => /^\d+.*\.sql$/.test(entry))
      .sort()) {
      await sql.query(readFileSync(resolve(migrationDir, name), "utf8"));
    }
  });

  after(async () => {
    await db?.closePoolForTests();
    if (!created) return;
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where datname=$1 and pid<>pg_backend_pid()",
        [databaseName],
      );
      await admin.query(`drop database ${databaseName}`);
    } finally {
      await admin.end();
    }
  });
}

test("W467-5: Release puts a held lead with a draft back to drafted and one without a draft to new", { skip }, async () => {
  const sql = await db.getSql();
  const editor = { userId: "w467-release-editor", newsroomId: 1 };

  const [withDraft] = await sql<{ id: number }>`
    insert into leads (user_id, newsroom_id, headline, why, status)
    values (${editor.userId}, ${editor.newsroomId}, ${"Held lead with a saved draft"}, ${"Fixture"}, ${"held"})
    returning id
  `;
  const [withoutDraft] = await sql<{ id: number }>`
    insert into leads (user_id, newsroom_id, headline, why, status)
    values (${editor.userId}, ${editor.newsroomId}, ${"Held lead with no draft"}, ${"Fixture"}, ${"held"})
    returning id
  `;
  assert.ok(withDraft && withoutDraft);
  await sql`
    insert into drafts (user_id, newsroom_id, lead_id, headline, body, topic)
    values (${editor.userId}, ${editor.newsroomId}, ${withDraft.id}, ${"Saved draft headline"}, ${"Saved draft prose."}, ${"council"})
  `;

  const warned = await restoreKilledLeadForEditor(sql, editor, { id: withDraft.id });
  assert.equal(warned.ok, false);
  assert.equal("warning" in warned ? warned.warning.key : "", "lead-status-drafted");
  const [stillHeld] = await sql<{ status: string }>`select status from leads where id = ${withDraft.id}`;
  assert.equal(stillHeld?.status, "held", "the warning does not announce or write a release");

  const restoredDraft = await restoreKilledLeadForEditor(sql, editor, {
    id: withDraft.id,
    override: ["lead-status-drafted"],
  });
  assert.deepEqual(restoredDraft, { ok: true, status: "drafted" });
  const [drafted] = await sql<{ status: string }>`select status from leads where id = ${withDraft.id}`;
  assert.equal(drafted?.status, "drafted", "the approved Release returns the draft to its drafted lead");

  const restoredOpen = await restoreKilledLeadForEditor(sql, editor, { id: withoutDraft.id });
  assert.deepEqual(restoredOpen, { ok: true, status: "new" });
  const [open] = await sql<{ status: string }>`select status from leads where id = ${withoutDraft.id}`;
  assert.equal(open?.status, "new", "a held lead with no draft returns to New");
});
