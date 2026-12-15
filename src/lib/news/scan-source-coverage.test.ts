// guards: a skipped source's status and last-read date must survive in the scan record.
import assert from "node:assert/strict";
import { it } from "node:test";
import { getSql } from "../db.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";
import {
  manualScanCoverage,
  markAgendaShown,
  parseScanSourceCoverage,
  scanCoverageCounts,
  scheduledScanCoverage,
  updateScanCoverageEntry,
} from "./scan-source-coverage.ts";
import { saveScanSourceCoverage } from "./scan-source-coverage.server.ts";

it("records one skipped source when a three-source scan has a cap of two", async () => {
  await applyMigrationsToTestPglite();
  const sql = await getSql();
  const newsroomId = 907604;
  const startedAt = "2026-10-08T12:00:00.000Z";
  await sql.query("insert into newsrooms(id,name) values($1,$2) on conflict(id) do nothing", [
    newsroomId,
    "Coverage fixture",
  ]);
  const [run] = await sql.query<{ id: number }>(
    "insert into scan_runs(user_id,newsroom_id) values($1,$2) returning id",
    ["coverage-fixture", newsroomId],
  );
  assert.ok(run);
  const sources = [
    {
      id: 1,
      title: "School board",
      url: "https://fixture.example/schools",
      kind: "school",
      tier: "A",
      last_ok_at: "2026-10-01T12:00:00.000Z",
    },
    {
      id: 2,
      title: "Police updates",
      url: "https://fixture.example/police",
      kind: "public-safety",
      tier: "A",
      last_ok_at: null,
    },
    {
      id: 3,
      title: "New development",
      url: "https://fixture.example/development",
      kind: "development",
      tier: "B",
      last_ok_at: "2026-09-20T12:00:00.000Z",
    },
  ];
  try {
    const scheduled = scheduledScanCoverage(sources, [1, 2], [{ sourceId: 3, reason: "over-budget" }]);
    assert.equal(scanCoverageCounts(scheduled).total, 3);
    assert.equal(scanCoverageCounts(scheduled).skipped, 1);
    let coverage = manualScanCoverage(sources, 2);
    coverage = updateScanCoverageEntry(coverage, 1, { status: "read", readAt: startedAt });
    coverage = updateScanCoverageEntry(coverage, 2, { status: "read", readAt: startedAt });
    coverage = parseScanSourceCoverage(JSON.stringify(coverage));
    await saveScanSourceCoverage(sql, newsroomId, run.id, coverage);
    const [saved] = await sql.query<{ source_coverage: unknown }>(
      "select source_coverage from scan_runs where newsroom_id=$1 and id=$2",
      [newsroomId, run.id],
    );
    const persisted = parseScanSourceCoverage(saved?.source_coverage);
    assert.deepEqual(scanCoverageCounts(persisted), {
      total: 3,
      read: 2,
      skipped: 1,
      blocked: 0,
      pending: 0,
    });
    assert.equal(persisted[2]?.status, "skipped");
    assert.equal(persisted[2]?.title, "New development");
    assert.equal(persisted[2]?.lastReadAt, "2026-09-20T12:00:00.000Z");
  } finally {
    await sql.query("delete from scan_runs where newsroom_id=$1", [newsroomId]);
    await sql.query("delete from newsrooms where id=$1", [newsroomId]);
  }
});

it("records which agenda documents were shown, per local day, inside the existing coverage JSON", () => {
  const entries = manualScanCoverage(
    [
      { id: 1, title: "Council agendas", url: "https://fixture.example/council", kind: "official", tier: "A" },
      { id: 2, title: "Brief", url: "https://fixture.example/brief", kind: "page", tier: "C" },
    ],
    2,
  );
  const marked = markAgendaShown(
    entries,
    1,
    ["fixture.example/agendadoc?meetingTemplateId=7", "fixture.example/agendadoc?meetingTemplateId=8"],
    "2026-12-15",
  );
  assert.deepEqual(marked[0]?.agendaShown, {
    "fixture.example/agendadoc?meetingTemplateId=7": "2026-12-15",
    "fixture.example/agendadoc?meetingTemplateId=8": "2026-12-15",
  });
  assert.equal(marked[1]?.agendaShown, undefined, "another source's entry is untouched");

  const updated = updateScanCoverageEntry(marked, 1, { status: "read", readAt: "2026-12-15T18:00:00.000Z" });
  assert.deepEqual(updated[0]?.agendaShown, marked[0]?.agendaShown, "a status update keeps the shown days");

  const later = markAgendaShown(updated, 1, ["fixture.example/agendadoc?meetingTemplateId=7"], "2026-12-16");
  assert.equal(later[0]?.agendaShown?.["fixture.example/agendadoc?meetingTemplateId=7"], "2026-12-16");
  assert.equal(
    later[0]?.agendaShown?.["fixture.example/agendadoc?meetingTemplateId=8"],
    "2026-12-15",
    "an agenda not shown today keeps its earlier day",
  );

  const roundTripped = parseScanSourceCoverage(JSON.stringify(later));
  assert.deepEqual(roundTripped[0]?.agendaShown, later[0]?.agendaShown);
  assert.equal(roundTripped[1]?.agendaShown, undefined);
});

it("ignores malformed agendaShown values rather than trusting them", () => {
  const raw = JSON.stringify([
    {
      sourceId: 1,
      title: "Council agendas",
      url: "https://fixture.example/council",
      kind: "official",
      tier: "A",
      status: "read",
      reasonCode: null,
      reason: null,
      lastReadAt: null,
      agendaShown: {
        "fixture.example/agendadoc?meetingTemplateId=7": "2026-12-15",
        "fixture.example/agendadoc?meetingTemplateId=8": "not-a-day",
        "fixture.example/agendadoc?meetingTemplateId=9": 42,
        "": "2026-12-15",
      },
    },
    {
      sourceId: 2,
      title: "Brief",
      url: "https://fixture.example/brief",
      kind: "page",
      tier: "C",
      status: "read",
      reasonCode: null,
      reason: null,
      lastReadAt: null,
      agendaShown: { "fixture.example/agendadoc?meetingTemplateId=10": "December 15" },
    },
  ]);
  const parsed = parseScanSourceCoverage(raw);
  assert.deepEqual(parsed[0]?.agendaShown, {
    "fixture.example/agendadoc?meetingTemplateId=7": "2026-12-15",
  });
  assert.equal(parsed[1]?.agendaShown, undefined, "an entry with no valid days omits the field");
});
