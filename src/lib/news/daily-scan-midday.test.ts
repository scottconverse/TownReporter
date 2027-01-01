import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getSql } from "../db.ts";
import { readDailyScanPolicy } from "./daily-scan.ts";
import {
  assertDailyScanCanContinue,
  commitDailyScanResults,
  finalizeDailyScanFailure,
  isDailyScanJob,
  tickDailyScans,
} from "./daily-scan.server.ts";
import type { DeskJob } from "./jobs.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";

await applyMigrationsToTestPglite();

const ownerOf = (id: number) => `owner-midday-${id}`;
const runtimeSnapshot = async () => ({
  requestedRuntime: "codex-balanced" as const,
  requestedEffort: null,
  resolvedRuntime: "codex-balanced" as const,
  switchReason: null,
  switchNote: null,
  runtime: "codex-terra" as const,
  modelChoice: "codex-balanced" as const,
  model: "fixture",
  transport: "codex" as const,
});

async function room(id: number) {
  const sql = await getSql();
  await sql.query("insert into newsrooms(id,name) values($1,$2) on conflict (id) do nothing", [
    id,
    `Midday room ${id}`,
  ]);
  await sql.query(
    "insert into paper_settings(newsroom_id,timezone,onboarded) values($1,'UTC',true) on conflict(newsroom_id) do update set timezone='UTC',onboarded=true",
    [id],
  );
  await sql.query(
    "insert into newsroom_members(user_id,role,newsroom_id) values($1,'owner',$2) on conflict(user_id) do nothing",
    [ownerOf(id), id],
  );
  return sql;
}

async function policy(
  newsroomId: number,
  options: { secondEnabled?: boolean; localTime?: string; secondTime?: string; secondCap?: number } = {},
) {
  const sql = await getSql();
  await sql.query(
    `insert into daily_scan_policies(
       newsroom_id,enabled,paused,pause_reason,local_time,runtime,model_effort,source_cap,
       every_day_source_count,selected_source_ids,revision,updated_at,configured_by_user_id,
       second_enabled,second_local_time,second_source_cap
     ) values($1,true,false,null,$6,'codex-terra',null,12,0,'[]'::jsonb,1,now(),$2,$3,$4,$5)`,
    [
      newsroomId,
      ownerOf(newsroomId),
      options.secondEnabled ?? false,
      options.secondTime ?? "12:00",
      options.secondCap ?? 40,
      options.localTime ?? "06:00",
    ],
  );
  return sql;
}

async function source(
  newsroomId: number,
  url: string,
  options: {
    title?: string;
    lastOkAt?: string;
    nextDueAt?: string;
    newsletterUrl?: string | null;
    newsletterSender?: string | null;
    newsletterSignupUrl?: string | null;
  } = {},
) {
  const sql = await getSql();
  const [row] = await sql.query<{ id: number }>(
    `insert into sources(
       user_id,newsroom_id,url,title,kind,tier,status,last_ok_at,next_due_at,
       newsletter_url,newsletter_sender,newsletter_signup_url
     ) values($1,$2,$3,$4,'page','A','accepted',$5,$6,$7,$8,$9) returning id`,
    [
      ownerOf(newsroomId),
      newsroomId,
      url,
      options.title ?? url,
      options.lastOkAt ?? "2026-09-04T10:00:00Z",
      options.nextDueAt ?? "2026-09-06T00:00:00Z",
      options.newsletterUrl ?? null,
      options.newsletterSender ?? null,
      options.newsletterSignupUrl ?? null,
    ],
  );
  return row!.id;
}

async function mainReservation(
  newsroomId: number,
  localDay: string,
  status: "queued" | "running" | "completed" | "failed",
) {
  const sql = await getSql();
  const [row] = await sql.query<{ id: number }>(
    `insert into daily_scan_reservations(
       newsroom_id,local_day,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot,finished_at
     ) values($1,$2::date,$3,1,'{}','[]','{}', case when $3 in ('completed','failed') then now() else null end)
     returning id`,
    [newsroomId, localDay, status],
  );
  return row!.id;
}

async function observation(newsroomId: number, sourceId: number, kind: string, createdAt: string) {
  const sql = await getSql();
  await sql.query(
    "insert into source_observations(newsroom_id,source_id,kind,created_at) values($1,$2,$3,$4)",
    [newsroomId, sourceId, kind, createdAt],
  );
}

async function tick(now: string) {
  return tickDailyScans(new Date(now), { runtimeSnapshot, kick: false });
}

const middayCount = async (newsroomId: number) => {
  const sql = await getSql();
  return Number(
    (
      await sql.query<{ n: number }>(
        "select count(*)::int n from daily_scan_midday_reservations where newsroom_id=$1",
        [newsroomId],
      )
    )[0]!.n,
  );
};

describe("optional midday daily scan", () => {
  beforeEach(async () => {
    // Each test owns a separate newsroom id; no cross-test row cleanup is needed.
  });

  it("reads the midday policy off by default and enables it only when configured", async () => {
    const id = 995001;
    await room(id);
    await policy(id);
    await source(id, "https://news.example.test/");
    await mainReservation(id, "2026-09-04", "completed");

    const shown = await readDailyScanPolicy(id, new Date("2026-09-04T12:05:00Z"));
    assert.equal(shown.secondEnabled, false);
    assert.equal(shown.secondLocalTime, "12:00");
    assert.equal(shown.secondSourceCap, 40);

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 0 });
    assert.equal(await middayCount(id), 0);

    const sql = await getSql();
    await sql.query("update daily_scan_policies set second_enabled=true where newsroom_id=$1", [id]);
    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 1 });
    assert.equal(await middayCount(id), 1);
  });

  it("waits for its local time and for the main scan to finish", async () => {
    const id = 995002;
    await room(id);
    await policy(id, { secondEnabled: true, secondTime: "12:00" });
    await source(id, "https://news.example.test/");
    const mainId = await mainReservation(id, "2026-09-04", "running");

    assert.deepEqual(await tick("2026-09-04T11:59:00Z"), { reserved: 0 });
    assert.deepEqual(await tick("2026-09-04T12:00:00Z"), { reserved: 0 });
    assert.equal(await middayCount(id), 0);

    const sql = await getSql();
    await sql.query(
      "update daily_scan_reservations set status='completed',finished_at=now() where id=$1",
      [mainId],
    );
    assert.deepEqual(await tick("2026-09-04T12:00:00Z"), { reserved: 1 });
    assert.equal(await middayCount(id), 1);
  });

  it("does not run before a main scan exists or while any scan is queued or running", async () => {
    const id = 995003;
    const sql = await room(id);
    await policy(id, { secondEnabled: true, localTime: "18:00" });
    await source(id, "https://news.example.test/");

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 0 });
    const mainId = await mainReservation(id, "2026-09-04", "failed");

    await sql.query(
      "insert into daily_scan_reservations(newsroom_id,local_day,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot) values($1,'2026-09-03','queued',1,'{}','[]','{}')",
      [id],
    );
    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 0 });
    await sql.query(
      "update daily_scan_reservations set status='completed',finished_at=now() where newsroom_id=$1 and local_day='2026-09-03'",
      [id],
    );

    await sql.query(
      "insert into daily_scan_midday_reservations(newsroom_id,local_day,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot) values($1,'2026-09-03','queued',1,'{}','[]','{}')",
      [id],
    );
    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 0 });
    await sql.query(
      "update daily_scan_midday_reservations set status='completed',finished_at=now() where newsroom_id=$1 and local_day='2026-09-03'",
      [id],
    );

    const [openRun] = await sql.query<{ id: number }>(
      "insert into scan_runs(user_id,newsroom_id,execution_origin) values($1,$2,'manual') returning id",
      [ownerOf(id), id],
    );
    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 0 });
    await sql.query("update scan_runs set finished_at=now() where id=$1", [openRun!.id]);

    // A run abandoned days ago (its job failed, finished_at never set) is not a
    // scan in progress: live had two from a month earlier.
    await sql.query(
      "insert into scan_runs(user_id,newsroom_id,execution_origin,started_at) values($1,$2,'manual',now() - interval '3 days')",
      [ownerOf(id), id],
    );

    const [job] = await sql.query<{ id: number }>(
      "insert into desk_jobs(newsroom_id,user_id,kind,subject_id,model_choice_source,lane,status) values($1,$2,'scan',0,'manual','default','queued') returning id",
      [id, ownerOf(id)],
    );
    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 0 });
    await sql.query("update desk_jobs set status='completed',finished_at=now() where id=$1", [job!.id]);

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 1 });
    assert.ok(mainId > 0);
    const [todayMidday] = await sql.query<{ n: number }>(
      "select count(*)::int n from daily_scan_midday_reservations where newsroom_id=$1 and local_day='2026-09-04'",
      [id],
    );
    assert.equal(Number(todayMidday!.n), 1);
  });

  it("reserves at most one midday scan per local day", async () => {
    const id = 995004;
    await room(id);
    await policy(id, { secondEnabled: true });
    await source(id, "https://news.example.test/");
    await mainReservation(id, "2026-09-04", "completed");

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 1 });
    assert.deepEqual(await tick("2026-09-04T12:06:00Z"), { reserved: 0 });
    assert.equal(await middayCount(id), 1);
    const sql = await getSql();
    const [counts] = await sql.query<{ runs: number; jobs: number }>(
      `select
         (select count(*)::int from scan_runs where newsroom_id=$1 and execution_origin='scheduled') runs,
         (select count(*)::int from desk_jobs where newsroom_id=$1 and kind='scan' and model_choice_source='scheduled') jobs`,
      [id],
    );
    assert.deepEqual(counts, { runs: 1, jobs: 1 });
  });

  it("caps the midday plan and prefers recently changed home, list and newsletter pages", async () => {
    const id = 995005;
    const sql = await room(id);
    await policy(id, { secondEnabled: true, secondCap: 4 });
    const home = await source(id, "https://home.example.test/");
    const feed = await source(id, "https://feed.example.test/feed/");
    const newsletterUrl = await source(id, "https://letter.example.test/archive", {
      newsletterUrl: "https://letter.example.test/subscribe",
    });
    const newsletterSender = await source(id, "https://sender.example.test/article/1", {
      newsletterSender: "news@sender.example.test",
    });
    const story = await source(id, "https://story.example.test/article/123");
    const oldHome = await source(id, "https://old.example.test/");
    const filler = await source(id, "https://filler.example.test/article/9");

    await observation(id, home, "changed", "2026-09-04T12:01:00Z");
    await observation(id, feed, "changed-content", "2026-09-04T12:00:00Z");
    await observation(id, newsletterUrl, "changed", "2026-09-04T11:59:00Z");
    await observation(id, newsletterSender, "changed-content", "2026-09-04T11:58:00Z");
    await observation(id, story, "changed", "2026-09-04T11:57:00Z");
    await observation(id, oldHome, "changed", "2026-09-02T10:00:00Z");
    assert.ok(filler > 0);
    await mainReservation(id, "2026-09-04", "completed");

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 1 });
    const [midday] = await sql.query<{
      source_snapshot: { id: number }[];
      policy_snapshot: Record<string, unknown>;
    }>(
      "select source_snapshot,policy_snapshot from daily_scan_midday_reservations where newsroom_id=$1",
      [id],
    );
    assert.deepEqual(
      midday!.source_snapshot.map((row) => row.id),
      [home, feed, newsletterUrl, newsletterSender],
    );
    assert.equal(midday!.source_snapshot.length, 4);
    assert.equal(midday!.policy_snapshot.slot, "midday");
    assert.equal(midday!.policy_snapshot.sourceCap, 4);
    assert.equal("acceptedSources" in midday!.policy_snapshot, false);

    const [run] = await sql.query<{ source_snapshot: { id: number }[]; daily_reservation_id: number | null }>(
      "select source_snapshot::jsonb as source_snapshot,daily_reservation_id from scan_runs where newsroom_id=$1",
      [id],
    );
    assert.deepEqual(run!.source_snapshot, midday!.source_snapshot);
    assert.equal(run!.daily_reservation_id, null);
    assert.equal(midday!.source_snapshot.length <= 4, true);
  });

  it("respects a second_source_cap smaller than the recent eligible set", async () => {
    const id = 995006;
    await room(id);
    await policy(id, { secondEnabled: true, secondCap: 2 });
    const first = await source(id, "https://one.example.test/");
    const second = await source(id, "https://two.example.test/");
    const third = await source(id, "https://three.example.test/");
    const fourth = await source(id, "https://four.example.test/");
    await observation(id, first, "changed", "2026-09-04T12:04:00Z");
    await observation(id, second, "changed", "2026-09-04T12:03:00Z");
    await observation(id, third, "changed", "2026-09-04T12:02:00Z");
    await observation(id, fourth, "changed", "2026-09-04T12:01:00Z");
    await mainReservation(id, "2026-09-04", "completed");

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 1 });
    const sql = await getSql();
    const [row] = await sql.query<{ source_snapshot: { id: number }[] }>(
      "select source_snapshot from daily_scan_midday_reservations where newsroom_id=$1",
      [id],
    );
    assert.deepEqual(row!.source_snapshot.map((item) => item.id), [first, second]);
  });

  it("keeps the main slot and its old reservation insert intact, then starts midday after it finishes", async () => {
    const id = 995007;
    const sql = await room(id);
    await policy(id, { secondEnabled: true });
    await source(id, "https://news.example.test/");

    assert.deepEqual(await tick("2026-09-04T12:05:00Z"), { reserved: 1 });
    assert.equal(await middayCount(id), 0);
    const [main] = await sql.query<{ local_day: string; status: string }>(
      "select local_day::text,status from daily_scan_reservations where newsroom_id=$1",
      [id],
    );
    assert.equal(main!.local_day, "2026-09-04");
    assert.equal(main!.status, "queued");

    await sql.query("update desk_jobs set status='completed',finished_at=now() where newsroom_id=$1", [id]);
    await sql.query("update scan_runs set finished_at=now() where newsroom_id=$1", [id]);
    assert.deepEqual(await tick("2026-09-04T12:06:00Z"), { reserved: 1 });
    assert.equal(await middayCount(id), 1);
    assert.equal((await sql.query("select 1 from daily_scan_reservations where newsroom_id=$1", [id])).length, 1);
  });

  it("fences, completes and fails midday worker jobs in the separate reservation table", async () => {
    const id = 995008;
    const sql = await room(id);
    await policy(id, { secondEnabled: true });
    await source(id, "https://news.example.test/");
    await mainReservation(id, "2026-09-04", "completed");

    const [run] = await sql.query<{ id: number }>(
      "insert into scan_runs(user_id,newsroom_id,source_snapshot,policy_snapshot,model_snapshot,execution_origin,daily_reservation_id) values($1,$2,'[]','{}','{}','scheduled',null) returning id",
      [ownerOf(id), id],
    );
    const [jobRow] = await sql.query<{ id: number }>(
      "insert into desk_jobs(newsroom_id,user_id,kind,subject_id,model_choice,model_choice_source,lane,status,claim_token) values($1,$2,'scan',$3,'codex-balanced','scheduled','default','running','midday-lease') returning id",
      [id, ownerOf(id), run!.id],
    );
    const [reservation] = await sql.query<{ id: number }>(
      `insert into daily_scan_midday_reservations(
         newsroom_id,local_day,scan_run_id,desk_job_id,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot
       ) values($1,'2026-09-04',$2,$3,'running',1,'{}','[]','{}') returning id`,
      [id, run!.id, jobRow!.id],
    );
    const job: DeskJob = {
      id: jobRow!.id,
      newsroom_id: id,
      user_id: ownerOf(id),
      kind: "scan",
      subject_id: run!.id,
      model_choice: "codex-balanced",
      model_choice_source: "scheduled",
      lane: "default",
      status: "running",
      stage: "Working",
      failover_note: "",
      error: null,
      created_at: "",
      updated_at: "",
      started_at: null,
      finished_at: null,
      claim_token: "midday-lease",
    };

    assert.equal(await isDailyScanJob(job), true);
    assert.ok(await assertDailyScanCanContinue(job));
    await commitDailyScanResults(job, async () => undefined);
    const [completed] = await sql.query<{ status: string }>(
      "select status from daily_scan_midday_reservations where id=$1",
      [reservation!.id],
    );
    assert.equal(completed!.status, "completed");

    await sql.query("update daily_scan_midday_reservations set status='running',finished_at=null where id=$1", [
      reservation!.id,
    ]);
    await finalizeDailyScanFailure(job, "midday failed");
    const [failed] = await sql.query<{ status: string; error: string }>(
      "select status,error from daily_scan_midday_reservations where id=$1",
      [reservation!.id],
    );
    assert.deepEqual(failed, { status: "failed", error: "midday failed" });
    const [failedRun] = await sql.query<{ finished: boolean; error: string }>(
      "select finished_at is not null finished,error from scan_runs where id=$1",
      [run!.id],
    );
    assert.deepEqual(failedRun, { finished: true, error: "midday failed" });
  });

  it("leaves main-slot last-run and last-scan readers on the original reservation", async () => {
    const id = 995009;
    const sql = await room(id);
    await policy(id, { secondEnabled: true });
    await source(id, "https://news.example.test/");
    const [mainRun] = await sql.query<{ id: number }>(
      "insert into scan_runs(user_id,newsroom_id,execution_origin,sources_fetched,leads_created,started_at,finished_at) values($1,$2,'scheduled',350,5,'2026-09-04T06:00:00Z','2026-09-04T07:30:00Z') returning id",
      [ownerOf(id), id],
    );
    const [middayRun] = await sql.query<{ id: number }>(
      "insert into scan_runs(user_id,newsroom_id,execution_origin,sources_fetched,leads_created,started_at,finished_at) values($1,$2,'scheduled',40,1,'2026-09-04T12:00:00Z','2026-09-04T12:20:00Z') returning id",
      [ownerOf(id), id],
    );
    const [mainRes] = await sql.query<{ id: number }>(
      `insert into daily_scan_reservations(
         newsroom_id,local_day,scan_run_id,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot,finished_at
       ) values($1,'2026-09-04',$2,'completed',1,'{}','[]','{}','2026-09-04T07:30:00Z') returning id`,
      [id, mainRun!.id],
    );
    await sql.query(
      `insert into daily_scan_midday_reservations(
         newsroom_id,local_day,scan_run_id,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot,finished_at
       ) values($1,'2026-09-04',$2,'completed',1,'{}','[]','{}','2026-09-04T12:20:00Z')`,
      [id, middayRun!.id],
    );

    const shown = await readDailyScanPolicy(id, new Date("2026-09-04T13:00:00Z"));
    assert.equal(shown.secondEnabled, true);
    assert.equal(shown.lastLocalDay, "2026-09-04");
    assert.equal(shown.lastScan?.sources_fetched, 350);
    assert.equal(shown.lastScan?.leads_created, 5);
    assert.equal(shown.lastRun?.runId, mainRun!.id);
    assert.ok(mainRes!.id > 0);
  });
});

describe("a scheduled scan that fails over on a machine without the Gemini program", () => {
  const names = ["GEMINI_CLI_PATH", "CLAUDE_CLI_PATH", "FAKE_CLAUDE_SIGNED_IN", "TOWNREPORTER_CLAUDE_CODE"];
  const withoutGemini = async (run: () => Promise<void>) => {
    const saved = names.map((name) => [name, process.env[name]] as const);
    process.env.GEMINI_CLI_PATH = "C:/missing-gemini-program.exe";
    process.env.CLAUDE_CLI_PATH = fileURLToPath(new URL("../../../scripts/fakes/fake-claude-cli.mjs", import.meta.url));
    process.env.FAKE_CLAUDE_SIGNED_IN = "1";
    delete process.env.TOWNREPORTER_CLAUDE_CODE;
    try {
      await run();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  };
  /* Codex hit its usage limit yesterday, so the scheduler must fail over. */
  const limitCodex = async (id: number) => {
    const sql = await getSql();
    await sql.query(
      `insert into daily_scan_reservations(newsroom_id,local_day,status,policy_revision,policy_snapshot,source_snapshot,model_snapshot,error,finished_at)
       values($1,'2026-09-03','failed',1,'{}','[]','{"resolvedRuntime":"codex-balanced"}','usage limit reached (429)','2026-09-03T06:05:00Z')`,
      [id],
    );
  };
  const resolved = async (table: string, id: number) => {
    const sql = await getSql();
    const [row] = await sql.query<{ runtime: string }>(
      `select model_snapshot->>'resolvedRuntime' as runtime from ${table} where newsroom_id=$1 and local_day='2026-09-04'`,
      [id],
    );
    return row?.runtime;
  };

  it("the morning scan passes Gemini by", async () => {
    await withoutGemini(async () => {
      const id = 995901;
      await room(id);
      await policy(id);
      await source(id, "https://news.example.test/");
      await limitCodex(id);
      await tickDailyScans(new Date("2026-09-04T07:00:00Z"), { kick: false });
      assert.equal(await resolved("daily_scan_reservations", id), "claude-sonnet");
    });
  });

  it("the midday scan passes Gemini by", async () => {
    await withoutGemini(async () => {
      const id = 995902;
      await room(id);
      await policy(id, { secondEnabled: true });
      await source(id, "https://news.example.test/");
      await limitCodex(id);
      await mainReservation(id, "2026-09-04", "completed");
      await tickDailyScans(new Date("2026-09-04T12:05:00Z"), { kick: false });
      assert.equal(await resolved("daily_scan_midday_reservations", id), "claude-sonnet");
    });
  });
});
