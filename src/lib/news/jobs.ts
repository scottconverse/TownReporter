import { runInJobScope, outsideJobScope } from "./job-abort.ts";
import { ensureSchemaOnce, getSql, withTransaction } from "../db.ts";
import type { Sql } from "../db.ts";
import { appendStoryFailoverNote } from "./automatic-failover.ts";
import { modelChoiceLabel } from "./model-choice.ts";
import { DEFAULT_NEWSROOM_ID } from "./membership.ts";

/**
 * "editorial" is the slow one. The voice fetches its own records before it
 * writes, so a piece takes ten to forty minutes — far longer than any other
 * job here. It survives that on the same heartbeat as the rest; nothing needed
 * to change except knowing it is normal.
 */
/**
 * `brief` joined the list in 0.6.2. Writing an investigation's read-me-first
 * block is a model call like any other, and it used to run inline inside the
 * `refreshBrief` request -- which meant it could not carry a model choice,
 * could not be watched, and held an HTTP request open for as long as the
 * provider took. It is a job now, on the default lane, for the same reasons
 * drafting is.
 */
/**
 * `audio-transcribe` joined the list in 0.6.63 (unit R). Transcribing a
 * meeting's retained audio with textflowkit is minutes of CPU, not seconds --
 * the same reason `editorial` and `artifact-ocr` are jobs rather than inline
 * work. It rides the `default` lane and serialises itself to one run at a time
 * (see textflowkit-transcribe.server.ts); the lane's concurrency of 2 is about
 * how many jobs may be *open*, not how many may burn CPU.
 */
export type JobKind = "scan" | "draft" | "reconcile" | "dark" | "editorial" | "brief" | "challenge" | "routine-notice" | "artifact-ocr" | "pull" | "audio-transcribe" | "follow-up" | "reporting";
export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/**
 * Every kind, as a runtime list. The type above is erased, so this is the only
 * thing a test can loop over. Every kind has a stage list presented by the
 * progress model, which is a claim about all thirteen, not about the three that
 * happened to have one.
 *
 * `kindCoverage` below is what keeps the two in step: it will not compile if
 * `JobKind` grows a member this list is missing, so the test that loops this
 * array cannot quietly stop covering a new kind.
 */
export const JOB_KINDS = [
  "scan",
  "draft",
  "reconcile",
  "dark",
  "editorial",
  "brief",
  "challenge",
  "routine-notice",
  "artifact-ocr",
  "pull",
  "audio-transcribe",
  "follow-up",
  "reporting",
] as const satisfies readonly JobKind[];

/**
 * A compile-time assertion, never called. Assigning a `JobKind` to the element
 * type of `JOB_KINDS` fails to typecheck the moment the union and the list
 * disagree -- which is the drift a runtime test over a hand-written list could
 * never catch.
 */
export function kindCoverage(kind: JobKind): (typeof JOB_KINDS)[number] {
  return kind;
}

/**
 * ENG-105 separated long Opinion work. FB16 reserves writing workers too:
 * scans and Dark Desk digs cannot consume the story draft lane's slots.
 * Local model admission remains separate from lane capacity.
 */
export type JobLane = "editorial" | "default" | "draft";

/** Every job kind maps to exactly one lane; this is the only place that decides. */
export function laneForKind(kind: JobKind): JobLane {
  return kind === "editorial" ? "editorial" : kind === "draft" ? "draft" : "default";
}

/**
 * THV-1 + THU-8: the other running job that holds THIS job's model, if any.
 *
 * The queue reason above answered "who is ahead of me in the lane", which on a
 * one-slot draft lane is usually right -- but when a second job is sitting on
 * the same model the wait is the model's, and an editor reading a bare "another
 * job is ahead" looks for the wrong cause. This names the row. `undefined`
 * means no other LIVE job is on the model, which is a real answer ("nothing
 * else is holding it") and not the same as "we did not look".
 *
 * Cancel-requested rows are excluded: a job the editor has already stopped is
 * not what their next draft is waiting for. Same freshness rule as the reason
 * above, so a dead process cannot hold a model hostage in the copy.
 */
export function sameModelRunner(job: DeskJob, running: DeskJob[], now = Date.now()): DeskJob | undefined {
  const choice = (job.model_choice ?? "").trim();
  if (!choice) return undefined;
  return running.find(row =>
    row.id !== job.id &&
    row.status === "running" &&
    !row.cancel_requested &&
    (row.model_choice ?? "").trim() === choice &&
    now - new Date(row.updated_at).getTime() < STALE_RUNNING_SECONDS * 1000);
}

/** Plain queue reason shared by the story card and Health. No invented ETA. */
export function queuedJobWaitReason(job: DeskJob, running: DeskJob[], now = Date.now()): string {
  const local = (choice: string) => choice === "local-model" || choice === "qwen-local";
  const fresh = running.filter(row => row.id !== job.id && row.status === "running" &&
    !row.cancel_requested && now - new Date(row.updated_at).getTime() < STALE_RUNNING_SECONDS * 1000);
  const modelBusy = local(job.model_choice) ? fresh.find(row => local(row.model_choice)) : undefined;
  const sameModel = sameModelRunner(job, running, now);
  const sameLane = fresh.filter(row => row.lane === job.lane);
  const blocker = modelBusy ?? sameModel ?? fresh.find(row =>
    job.kind === "draft" && row.kind === "follow-up" && row.newsroom_id === job.newsroom_id) ??
    (sameLane.length >= LANE_CONCURRENCY[job.lane] ? sameLane[0] : undefined);
  const names: Partial<Record<JobKind, string>> = { scan: "scan", dark: "Dark Desk dig", draft: "story draft", editorial: "editorial", "follow-up": "follow-up check" };
  const time = blocker ? new Date(blocker.started_at ?? blocker.created_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
  /*
    THU-8: the same-lane sentence named a "writing worker" busy with an
    "editorial" -- true, and useless to the editor whose draft is behind another
    draft on the same model. When the holder IS a same-model draft, say that
    instead; every other case keeps its words exactly.
  */
  const sameModelDraft = sameModel?.kind === "draft";
  const reason = blocker
    ? sameModelDraft
      ? `Another draft is using ${modelChoiceLabel(job.model_choice)}; this one waits its turn.`
      : `Waiting for ${modelBusy ? "the local model" : "a writing worker"}, which is busy with the ${time} ${names[blocker.kind] ?? "job"}.`
    : "Waiting for a writing worker to pick up this draft.";
  const seconds = Math.max(0, Math.floor((now - new Date(job.created_at).getTime()) / 1000));
  return `${reason} Waited ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}. The finish time is not known; you can run it on another model.`;
}

export type DeskJob = {
  id: number;
  newsroom_id: number;
  user_id: string;
  kind: JobKind;
  subject_id: number;
  model_choice: string;
  research_scope?: "public" | "supplied";
  draft_batch_id?: number | null;
  model_choice_source: "editor" | "auto" | "scheduled";
  lane: JobLane;
  status: JobStatus;
  stage: string;
  failover_note: string;
  error: string | null;
  result_json?: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
  claim_token?: string | null;
  /**
   * Structured progress (migration 0099). All optional because they are null
   * on every row written before that migration, and because a job that has
   * not reported progress yet is a real state the desk has to render.
   *
   * `stages_json` is the raw JSON text, as stored -- `jobStages()` parses it,
   * and no read path should hand a parsed array around, for the same reason
   * `result_json` stays text here.
   */
  stages_json?: string | null;
  stage_index?: number | null;
  pct?: number | null;
  step_text?: string | null;
  beat_at?: string | null;
  cancel_requested?: boolean | null;
  result_href?: string | null;
};

/**
 * The stall threshold: a running job with no word from its worker for this many
 * seconds is shown as stalled, not as working. Dark Desk rounds can spend
 * longer than a minute in local search/page work between provider calls, so the
 * editor-facing warning waits 150 seconds. `STALE_RUNNING_SECONDS` remains the
 * separate decision about when the SYSTEM may reclaim a dead worker.
 */
export const JOB_STALL_SECONDS = 150;

/** Five open jobs fit the default ten-connection pool. Local work has one admission slot across lanes. */
const LANE_CONCURRENCY: Record<JobLane, number> = { editorial: 1, default: 2, draft: 2 };

/**
 * Occupied worker slots per lane, shared by every bundled copy of this module in
 * the process. The background entry and SSR entry can each bundle jobs.ts;
 * Module-local counters would let both copies open a full lane and bypass its limit.
 * `Symbol.for` keeps the ownership record common without making a cross-process
 * scheduler claim -- separate server processes still coordinate only through
 * the existing database claim tokens and stale-run recovery.
 */
const JOB_DRAINING_KEY = Symbol.for("townreporter:job-lane-workers");
const jobGlobal = globalThis as typeof globalThis &
  Record<symbol, Record<JobLane, number> | undefined>;
const draining = (jobGlobal[JOB_DRAINING_KEY] ??= { editorial: 0, default: 0, draft: 0 });

export async function ensureJobsSchema(sql?: Sql) {
  const runner = sql ?? (await getSql());
  /*
    The statement list, not a sequence of awaits.

    Every writer below this line -- `reportProgress` on each stage boundary,
    `throwIfJobCancelled` between steps -- is called per document and per batch,
    not per job, and the old shape was twenty DDL round trips every time.
    `ensureSchemaOnce` (db.ts) is this repo's answer to exactly that: it records
    a fingerprint of this list IN the database, so a current schema costs two
    round trips, and a database that was dropped and rebuilt still reruns the
    batch because the marker table went with it. Nothing is cached in process
    memory, which is why a scratch PGLite database is safe here and a module
    boolean would not have been.

    The statements and their comments are unchanged; only how they are issued
    is. `jobs.test.ts`'s drift tests read this function's text, so each SQL
    statement stays whole in one string.
  */
  const statements = [
    `create table if not exists desk_jobs (
      id serial primary key,
      newsroom_id integer not null default 1,
      user_id text not null,
      kind text not null,
      subject_id integer not null default 0,
      model_choice text not null default 'auto',
      status text not null default 'queued',
      stage text not null default '',
      failover_note text not null default '',
      error text,
      result_json text not null default '{}',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      started_at timestamptz,
      finished_at timestamptz
    )`,
    `create index if not exists desk_jobs_open_idx
      on desk_jobs (newsroom_id, kind, subject_id, status, id desc)`,
    // The same column + backfill + index as migrations/0019_job_lanes.sql, for
    // the same reason the 0017 index is declared twice: this covers the
    // embedded PGLite path where migrations do not run.
    // Migration 0146 moves existing story jobs; this also covers embedded databases.
    `alter table desk_jobs add column if not exists lane text`,
    `update desk_jobs
    set lane = case when kind = 'editorial' then 'editorial' when kind = 'draft' then 'draft' else 'default' end
    where lane is null or (kind = 'draft' and lane = 'default')`,
    `create index if not exists desk_jobs_lane_idx
      on desk_jobs (lane, status, id asc)`,
    /*
      The same partial unique index as migrations/0017_one_open_job.sql.

      It has to be in both places: the migration covers a real Postgres, this
      covers the embedded PGLite path where migrations do not run. Declared
      twice is a drift risk, so `jobs.test.ts` asserts the two definitions match
      -- a duplicated invariant that nobody checks is how the last one failed.

      This is what makes enqueueJob race-safe; the findOpenJob check above is
      only an optimisation. Audit finding ENG-004.
    */
    `create unique index if not exists desk_jobs_one_open_per_subject
      on desk_jobs (newsroom_id, kind, subject_id)
      where status in ('queued', 'running')`,
    // Identifies WHICH execution owns a running row. Without it a stale-reclaim
    // and the original executor both write results for the same job.
    `alter table desk_jobs add column if not exists claim_token text`,
    `alter table desk_jobs add column if not exists research_scope text not null default 'public'`,
    `alter table desk_jobs add column if not exists draft_batch_id integer`,
    `alter table desk_jobs add column if not exists model_choice text not null default 'auto'`,
    // The same column as migrations/0026_model_choice_source.sql, for the same
    // reason model_choice itself is declared twice: this covers the embedded
    // PGLite path where migrations do not run.
    `alter table desk_jobs add column if not exists model_choice_source text not null default 'editor'`,
    // The same column as migrations/0032_job_failover_note.sql, for the same
    // reason model_choice_source itself is declared twice: this covers the
    // embedded PGLite path where migrations do not run.
    `alter table desk_jobs add column if not exists failover_note text not null default ''`,
    /*
      The same columns as migrations/0099_desk_job_progress.sql, for the same
      reason every column above is declared twice: this covers the embedded
      PGLite path where migrations do not run. Structured progress is what the
      JobCard renders, so a desk running on PGLite without these would show a
      card with no stages, no bar and no stall rule at all -- the drift would be
      visible on screen rather than only in a diff. `jobs.test.ts` asserts the
      two definitions agree.
    */
    `alter table desk_jobs add column if not exists stages_json text`,
    `alter table desk_jobs add column if not exists stage_index integer`,
    `alter table desk_jobs add column if not exists pct integer`,
    `alter table desk_jobs add column if not exists step_text text`,
    `alter table desk_jobs add column if not exists beat_at timestamptz`,
    `alter table desk_jobs add column if not exists cancel_requested boolean not null default false`,
    `alter table desk_jobs add column if not exists result_href text`,
    `create index if not exists desk_jobs_running_idx
      on desk_jobs (newsroom_id, id desc)
      where status in ('queued', 'running')`,
  ];
  await ensureSchemaOnce(runner, "desk-jobs", statements);
}

/**
 * How long a `running` row may go without a heartbeat before another drainer
 * treats it as abandoned. The heartbeat below fires far more often than this,
 * so only a genuinely dead process trips it.
 */
export const STALE_RUNNING_SECONDS = 120;
/** Reserved advisory-lock namespace for serializing one newsroom's draft/follow-up claims. */
const NEWSROOM_JOB_CLAIM_LOCK_NAMESPACE = 1_414_670_918;
/** Exported so a test can assert the timing invariant that makes the
 * heartbeat actually work: it must fire well inside the reclaim window, or a
 * slow-but-alive job would still get mistaken for a dead one. */
export const HEARTBEAT_MS = 30_000;

/** Unique per execution. `randomUUID` is available on every supported runtime. */
function mintClaimToken(): string {
  return globalThis.crypto.randomUUID();
}

export function scanDispatchMode(
  job: Pick<DeskJob, "model_choice_source">,
  hasDailyReservation: boolean,
): "scheduled" | "manual" {
  if (hasDailyReservation) return "scheduled";
  if (job.model_choice_source === "scheduled")
    throw new Error("Scheduled scan reservation is missing; refusing unguarded execution.");
  return "manual";
}

/**
 * The real work behind each job kind, dispatched by dynamic import exactly as
 * before lanes existed -- moved here, unchanged, so `executeJob` can go
 * through one seam instead of a hard-coded if/else chain.
 */
async function realWork(job: DeskJob): Promise<void> {
  if (job.kind === "draft") {
    const { performDraftWork } = await import("./desk.ts");
    await performDraftWork(job);
  } else if (job.kind === "reconcile") {
    const { performDraftReconcileWork } = await import("./draft-reconcile.server.ts");
    await performDraftReconcileWork(job);
  } else if (job.kind === "scan") {
    const daily = await import("./daily-scan.server.ts");
    const mode = scanDispatchMode(job, await daily.isDailyScanJob(job));
    if (mode === "scheduled") await daily.performDailyScanWork(job);
    else {
      const { performScanWork } = await import("./desk.ts");
      await performScanWork(job);
    }
  } else if (job.kind === "dark") {
    const { performDarkRound } = await import("./dark.ts");
    await performDarkRound(job);
  } else if (job.kind === "brief") {
    const { performBriefWork } = await import("./dark.ts");
    await performBriefWork(job);
  } else if (job.kind === "challenge") {
    const { performChallengeWork } = await import("./dark.ts");
    await performChallengeWork(job);
  } else if (job.kind === "editorial") {
    const { performEditorialWork } = await import("./editorial.server.ts");
    await performEditorialWork(job);
  } else if (job.kind === "routine-notice") {
    const { performRoutineNoticeWork } = await import("./routine-notice-worker.server.ts");
    await performRoutineNoticeWork(job);
  } else if (job.kind === "artifact-ocr") {
    const { performArtifactOcrWork } = await import("./dark.ts");
    await performArtifactOcrWork(job);
  } else if (job.kind === "pull") {
    const { performPullWork } = await import("./pull.server.ts");
    await performPullWork(job);
  } else if (job.kind === "audio-transcribe") {
    const { performAudioTranscribeWork } = await import("./textflowkit-transcribe.server.ts");
    await performAudioTranscribeWork(job);
  } else if (job.kind === "follow-up") {
    const { performFollowUpRun } = await import("./follow-up-run.server.ts");
    await performFollowUpRun(job);
  } else if (job.kind === "reporting") {
    const { performReportingWork } = await import("./civic-reporting-run.server.ts");
    await performReportingWork(job);
  }
}

let runWork: (job: DeskJob) => Promise<void> = realWork;

/** The open-call switch of each run in this process, by job id. */
const runningCalls = new Map<number, AbortController>();
/** How often a run looks for a Cancel pressed in another process. */
const CANCEL_WATCH_MS = 2_000;
const JOB_CLAIM_LOST_REASON = "Another run took over this job";
const JOB_ENDED_REASON = "The job has ended";

/**
 * Test-only seam: swap what `executeJob` does for its actual work, without
 * touching the claim/heartbeat/lane machinery around it.
 *
 * A real 40-minute editorial cannot run in a test -- no model provider is
 * configured, and it would cost money if one were. This is how
 * jobs.test.ts's lane-isolation test models "a long job occupies its lane"
 * honestly: a fast stand-in that hangs on a promise the test controls, so the
 * test can assert a `default`-lane job finishes while the stand-in is still
 * "running", then let the stand-in resolve and clean up. Call with no
 * argument to restore the real dispatch.
 */
export function __setJobWorkForTest(fn?: (job: DeskJob) => Promise<void>) {
  runWork = fn ?? realWork;
}

export async function latestJob(opts: {
  newsroomId: number;
  kind: JobKind;
  subjectId: number;
}): Promise<DeskJob | null> {
  await ensureJobsSchema();
  const sql = await getSql();
  const rows = await sql<DeskJob>`
    select id, newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, draft_batch_id, lane, status, stage, failover_note, error, result_json,
           stages_json, stage_index, pct, step_text, beat_at, cancel_requested, result_href,
           created_at, updated_at, started_at, finished_at
    from desk_jobs
    where newsroom_id = ${opts.newsroomId} and kind = ${opts.kind} and subject_id = ${opts.subjectId}
    order by id desc
    limit 1
  `;
  return rows[0] ?? null;
}

/**
 * The still-open job for a subject, or null.
 *
 * `sql` is optional and exists for one caller only:
 * `startReportingForAuthenticatedEditor` must look for the open reporting job
 * on the SAME transaction that inserted (or found) the request, so the request
 * row and its job commit together. Every other caller leaves it out and gets
 * the pooled connection this always used.
 */
export async function findOpenJob(opts: {
  newsroomId: number;
  kind: JobKind;
  subjectId?: number;
}, sql?: Sql): Promise<DeskJob | null> {
  await ensureJobsSchema(sql);
  const runner = sql ?? (await getSql());
  const rows =
    opts.subjectId != null
      ? await runner<DeskJob>`
          select id, newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, draft_batch_id, lane, status, stage, failover_note, error, result_json,
                 stages_json, stage_index, pct, step_text, beat_at, cancel_requested, result_href,
                 created_at, updated_at, started_at, finished_at
          from desk_jobs
          where newsroom_id = ${opts.newsroomId}
            and kind = ${opts.kind}
            and subject_id = ${opts.subjectId}
            and status in ('queued', 'running')
          order by id desc
          limit 1
        `
      : await runner<DeskJob>`
          select id, newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, draft_batch_id, lane, status, stage, failover_note, error, result_json,
                 stages_json, stage_index, pct, step_text, beat_at, cancel_requested, result_href,
                 created_at, updated_at, started_at, finished_at
          from desk_jobs
          where newsroom_id = ${opts.newsroomId}
            and kind = ${opts.kind}
            and status in ('queued', 'running')
          order by id desc
          limit 1
        `;
  return rows[0] ?? null;
}

export async function enqueueJob(opts: {
  userId: string;
  newsroomId?: number;
  kind: JobKind;
  subjectId: number;
  modelChoice?: string;
  modelChoiceSource?: "editor" | "auto";
  researchScope?: "public" | "supplied";
  /** Narrow job-specific input/result receipt for a queued artifact OCR read. */
  resultJson?: string;
  kick?: boolean;
  /**
   * Run the whole enqueue on THIS transaction instead of the process's own
   * connection. Optional, and unused by every existing caller, so the default
   * path is unchanged.
   *
   * It exists for one ordering guarantee. `startReportingForAuthenticatedEditor`
   * must commit the `reporting_requests` row and the `desk_jobs` row that points
   * at it as ONE unit: a worker draining between the two commits would otherwise
   * read a request with no job (or a job with no request). Passing the
   * transaction in lets both inserts share one commit while the caller's
   * serialization lock (the newsroom's `paper_settings` row) is held across
   * both -- so a second identical press waits, then sees the first press's job,
   * and `findOpenMatchingReportingRequest` reuses the request instead of
   * opening a second run.
   *
   * On the default path none of this changes: `sql` becomes the pooled client
   * and the `on conflict do nothing` partial unique index still coalesces
   * concurrent callers exactly as before.
   */
  sql?: Sql;
}): Promise<DeskJob> {
  const sql = opts.sql ?? (await getSql());
  await ensureJobsSchema(sql);
  const newsroomId = opts.newsroomId ?? DEFAULT_NEWSROOM_ID;
  /*
    A kick inside the caller's transaction is a lie: the job row is not
    committed yet, so a drain started now sees nothing, and the wake-up is
    spent before the insert lands. When `sql` is a transaction the CALLER owns
    the post-commit kick (`startReportingForAuthenticatedEditor` does it once,
    after `withTransaction` resolves). This also keeps a fixture proof from
    draining a real model mid-transaction.
  */
  const kickNow = opts.kick !== false && !opts.sql;
  const open = await findOpenJob({
    newsroomId,
    kind: opts.kind,
    subjectId: opts.subjectId,
  }, sql);
  if (open) {
    if (kickNow) kickJobs();
    return open;
  }
  /*
    The check above is an optimisation, not the guarantee.

    findOpenJob-then-insert is a check-then-act: under concurrency every caller
    can look, see nothing, and insert. Twenty simultaneous enqueues for one
    subject produced twenty jobs, each paying full model price. The claim token
    stops two workers running the same ROW; nothing coalesced duplicate rows.

    The partial unique index in 0017 is what actually holds. ON CONFLICT DO
    NOTHING makes the loser silent, and the select that follows hands it the
    row the winner created — so every caller gets the same job, which is what
    they all wanted. Audit finding ENG-004.
  */
  let resultJson = opts.resultJson ?? "{}";
  if (opts.modelChoice?.startsWith("custom:")) {
    const { ensureCustomAiConnectionsSchema, currentProviderModelId } = await import("./custom-ai-connections.server.ts");
    await ensureCustomAiConnectionsSchema();
    const connection = (await sql<{name:string;base_url:string;model_id:string | null}>`select name,base_url,model_id from custom_ai_connections where id=${opts.modelChoice.slice(7)} and newsroom_id=${newsroomId}`)[0];
    if (connection) resultJson = JSON.stringify({...JSON.parse(resultJson),customModelLabel:modelChoiceLabel(opts.modelChoice,"story",{name:connection.name,modelId:connection.model_id && currentProviderModelId(connection.base_url, connection.model_id)})});
  }
  const lane = laneForKind(opts.kind);
  const created = await sql<DeskJob>`
    insert into desk_jobs (newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, lane, status, stage, result_json)
    values (${newsroomId}, ${opts.userId}, ${opts.kind}, ${opts.subjectId}, ${opts.modelChoice ?? "auto"}, ${opts.modelChoiceSource ?? "editor"}, ${opts.researchScope ?? "public"}, ${lane}, ${"queued"}, ${"Queued"}, ${resultJson})
    on conflict do nothing
    returning id, newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, draft_batch_id, lane, status, stage, failover_note, error, result_json,
              stages_json, stage_index, pct, step_text, beat_at, cancel_requested, result_href,
              created_at, updated_at, started_at, finished_at
  `;
  const job =
    created[0] ??
    (await findOpenJob({ newsroomId, kind: opts.kind, subjectId: opts.subjectId }, sql));
  if (!job) {
    // Lost the race and the winner finished before we looked. Rare, and the
    // honest answer is to try once more rather than invent a job row.
    //
    // A narrow double-race can occur between the first findOpenJob miss (above)
    // and this retry insert: the original winner's job finishes, then a third
    // caller creates a new open row for the same (newsroom_id, kind, subject_id)
    // before this retry insert runs. The partial unique index would reject the
    // insert with a constraint violation, surfacing a 500 error. ON CONFLICT DO
    // NOTHING makes this insert silent instead; if it lost that race too, the
    // findOpenJob below finds the third caller's row and returns it. The design
    // intent is that concurrent enqueues always coalesce, never error.
    const retry = await sql<DeskJob>`
      insert into desk_jobs (newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, lane, status, stage, result_json)
      values (${newsroomId}, ${opts.userId}, ${opts.kind}, ${opts.subjectId}, ${opts.modelChoice ?? "auto"}, ${opts.modelChoiceSource ?? "editor"}, ${opts.researchScope ?? "public"}, ${lane}, ${"queued"}, ${"Queued"}, ${resultJson})
      on conflict do nothing
      returning id, newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, draft_batch_id, lane, status, stage, failover_note, error, result_json,
              stages_json, stage_index, pct, step_text, beat_at, cancel_requested, result_href,
              created_at, updated_at, started_at, finished_at
    `;
    if (retry[0]) {
      if (kickNow) kickJobs();
      return retry[0];
    }
    // Lost the race a second time: another caller inserted an open row while
    // we were retrying. Find and return it.
    const coalescedJob = await findOpenJob({
      newsroomId,
      kind: opts.kind,
      subjectId: opts.subjectId,
    }, sql);
    if (coalescedJob) {
      if (kickNow) kickJobs();
      return coalescedJob;
    }
    // If we still have nothing, that is a real error — something went wrong
    // and we have exhausted our retry logic.
    throw new Error(
      `Failed to enqueue job after double-race: no open job for newsroom=${newsroomId}, kind=${opts.kind}, subject=${opts.subjectId}`,
    );
  }
  if (kickNow) kickJobs();
  return job;
}

export function kickJobs() {
  // The next drain belongs to no job, even when a job asked for it.
  outsideJobScope(() =>
    setTimeout(() => {
      void drainQueuedJobs();
    }, 0),
  );
}

export async function setJobStage(id: number, stage: string) {
  const sql = await getSql();
  /*
    THE CHIP ROW MOVES FROM HERE TOO (FB1, unit 2).

    This used to write `stage` and nothing else, so a worker that called it --
    dark, editorial, pull, artifact-ocr, brief, and every failover note in the
    app -- could never move `stage_index` even once the kind had a stage list.
    The alternative was editing sixty call sites to hand each one a row it does
    not always hold; this resolves the index where the list already is, in the
    same statement, so no boundary can forget.

    It is the SAME rule `stageIndexFor` applies in JS -- exact match on the
    phrase, no match means "leave the chip where it was" -- expressed in SQL
    because this function was handed an id and not a row. Exact match is what
    keeps a failover sentence ("Switched to Codex Sol: …") from landing on a
    chip, and what keeps a counted step ("Reading batch 2 of 7") from moving the
    bar backwards.

    The guard is because `stages_json` is text: casting a non-array to jsonb
    raises, and while this app is the only writer, a malformed value must cost a
    chip row rather than fail the stage boundary that was trying to report.

    It is written as `left(ltrim(stages_json), 1) = '['` and NOT as a regular
    expression, which is a correctness requirement rather than a style choice.
    This argument is a JS tagged template: the tag in `src/lib/db.ts` rebuilds
    the statement from the COOKED strings, and in a template literal `\s` cooks
    to `s` while `\[` cooks to `[`. The previous guard, `stages_json ~ '^\s*\['`,
    therefore reached Postgres as `'^s*['` -- an invalid regular expression --
    and every call on a row with a stage list threw 2201B instead of reporting.
    `executeJob` seeds a list at claim, so that was every claimed job. A
    backslash anywhere in a tagged template here is the same trap; see the
    audit note in `src/lib/news/job-stage-write.test.ts`.

    A worker that holds its own row should still use `progressReporterFor(job)`:
    it resolves the index without a subquery and carries `pct` with it.
  */
  await sql`
    update desk_jobs
    set stage = ${stage},
        updated_at = now(),
        stage_index = case
          when stages_json is not null and left(ltrim(stages_json), 1) = '['
            then coalesce((
              select t.ordinality - 1
              from jsonb_array_elements_text(stages_json::jsonb) with ordinality as t(label, ordinality)
              where t.label = ${stage}
              limit 1
            ), stage_index)
          else stage_index
        end
    where id = ${id}
  `;
  /*
    Every stage boundary in the app already funnels through this function --
    story-documents, report.ts, investigate, dark-verify, scan-model-run, the
    editorial and reconcile workers and all the rest call `setStage`, which is
    this. So this is where structured progress starts for all of them: one
    delegation here is what makes "called at every existing stage boundary" true
    of the whole job surface at once, instead of sixty edits that the next new
    worker would forget to copy.
  */
  await reportProgress(id, { step: stage });
}

/**
 * The durable twin of `setJobStage`. `stage` is transient -- "Done"
 * overwrites it once the job finishes, so by the time an editor looks at a
 * completed draft the reason it switched providers is already gone. This
 * writes the same sentence into a column nothing else overwrites, so it is
 * still there after the job is Done and the story view can show it.
 */
export async function setJobFailoverNote(id: number, note: string) {
  await withTransaction(async (sql) => {
    const [job] = await sql<{ kind: string; failover_note: string; model_choice: string; step_text: string | null }>`
      select kind,failover_note,model_choice,step_text from desk_jobs where id=${id} for update
    `;
    if (!job) return;
    const history = job.kind === "draft" ? appendStoryFailoverNote(job.failover_note, note) : note;
    const waitsOnModel = ["draft", "dark", "challenge", "brief"].includes(job.kind);
    const step = waitsOnModel && job.step_text?.startsWith("Waiting on ")
      ? `Waiting on ${modelChoiceLabel(job.model_choice)}${job.step_text.match(/ · \d+s$/)?.[0] ?? ""}`
      : job.step_text;
    await sql`update desk_jobs set failover_note=${history}, step_text=${step}, updated_at=now() where id=${id}`;
  });
}

/**
 * FC26 (Oct 11 walk): a dig whose case-file write-up failed still finishes as
 * "completed", so its card said "Case file ready". The round records how it
 * stopped in the job's receipt, and the card reads it (job-progress.ts).
 */
export async function setJobDarkStop(id: number, stopReason: string) {
  const sql = await getSql();
  await sql.query(
    `update desk_jobs
       set result_json = (coalesce(nullif(result_json, '')::jsonb, '{}'::jsonb)
         || jsonb_build_object('darkStop', $2::text))::text,
           updated_at = now()
     where id = $1`,
    [id, stopReason],
  );
}

/**
 * Automatic failover (src/lib/news/automatic-failover.ts) rewrites the
 * concrete choice ON the running job when the first provider's login has
 * lapsed mid-run, so a heartbeat, a reclaim, or the editor's own screen all
 * see the rung the retry is actually using rather than the one that just
 * failed.
 */
export async function setJobModelChoice(id: number, modelChoice: string) {
  const sql = await getSql();
  await sql`
    update desk_jobs set model_choice = ${modelChoice}, updated_at = now() where id = ${id}
  `;
}

/** Persist a technical provider switch together with the effort that is valid
 * for the destination model. Keeping both in one write prevents a reclaimed
 * job from pairing the new provider with the old provider's unsupported level. */
export async function setJobModelRuntime(
  id: number,
  modelChoice: string,
  modelEffort: string | null,
  requestedRuntime?: string,
  requestedEffort?: string | null,
  phase?: "documents" | "writer" | "checker",
) {
  const sql = await getSql();
  await sql.query(
    `with current as (
       select id, model_choice as previous_choice,
              coalesce(nullif(result_json,'')::jsonb,'{}'::jsonb) as payload
       from desk_jobs where id=$1
     ), receipt as (
       select id,
         jsonb_set(
           jsonb_set(
             jsonb_set(
               jsonb_set(
                 payload,
                 '{requestedRuntime}',
                 case when payload ? 'requestedRuntime' then payload->'requestedRuntime'
                      else to_jsonb(coalesce($4::text, previous_choice)) end,
                 true
               ),
               '{requestedEffort}',
               case when payload ? 'requestedEffort' then payload->'requestedEffort'
                    when $4::text is not null then coalesce(to_jsonb($5::text),'null'::jsonb)
                    else coalesce(payload->'modelEffort','null'::jsonb) end,
               true
             ),
               '{actualRuntime}',
               case when $6::text = 'checker' and payload ? 'actualRuntime'
                    then payload->'actualRuntime'
                    else to_jsonb($2::text) end,
               true
           ),
           '{modelEffort}',
           case when $6::text = 'checker' and payload ? 'modelEffort'
                then payload->'modelEffort'
                else coalesce(to_jsonb($3::text),'null'::jsonb) end,
           true
         ) as payload
       from current
     )
     update desk_jobs j
       set model_choice=case when $6::text = 'checker' then j.model_choice else $2 end,
           result_json=(case when $6::text is null then receipt.payload else
             jsonb_set(
               receipt.payload,
               '{runtimeByStage}',
               coalesce(receipt.payload->'runtimeByStage','{}'::jsonb) ||
                 jsonb_build_object($6::text, jsonb_build_object(
                   'modelChoice', $2::text,
                   'modelEffort', coalesce(to_jsonb($3::text),'null'::jsonb)
                 )),
               true
             )
           end)::text,
           updated_at=now()
     from receipt where j.id=receipt.id`,
    [id, modelChoice, modelEffort, requestedRuntime ?? null, requestedEffort ?? null, phase ?? null],
  );
}

/**
 * Drain the free slots in one lane. Later presses can use an idle slot even
 * while a sibling worker is still inside a long job. Within a lane,
 * `LANE_CONCURRENCY[lane]` workers run in parallel, each looping the same
 * "claim one, run it, look for the next" shape the original single-lane
 * drainer used.
 *
 * Two workers can race for the same row: both `select`s can return it before
 * either has claimed it. That is safe, not just tolerated -- `executeJob`'s
 * claim is a conditional `update ... where status = 'queued' or (stale)`, so
 * only one of them actually flips the row to `running`; the loser's `took`
 * comes back `false` and it just loops around to look again. Nothing here
 * needs `for update skip locked` because the correctness already lives in
 * that one update, exactly as it did before lanes existed.
 */
async function drainLane(lane: JobLane): Promise<{ ran: number }> {
  const concurrency = LANE_CONCURRENCY[lane] - draining[lane];
  if (concurrency <= 0) return { ran: 0 };
  // Reserve synchronously before the first await, including across bundles.
  draining[lane] += concurrency;
  let workersStarted = false;
  let ran = 0;
  try {
    await ensureJobsSchema();
    const sql = await getSql();
    workersStarted = true;
    const workers = Array.from({ length: concurrency }, () =>
      (async () => {
        try {
          for (let n = 0; n < 8; n++) {
            const next = await sql<DeskJob>`
              select id, newsroom_id, user_id, kind, subject_id, model_choice, model_choice_source, research_scope, draft_batch_id, lane, status, stage, failover_note, error, result_json,
                     stages_json, stage_index, pct, step_text, beat_at, cancel_requested, result_href,
                     created_at, updated_at, started_at, finished_at
              from desk_jobs candidate
              where lane = ${lane}
                and not coalesce(candidate.cancel_requested, false)
          and not (
            candidate.model_choice in ('local-model', 'qwen-local')
            and exists (
              select 1 from desk_jobs local_work
              where local_work.id <> candidate.id
                and local_work.model_choice in ('local-model', 'qwen-local')
                and local_work.status = 'running'
                and not coalesce(local_work.cancel_requested, false)
                and local_work.updated_at >= now() - make_interval(secs => ${STALE_RUNNING_SECONDS})
            )
          )
                and (
                  status = 'queued'
                  or (status = 'running' and updated_at < now() - make_interval(secs => ${STALE_RUNNING_SECONDS}))
                )
                and not (
                  candidate.kind = 'follow-up'
                  and exists (
                    select 1 from desk_jobs draft
                    where draft.newsroom_id = candidate.newsroom_id
                      and draft.kind = 'draft' and draft.status in ('queued', 'running')
                  )
                )
                and not (
                  candidate.kind = 'follow-up'
                  and exists (
                    select 1 from desk_jobs active_follow_up
                    where active_follow_up.newsroom_id = candidate.newsroom_id
                      and active_follow_up.kind = 'follow-up'
                      and active_follow_up.id <> candidate.id
                      and active_follow_up.status = 'running'
                  )
                )
                and not (
                  candidate.kind = 'draft'
                  and exists (
                    select 1 from desk_jobs active_follow_up
                    where active_follow_up.newsroom_id = candidate.newsroom_id
                      and active_follow_up.kind = 'follow-up'
                      and active_follow_up.status = 'running'
                      and active_follow_up.updated_at >= now() - make_interval(secs => ${STALE_RUNNING_SECONDS})
                  )
                )
              order by id asc
              limit 1
            `;
            if (!next[0]) break;
            const took = await executeJob(next[0]);
            if (took) ran += 1;
            // A lost claim race is not "nothing left" -- loop again rather than
            // stopping this worker while a sibling worker (or another job
            // entirely) may still be waiting in this same lane.
          }
        } finally {
          draining[lane] -= 1;
        }
      })(),
    );
    await Promise.all(workers);
  } catch (err) {
    console.error(`[jobs] drain failed (lane=${lane})`, err);
  } finally {
    if (!workersStarted) draining[lane] -= concurrency;
  }
  return { ran };
}

/**
 * Finish queued (or stale running) jobs across all lanes. Draft workers are
 * reserved for editor writing even while both background workers are busy.
 */
export async function drainQueuedJobs(): Promise<{ ran: number }> {
  let ran = 0;
  // A lane may yield while another owns the local device or newsroom fence.
  // Revisit it after that work settles, instead of waiting for the next cron.
  for (let pass = 0; pass < 8; pass++) {
    const results = await Promise.all([drainLane("draft"), drainLane("editorial"), drainLane("default")]);
    const count = results.reduce((sum, result) => sum + result.ran, 0);
    ran += count;
    if (!count) break;
  }
  return { ran };
}

/**
 * Startup reattachment for durable jobs.
 *
 * The normal drainer is intentionally invoked by enqueue kicks and the
 * unattended clock, but a restarted process must not wait for the next clock
 * tick before reclaiming work that was already durable. This sweep does not
 * invent a new state: it calls the same drainer, whose conditional claim on
 * queued rows or stale running rows is the existing idempotency guard. Two
 * concurrent starts therefore race through the same claim-token update; only
 * one can take a row. A fresh running row owned by another live process is
 * left alone because its heartbeat keeps updated_at inside the stale window.
 *
 * No PID is read or signalled here. ENG-06's ownership rule applies: a pid
 * persisted on a running row is not proof this process owns the child, so the
 * sweep adopts work only through the database claim, never through taskkill.
 */
export async function reattachDurableJobsOnStartup(): Promise<{ ran: number }> {
  return drainQueuedJobs();
}

export async function executeJob(job: DeskJob): Promise<boolean> {
  if (await jobCancelRequested(job.id)) {
    const sql = await getSql();
    const [cancelled] = await sql<{ status: string; stage: string }>`select status,stage from desk_jobs where id = ${job.id}`;
    // An explicit Cancel has already settled; a previously stopped run was never claimable.
    return (cancelled?.status === "cancelled" || cancelled?.status === "failed") && cancelled.stage === "Cancelled";
  }
  const token = mintClaimToken();
  /*
    The stage list is part of the claim, and the row handed to the worker below
    carries it. Both halves matter: written any later, the first boundaries of a
    fast job would report an index into a list nobody had stored yet; handed to
    the worker from the stale `job` argument instead, `stageIndexFor` would be
    reading the null it arrived with and every chip after the first would be
    missing.
  */
  const stages = JOB_STAGE_LISTS[job.kind] ?? null;
  const claimed = await withTransaction(async (tx) => {
    // Admission is atomic across lanes and server entry points. Local servers
    // share one device; never admit a second local job while it is in use.
    if (job.model_choice === "local-model" || job.model_choice === "qwen-local") {
      await tx.query("select pg_advisory_xact_lock($1, $2)", [74162, 1]);
    }
    if (job.kind === "draft" || job.kind === "follow-up") {
      // The transaction lock makes the conflict read and this row transition
      // one atomic newsroom admission decision across every server process.
      await tx.query("select pg_advisory_xact_lock($1, $2)", [
        NEWSROOM_JOB_CLAIM_LOCK_NAMESPACE,
        job.newsroom_id,
      ]);
    }
    return tx<{ id: number }>`
      update desk_jobs candidate
      set status = ${"running"}, stage = ${"Working…"}, claim_token = ${token},
          started_at = coalesce(started_at, now()), updated_at = now(),
          beat_at = now(),
          stages_json = ${stages && stages.length ? JSON.stringify(stages) : null},
          stage_index = 0
      where candidate.id = ${job.id}
        and not coalesce(candidate.cancel_requested, false)
        and not (
          candidate.model_choice in ('local-model', 'qwen-local')
          and exists (
            select 1 from desk_jobs local_work
            where local_work.id <> candidate.id
              and local_work.model_choice in ('local-model', 'qwen-local')
              and local_work.status = 'running'
              and not coalesce(local_work.cancel_requested, false)
              and local_work.updated_at >= now() - make_interval(secs => ${STALE_RUNNING_SECONDS})
          )
        )
        and (
          candidate.status = ${"queued"}
          or (candidate.status = ${"running"} and candidate.updated_at < now() - make_interval(secs => ${STALE_RUNNING_SECONDS}))
        )
        and not (
          candidate.kind = 'follow-up'
          and exists (
            select 1 from desk_jobs draft
            where draft.newsroom_id = candidate.newsroom_id
              and draft.kind = 'draft' and draft.status in ('queued', 'running')
          )
        )
        and not (
          candidate.kind = 'follow-up'
          and exists (
            select 1 from desk_jobs active_follow_up
            where active_follow_up.newsroom_id = candidate.newsroom_id
              and active_follow_up.kind = 'follow-up'
              and active_follow_up.id <> candidate.id
              and active_follow_up.status = 'running'
          )
        )
        and not (
          candidate.kind = 'draft'
          and exists (
            select 1 from desk_jobs active_follow_up
            where active_follow_up.newsroom_id = candidate.newsroom_id
              and active_follow_up.kind = 'follow-up'
              and active_follow_up.status = 'running'
              and active_follow_up.updated_at >= now() - make_interval(secs => ${STALE_RUNNING_SECONDS})
          )
        )
      returning candidate.id
    `;
  });
  if (!claimed[0]) return false;
  const sql = await getSql();
  const seeded: DeskJob = {
    ...job,
    stages_json: stages && stages.length ? JSON.stringify(stages) : null,
    stage_index: 0,
  };

  /*
    Claiming IS the worker's first sign of life, so `beat_at` starts here
    rather than at the first stage boundary: a job whose lead-in work (loading
    the packet, reading the memory, fetching the meeting material) takes a
    minute should not look quiet merely because it has not reached a stage yet.

    `stage_index` is seeded to 0 only for a kind that HAS a list, and the list
    is cleared for one that does not -- a reclaimed row from an older build
    must not keep chips for a vocabulary this build no longer reports. Null
    means "no stage list", which is what the card renders as no chip row.
  */

  /**
   * Keep `updated_at` fresh for as long as this execution is alive.
   *
   * Nothing else moved it during a run — `setJobStage` had no callers — so any
   * job slower than the stale window (an LLM draft routinely is) was re-claimed
   * by the next drainer and run a SECOND time while the first was still going,
   * producing duplicate drafts and doubled model spend. The `claim_token` guard
   * below is the backstop for the case where this process really did stall.
   */
  const beat = setInterval(() => {
    void sql`
      update desk_jobs set updated_at = now()
      where id = ${job.id} and claim_token = ${token}
    `.catch(() => undefined);
  }, HEARTBEAT_MS);
  // Never hold the process open on this timer alone.
  (beat as unknown as { unref?: () => void }).unref?.();

  /*
    This run's open model calls. Aborted by Cancel (at once in this process,
    within CANCEL_WATCH_MS from another), by a lost claim, and when the run ends.
  */
  const calls = new AbortController();
  runningCalls.set(job.id, calls);
  const watch = setInterval(() => {
    void sql<{ cancel_requested: boolean | null; claim_token: string | null }>`
      select cancel_requested, claim_token from desk_jobs where id = ${job.id}
    `
      .then(([row]) => {
        if (!row || row.cancel_requested === true) calls.abort(new JobCancelledError());
        else if (row.claim_token !== token) calls.abort(new JobCancelledError(JOB_CLAIM_LOST_REASON));
      })
      .catch(() => undefined);
  }, CANCEL_WATCH_MS);
  (watch as unknown as { unref?: () => void }).unref?.();

  try {
    /*
      Cancelled before we even started. The editor can press Cancel on a queued
      row, and nothing else would ever notice -- the row would sit queued until
      the drainer claimed it, run to completion, and produce a draft nobody
      asked for. Checked fresh rather than from `job`, whose copy was read
      before the claim.
    */
    await throwIfJobCancelled(job.id);
    /*
      DEF-2: look after Ollama before the worker asks any model for anything.

      One call, cached for 30 seconds, and one shared helper (see
      ollama-supervision.server.ts). It never throws and never blocks past 60
      seconds, so a missing or broken Ollama can only ever mean "the ladder
      moves on", never "the job failed". A job that is not asking a model for
      anything (a source pull) is left alone.
    */
    if (job.kind !== "pull") {
      try {
        const { ensureOllama } = await import("./ollama-supervision.server.ts");
        const ollama = await ensureOllama();
        if (ollama.note) await setJobFailoverNote(job.id, ollama.note);
      } catch (err) {
        console.error(`[ollama] check before job ${job.id} failed: ${String(err)}`);
      }
    }
    await runInJobScope(calls.signal, () => runWork({ ...seeded, claim_token: token }));
    // `claim_token` guard: if we were declared stale and someone else took the
    // job, this write must not clobber their result.
    // Derive the editor-facing terminal stage from the receipt in the same
    // database write that completes the job. The final draft and receipt are
    // committed by performDraftWork immediately before this; a separate read
    // can race connection visibility and briefly turn a review-required draft
    // into a misleading "Done". The persisted receipt is the authority.
    await sql`
      update desk_jobs
      set status = ${"completed"},
          stage = case
            when coalesce((result_json::jsonb -> 'quality' ->> 'reviewRequired')::boolean, false)
              or coalesce((result_json::jsonb ->> 'evidenceCheckIncomplete')::boolean, false)
              or result_json::jsonb -> 'quality' ->> 'citationStatus' = 'review-required'
            then ${"Draft saved — review required"}
            else ${"Done"}
          end,
          error = null, finished_at = now(), updated_at = now()
      where id = ${job.id} and status = ${"running"} and claim_token = ${token}
    `;
  } catch (err) {
    /*
      A cancel is not a crash. It is recorded as a failure because the card has
      no other terminal state for "this stopped without a result", but the
      reason written is the honest one, so the editor sees the sentence that
      ended the run -- "Cancelled by the editor", "Paused by the editor", or the
      worker's own account of a superseded run -- with Retry beside it instead
      of a stack trace. `JobCancelledError`'s message IS that sentence, which is
      why it is read rather than replaced with the constant.
    */
    const raw = err instanceof Error ? err.message : "Job failed";
    await sql`
      update desk_jobs
      set status = ${"failed"}, error = ${raw.slice(0, 800)}, finished_at = now(), updated_at = now()
      where id = ${job.id} and status = ${"running"} and claim_token = ${token}
    `;
  } finally {
    clearInterval(beat);
    clearInterval(watch);
    // Nothing this run started may keep a model busy after it.
    calls.abort(new JobCancelledError(JOB_ENDED_REASON));
    if (runningCalls.get(job.id) === calls) runningCalls.delete(job.id);
  }
  return true;
}

export function jobIsOpen(job: DeskJob | null | undefined) {
  return job?.status === "queued" || job?.status === "running";
}

/**
 * A running job's heartbeat distinguishes "still working" from "the process
 * that owned this is gone": `executeJob` touches `updated_at` every 30s for
 * as long as it is alive, on every job kind, including the 10-40 minute
 * editorial pieces. A running job older than the reclaim window
 * (`STALE_RUNNING_SECONDS`) can be reclaimed by `drainQueuedJobs`. Queued
 * jobs are different: they remain eligible for a lane worker regardless of
 * age, so a quiet queue is not evidence that the job is dead.
 */
export function jobHeartbeatStale(
  job: Pick<DeskJob, "status" | "updated_at"> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!job) return false;
  if (job.status !== "running") return false;
  const updated = Date.parse(job.updated_at);
  if (Number.isNaN(updated)) return false;
  return nowMs - updated > STALE_RUNNING_SECONDS * 1000;
}

/**
 * Scan, Dark Desk and Opinion each keep their own "run" record (scan_runs,
 * dark_runs, editorial_requests) alongside the generic desk_jobs row that
 * actually does the work. The run record only learns it is done when the
 * job's own code writes `finished_at` -- and a process killed mid-run (the
 * machine rebooting, the app being restarted, an OOM kill) can die between
 * those writes, leaving `finished_at` and `error` both null forever. That
 * looked, from the run record alone, indistinguishable from real progress:
 * Scan's `desk.scan.tsx` computed `scanning` from exactly that shape before
 * this fix, so a dead run left the page spinning with the Run button
 * disabled and no way out.
 *
 * A run "looks stalled" when it claims to be open but nothing is actually
 * going to finish it on its own within a useful time:
 *  - no desk_jobs row exists for it at all (orphaned -- nothing will ever
 *    reclaim a job that was never enqueued, e.g. a crash between inserting
 *    the run row and enqueuing the job), or
 *  - the job already settled (completed/failed) without the run record ever
 *    being told, or
 *  - the job's heartbeat has gone cold (`jobHeartbeatStale`).
 *
 * Deliberately NOT "has this been open a long time": that would misjudge a
 * legitimately slow run (Scan fetching many sources, a 40-minute editorial)
 * as dead. The heartbeat is what the system itself already uses to decide
 * whether a job is safe to reclaim, so this reuses that judgment instead of
 * inventing a second, less-informed one.
 */
export function runLooksStalled(opts: {
  runOpen: boolean;
  job: Pick<DeskJob, "status" | "updated_at"> | null | undefined;
  now?: number;
}): boolean {
  if (!opts.runOpen) return false;
  if (!opts.job) return true;
  if (opts.job.status === "completed" || opts.job.status === "failed" || opts.job.status === "cancelled") return true;
  return jobHeartbeatStale(opts.job, opts.now);
}

/**
 * Annotate every open Scan run in one newsroom-scoped latest-job query. The
 * history can contain several interrupted runs; checking only the newest row
 * leaves older orphaned or settled rows looking active forever. Finished rows
 * are left untouched, and an old run with a fresh queued/running job remains
 * active because `runLooksStalled` uses the job heartbeat, not run age.
 */
export async function annotateScanRowsWithStallStatus<
  T extends { id: number; finished_at: string | null; error: string | null; stalled?: boolean },
>(rows: T[], newsroomId: number, now = Date.now()): Promise<T[]> {
  const openRows = rows.filter((row) => !row.finished_at && !row.error);
  if (!openRows.length) return rows;

  await ensureJobsSchema();
  const sql = await getSql();
  const latestJobs = await sql<{ subject_id: number; status: JobStatus; updated_at: string }>`
    select distinct on (subject_id) subject_id, status, updated_at
    from desk_jobs
    where newsroom_id = ${newsroomId}
      and kind = 'scan'
      and subject_id = any(${openRows.map((row) => row.id)}::int[])
    order by subject_id, id desc
  `;
  const jobsByRunId = new Map(latestJobs.map((job) => [job.subject_id, job]));
  for (const row of openRows) {
    row.stalled = runLooksStalled({
      runOpen: true,
      job: jobsByRunId.get(row.id),
      now,
    });
  }
  return rows;
}

/* ---------------------------------------------------------------------------
   Structured progress (migration 0099, redesign phase 3)

   The design asks every job for seven things it could not answer from `stage`
   alone: an ordered stage list, the position in it, an optional percent, a
   one-line "now" step, the last time the worker actually said something, a way
   for the editor to ask it to stop, and where the result landed. The columns
   are in 0099; everything that reads or writes them lives below, so there is
   exactly one place to look when a card shows something odd.

   THE ONE INVARIANT THAT MATTERS: `beat_at` must move while a worker is
   genuinely alive and must NOT move when it is not. `executeJob` seeds it at
   claim time and nothing else writes it except `reportProgress` and the
   waiting ticker. In particular the 30s `updated_at` heartbeat deliberately
   does NOT touch it -- if it did, the quiet time could never reach 60s and the
   stall state the design asks for would be unreachable. See the note on
   `waitForModel` for the other half of that contract.
--------------------------------------------------------------------------- */

/**
 * What the editor asked a job to stop, and what a stopped worker records as
 * the reason. Spelled once for the Cancel press: `desk_jobs.error` and the
 * JobCard's failed state both read it, and a test asserts the exact string.
 *
 * IT IS WRITTEN AND RENDERED, NEVER COMPARED. Nothing branches on this string
 * (checked: `executeJob` writes it, the JobCard prints `job.error`, and only
 * tests compare it), which is what makes the pause variant below safe to add:
 * a reader that keyed on the literal would have to learn the new one too.
 */
export const JOB_CANCELLED_REASON = "Cancelled by the editor";

/**
 * The same terminal state, for the other way an editor ends a run without
 * cancelling it: pausing the agent (or a queued run arriving for an agent that
 * has been paused). The job still ends `failed` -- the card has no fourth
 * state -- but the sentence says which press did it, because "Cancelled by the
 * editor" on a paused agent reads as a bug report about a button nobody
 * pressed. See `performFollowUpRun`'s not-active guard.
 */
export const JOB_PAUSED_REASON = "Paused by the editor";

/**
 * How often a worker speaks up while it waits on a model. The design says
 * 10-15s; 12 sits in the middle and is comfortably under `JOB_STALL_SECONDS`,
 * so a live worker can miss three ticks in a row before anything calls it
 * quiet.
 */
export const JOB_TICK_MS = 12_000;

/**
 * Raised by `throwIfJobCancelled` at a step boundary. `executeJob` catches it
 * and records its message as the job's failure reason: the design's card has
 * three states (running, done, failed) and no cancelled one, so a job the
 * editor stopped is a failed job whose real reason is that the editor stopped
 * it -- which is exactly what the card renders, Retry buttons and all.
 *
 * The reason defaults to `JOB_CANCELLED_REASON`, so every existing `throw new
 * JobCancelledError()` still means exactly what it meant. A caller that
 * deliberately ended a run without a Cancel press passes its own sentence
 * (`JOB_PAUSED_REASON`, the superseded-run case in `performFollowUpRun`), and
 * `executeJob` records it unchanged.
 */
export class JobCancelledError extends Error {
  constructor(reason: string = JOB_CANCELLED_REASON) {
    super(reason);
    this.name = "JobCancelledError";
  }
}

/**
 * Parse `stages_json`. Null (never reported) and malformed both answer null --
 * a card with no stage list renders its single `stage` sentence, which is what
 * every row written before 0099 does, so neither case is special-cased
 * anywhere downstream.
 */
export function jobStages(
  job: Pick<DeskJob, "stages_json"> | null | undefined,
): string[] | null {
  const raw = job?.stages_json;
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const labels = parsed.filter((s): s is string => typeof s === "string");
    return labels.length ? labels : null;
  } catch {
    return null;
  }
}

/**
 * Each kind's stage list, in the order the worker walks it.
 *
 * THE RULE, and it is the whole reason this table can be trusted: every phrase
 * here must be a string the worker actually writes through the reporter -- see
 * `progressReporterFor`. The card cannot then show a chip that contradicts the
 * "Now:" line beside it, because the chip IS that line, remembered. A phrase
 * nothing ever writes is a chip that never lights up: a stage the editor waits
 * for and never sees finish.
 *
 * That is also why the lists are shorter than the workers' vocabulary: these
 * are the arrivals, and the sentences in between ("Interpreting packet.pdf:
 * part 2 of 7") move the step line without moving the chip.
 *
 * A kind with no entry reports its step and heartbeats exactly like the others;
 * it simply has no chip row, which is what `stages_json` null means everywhere.
 *
 * THE TABLE IS NOW TOTAL (FB1, unit 2). Every kind the desk can run has a list,
 * because before this eight of the eleven had none and `executeJob` seeded
 * `stages_json` from here at claim -- so a Scan, a Dark Desk round, a brief, a
 * PDF read, a Pull, a transcription and a routine edition could never light a
 * chip no matter how much they reported. The type is `Record<JobKind, ...>` and
 * not `Partial<...>` for the same reason: a new kind must decide its stages, and
 * `tsc` is what asks.
 *
 * A PHRASE THAT IS ONLY EVER SKIPPED IS STILL A PHRASE THE WORKER WRITES. Some
 * arrivals are conditional -- "Looking for primary sources" is not reported when
 * the editor supplied the material, "Checking for meeting material" is a scan on
 * a paper with no channels configured. That is fine and deliberate: the card
 * treats every chip before the current index as done, so a skipped arrival costs
 * a chip that lights a moment early, never a chip that never lights at all. What
 * is NOT fine is a phrase nothing writes, which is what
 * `job-stage-lists.test.ts` is the evidence against.
 */
export const JOB_STAGE_LISTS: Record<JobKind, readonly string[]> = {
  /*
    The follow-up list is deliberately two arrivals long and method-agnostic:
    the three agents under this one kind (re-check, search, agenda) share the
    sentences "Running the check" and "Recording the result" -- see
    FOLLOW_UP_STAGES in ./follow-up-agents.ts -- and nothing else. A per-method
    list is not expressible here, because this table is keyed by job KIND, and
    a six-phrase list for three methods would be four chips that never light up
    on any given run. The per-page, per-portal sentences in between move the
    "Now:" line without moving the chip, exactly as the draft's do.
  */
  "follow-up": ["Running the check", "Recording the result"],
  /*
    The Opinion job's four arrivals, in the order `performEditorialWork` walks
    them: it hands the queued request to the writer ("Researching the
    editorial"), the writer's desk pass announces itself ("Researching with the
    desk", unit U30), the writing call follows ("Writing the editorial"), and
    filing ends at the name check ("Checking names and spellings").

    The second phrase is only written by a writer whose provider has NO web
    tools -- the subscription writers run their own gathering pass inside the
    "Researching" stage instead, so their chip row goes 1 -> 3. That is a
    skipped chip and not a contradiction: each phrase here is a sentence the
    worker really writes, so the "Now:" line never disagrees with the chip row,
    which is the property this table exists to keep.
  */
  editorial: [
    "Researching the editorial",
    "Researching with the desk",
    "Writing the editorial",
    "Checking names and spellings",
  ],
  draft: [
    "Opening source material",
    "Looking for primary sources",
    "Planning the reporting",
    "Writing the draft",
    "Checking the draft against the evidence",
    "Connecting the story to saved sources",
  ],
  reconcile: [
    "Checking the saved draft against the evidence",
    "Reconciling the draft with the saved evidence",
  ],
  /*
    The scan's four arrivals. The two long passes under them are the ones the
    owner could never see: the source fetch (up to 200 pages) and the model
    batches. Both now report a counted step -- `Reading sources — 83 of 201`,
    `Reading the sources with a model — batch 2 of 5` -- so the chip row moves
    at the arrivals and the "Now:" line moves inside them, which is the same
    division of labour the draft's list uses.
  */
  scan: [
    "Checking for meeting material",
    "Reading the sources",
    "Reading the sources with a model",
    "Filing the leads",
  ],
  /*
    The round's four arrivals, in the order `performDarkRound` walks them:
    research (the hop loop), synthesis, the four-question review, then the
    brief. The hop and search sentences inside research -- `Researching hop 2/5`,
    `Searching 3/3 on hop 2` -- move the step line without moving the chip.
  */
  dark: [
    "Researching the file",
    "Synthesizing signals",
    "Testing explanations",
    "Writing editor brief",
  ],
  /*
    A brief reads the file it was opened for and then makes one model call. Two
    chips, both arrivals, both written by `performBriefWork`.
  */
  brief: ["Reading the file", "Writing editor brief"],
  challenge: ["Challenging the case"],
  /*
    The retained-PDF read: open it and count the pages, read them a batch at a
    time, save. `Reading batch 1 of 8 · PDF pages 1-6 · 0 of 47 already saved…`
    stays the step line inside the second chip.
  */
  "artifact-ocr": [
    "Opening the retained PDF",
    "Reading the pages with a model",
    "Saving the pages",
  ],
  /*
    Pull's six arrivals, in pipeline order. Its per-phase counted sentences
    (`Searching 2 of 6`, `Checking official document pages · 3 of 12`) are the
    step line inside the matching chip.
  */
  pull: [
    "Opening the source page",
    "Preparing the searches",
    "Searching the public record",
    "Checking official document pages",
    "Opening candidate documents",
    "Saving the documents",
  ],
  /*
    The one kind whose work is a single external command with nothing countable
    inside it, which is why its middle chip says what is actually happening
    rather than inventing a batch number. See the note in
    `textflowkit-transcribe.server.ts` for why `pct` stays null here.
  */
  "audio-transcribe": [
    "Checking the retained audio",
    "Transcribing the audio with textflowkit",
    "Saving the transcript",
  ],
  /*
    The routine edition: read the twelve-or-fewer sources, decide what today's
    issue is, file the notices. Before FB1 this kind reported NOTHING -- no
    stage, no step, and no heartbeat at all -- so its card would have read
    "stalled" at 60s on a job that was working perfectly.
  */
  "routine-notice": [
    "Reading the routine sources",
    "Planning the edition",
    "Filing the notices",
  ],
  /*
    The editor's civic-reporting run (see civic-reporting.ts). Its eight arrivals
    are the method's own reporting stages, in the order performReportingWork walks
    them. These are REPORTING sentences, not job-log lines -- the editor is
    watching a reporter work, not a process run.
  */
  reporting: [
    "Reading the assignment",
    "Finding the reporting",
    "Reading the meeting record",
    "Checking the votes and actions",
    "Looking for contrary evidence",
    "Scoring the lead",
    "Writing the story",
    "Filing the package",
  ],
};

/**
 * Where `step` sits in this job's stage list, or undefined.
 *
 * Read off the row the worker was already handed, not out of the database: the
 * list is written once when the job is claimed and never changes during the
 * run, so the copy the worker holds is the copy the card is reading. Undefined
 * means "this sentence is not an arrival at a stage" -- a failover note, a
 * per-document message -- and `reportProgress` leaves `stage_index` alone for
 * it, which keeps the chip row on the last stage the job actually reached.
 */
export function stageIndexFor(
  job: Pick<DeskJob, "stages_json"> | null | undefined,
  step: string,
): number | undefined {
  const stages = jobStages(job);
  if (!stages) return undefined;
  const at = stages.indexOf(step);
  return at < 0 ? undefined : at;
}

/**
 * `setJobStage` for a worker that is holding its own job row. Every worker has
 * one of these in scope, so this is the one line that gives the whole job
 * surface a stage index as well as a sentence, without any of the sixty
 * boundaries having to know its own position in a list.
 */
export function progressReporterFor(
  job: Pick<DeskJob, "id" | "stages_json">,
  opts: {
    /**
     * How often a COUNTED tick may be written. Stage arrivals and ordinary
     * sentences are never throttled -- see the body.
     */
    minWriteMs?: number;
    /** Injection seam for the throttle's clock, so a test need not wait a second. */
    now?: () => number;
    /**
     * Give every arrival a percentage of its own, from its position in the
     * stage list: "Writing the draft" is the fourth of six, so 50%.
     *
     * OFF BY DEFAULT, and deliberately not on for every kind. A kind that has a
     * real count -- a scan reading 201 sources, a PDF reading 47 pages -- passes
     * that count instead, and a bar that took the larger of "1 of 4 stages" and
     * "12 of 201 sources" would sit still through the whole first quarter of the
     * work. For a kind with NO countable work inside it (a draft's six
     * arrivals, an editorial's three) the stage position is the only honest
     * number there is, and something determinate beats the sliding segment the
     * owner called lazy.
     */
    stagePct?: boolean;
  } = {},
): JobStepReporter {
  const minWriteMs = opts.minWriteMs ?? PROGRESS_WRITE_MIN_MS;
  const now = opts.now ?? (() => Date.now());
  const stages = jobStages(job);
  let lastWriteAt = Number.NEGATIVE_INFINITY;
  return async (step, pct) => {
    const stageIndex = stageIndexFor(job, step);
    if (pct === undefined && opts.stagePct && stageIndex !== undefined && stages) {
      pct = pctFor(stageIndex, stages.length);
    }
    /*
      WHAT IS THROTTLED, AND WHAT IS NOT.

      The counted tick is the one that fires per source, per page, per chunk --
      up to two hundred times in a scan -- and it is the one that must not
      become two hundred UPDATEs a second. So a call that carries a `pct` and is
      NOT a stage arrival waits for the window.

      An arrival is never dropped: `stageIndexFor` found it in the list, which
      means it moves the chip row, and a chip that skips under load is a lie
      about where the job is. An un-counted sentence (a failover note, a
      "Switched to …") is never dropped either: those are rare and each one is
      the only account the editor gets of something that already happened.
    */
    const counted = pct !== undefined && pct !== null;
    if (counted && stageIndex === undefined && now() - lastWriteAt < minWriteMs) return;
    lastWriteAt = now();
    await reportProgress(job.id, { step, stageIndex, pct });
  };
}

/**
 * A worker's own reporter: a sentence, and optionally how far along it is.
 *
 * The second argument is optional on purpose. A worker that cannot count (`the
 * brief`, a model call with no denominator) keeps writing
 * `report("Writing editor brief")` exactly as it did, and the card draws the
 * indeterminate bar for it; a worker that can count passes `pctFor(done,
 * total)` and the bar becomes real. Nothing has to be threaded through the
 * existing call sites to make the first case keep working.
 */
export type JobStepReporter = (step: string, pct?: number | null) => Promise<void>;

/**
 * How long a counted tick must wait before the next one. One second is the
 * design's own figure, and it is chosen against the card rather than against
 * the database: the card polls at 2s while anything is open, so a rate faster
 * than one per second buys the editor nothing they can see.
 */
export const PROGRESS_WRITE_MIN_MS = 1000;

/**
 * Percent from a count, clamped, or null when there is nothing to divide by.
 *
 * `total <= 0` is null and NOT 100: a worker that has not yet learned how many
 * pages a PDF has is not "finished", it is a worker with no denominator, and
 * the card's honest answer for that is the indeterminate bar. Zero as a
 * denominator would otherwise be Infinity and paint a full bar over a job that
 * has not started.
 */
export function pctFor(done: number, total: number): number | null {
  return spanPct(done, total, 0, 100);
}

/**
 * Percent for ONE PHASE of a longer job: `done / total` mapped into the slice
 * of the bar that phase owns.
 *
 * A scan has four phases and only the middle two can count, so `3 of 201
 * sources` is not 1% of the scan -- it is a fraction of the fetch's own slice.
 * Without this the bar would read 100% at the end of the fetch and then sit
 * there through the model batches and the filing, which is exactly the kind of
 * confident wrong number the indeterminate bar exists to avoid.
 *
 * The slice bounds are the worker's own judgement about how long each phase
 * takes, and they are deliberately round numbers rather than measurements
 * dressed up as facts. What they buy is a bar that only ever moves forwards.
 */
export function spanPct(
  done: number,
  total: number,
  from: number,
  to: number,
): number | null {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;
  const within = Math.max(0, Math.min(1, done / total));
  return clampPct(from + (to - from) * within);
}

/**
 * The counted step, in plain words: "Reading sources — 83 of 201".
 *
 * One helper rather than a template literal at each of the forty call sites, so
 * every counted line on the desk reads the same way -- including the em dash,
 * which the design's own copy uses and which is easy to get wrong one site at a
 * time.
 */
export function countedStep(label: string, done: number, total: number): string {
  return `${label} — ${done} of ${total}`;
}

/**
 * Percent, clamped. A worker that computes 103% of a batch, or -1 from an
 * off-by-one, must not paint a bar outside its track or print "Now: -1%"; the
 * clamp is here rather than at each call site so no future call site can
 * forget it. Null and undefined both mean "no percentage" (indeterminate bar).
 */
export function clampPct(pct: number | null | undefined): number | null {
  if (pct == null || !Number.isFinite(pct)) return null;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/**
 * The one helper the kickoff names. Every argument is optional and the
 * distinction between "absent" and "null" is load-bearing:
 *
 *   absent (undefined) -- leave that column exactly as it is
 *   null               -- clear it (`pct` null is the indeterminate bar)
 *
 * It always bumps `beat_at`, which is the whole point: a worker calling this is
 * a worker that is alive.
 *
 * "Absent" means `undefined` and NOT merely "the key is missing from the
 * object literal". `progressReporterFor` builds its argument as
 * `{ step, stageIndex: stageIndexFor(...) }`, and that expression produces the
 * key with an `undefined` VALUE for every sentence that is not a stage arrival
 * -- a failover note, a per-packet line. An `in` test would call that "present"
 * and clear the chip row on every such sentence, so a job that had reached
 * stage 3 would flash back to "no stage list" twice a minute. The three
 * `!== undefined` tests below are what make the documented contract true for
 * that caller, which cannot avoid naming the key.
 */
export async function reportProgress(
  jobId: number,
  progress: {
    stageIndex?: number | null;
    pct?: number | null;
    step?: string | null;
  },
): Promise<void> {
  await writeProgress(jobId, progress, true);
}

/*
  D268: the time each job's step was last written by the WORKER itself (its
  agent's own words, a stage arrival, a failover note) -- never by the
  `waitForModel` ticker. The ticker reads it so a model call cannot bury the
  agent's own line under "Waiting on ..." every twelve seconds; see `say()`
  below. Module-level because a job lives in one process for its run.
*/
const lastOwnStepAt = new Map<number, number>();

/**
 * How long the worker's own step is left on the card before the ticker may
 * replace it. One number, exported so the test names the rule instead of
 * copying 30_000.
 */
export const WAIT_STEP_HOLD_MS = 30_000;

/**
 * The write both `reportProgress` and the ticker use. `ownStep` is true only for
 * a caller that is the worker itself, so the ticker's "Waiting on ..." sentence
 * never makes its own step look fresh.
 */
async function writeProgress(
  jobId: number,
  progress: {
    stageIndex?: number | null;
    pct?: number | null;
    step?: string | null;
  },
  ownStep: boolean,
): Promise<void> {
  await ensureJobsSchema();
  const sql = await getSql();
  const hasIndex = progress.stageIndex !== undefined;
  const hasPct = progress.pct !== undefined;
  const hasStep = progress.step !== undefined;
  await sql`
    update desk_jobs
    set stage_index = case when ${hasIndex} then ${progress.stageIndex ?? null}::integer else stage_index end,
        pct = case when ${hasPct} then ${clampPct(progress.pct)}::integer else pct end,
        step_text = case when ${hasStep} then ${progress.step ?? null}::text else step_text end,
        -- The older stage column still carries the step: the story page's
        -- running banner, the job API and redraft-scan-e2e read it, and before
        -- phase 3 every stage boundary wrote it (with updated_at) via setStage.
        stage = case when ${hasStep && progress.step != null} then ${progress.step ?? null}::text else stage end,
        updated_at = case when ${hasStep && progress.step != null} then now() else updated_at end,
        beat_at = now()
    where id = ${jobId}
  `;
  /*
    A step with words in it is the worker saying what it is doing; `{}` (the
    ticker's beat-only write) is not a step at all. Both the map's readers and
    its writer live in this file.
  */
  if (ownStep && progress.step !== undefined && progress.step !== null) {
    lastOwnStepAt.set(jobId, Date.now());
  }
}

/**
 * The stage list, written once when a job kind starts. Kept separate from
 * `reportProgress` so the boundary calls stay the three-argument shape the
 * kickoff specifies and a worker cannot accidentally rewrite the list on every
 * tick.
 */
export async function setJobStages(id: number, stages: string[] | null) {
  await ensureJobsSchema();
  const sql = await getSql();
  await sql`
    update desk_jobs
    set stages_json = ${stages && stages.length ? JSON.stringify(stages) : null},
        stage_index = 0,
        beat_at = now()
    where id = ${id}
  `;
}

/**
 * Cancel is terminal immediately: open-job readers release the draft and the
 * cleared claim fences any old worker from saving. In-flight work still hears
 * the cancellation flag at its next boundary.
 */
export async function requestJobCancel(id: number) {
  await ensureJobsSchema();
  const sql = await getSql();
  /* A stopped story draft ends 'cancelled'. Other kinds keep 'failed': their Retry gates read that word. */
  await sql`
    update desk_jobs
    set cancel_requested = true,
        status = case when kind = 'draft' then 'cancelled' else 'failed' end,
        stage = 'Cancelled',
        error = ${JOB_CANCELLED_REASON}, finished_at = now(), updated_at = now(), claim_token = null
    where id = ${id} and status in ('queued', 'running')
  `;
  runningCalls.get(id)?.abort(new JobCancelledError());
}

/** Read the flag fresh. A worker's own copy of the row is from claim time. */
export async function jobCancelRequested(id: number): Promise<boolean> {
  await ensureJobsSchema();
  const sql = await getSql();
  const rows = await sql<{ cancel_requested: boolean | null }>`
    select cancel_requested from desk_jobs where id = ${id}
  `;
  return rows[0]?.cancel_requested === true;
}

/**
 * Between steps: stop if the editor asked us to. Call this before starting
 * each step, never in the middle of one -- the design's rule is that a
 * cancelled job stops at a boundary, so it never leaves a half-written batch
 * or a half-saved document behind.
 */
export async function throwIfJobCancelled(jobId: number): Promise<void> {
  if (await jobCancelRequested(jobId)) throw new JobCancelledError();
}

/**
 * The stall rule, as one pure function so both the card and the server-side
 * tests can use the same clock. `running` only: a queued job has not started
 * and a finished job is not stalled, it is finished. A job that never reported
 * (`beat_at` null) is never called stalled -- there is no evidence either way,
 * and the reclaim window is still the thing that will deal with it.
 */
export function jobProgressStalled(
  job: Pick<DeskJob, "status" | "beat_at"> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!job) return false;
  if (job.status !== "running") return false;
  if (!job.beat_at) return false;
  const beat = Date.parse(job.beat_at);
  if (Number.isNaN(beat)) return false;
  return nowMs - beat >= JOB_STALL_SECONDS * 1000;
}

/**
 * Run one model call that may outlast the stall window, while telling the desk
 * it is still going, once a tick. What it says depends on who spoke last
 * (D268): when the worker wrote a step of its own less than
 * `WAIT_STEP_HOLD_MS` ago, the tick is a beat only (`{}`) and that step stays
 * on the card -- an agent that is reading a source must not be buried under
 * "Waiting on ...". Otherwise it says "Waiting on Codex Sol", with no elapsed
 * seconds, because the count kept overwriting the agent's own line and the
 * card's clock already shows the wait.
 *
 * THIS IS THE OTHER HALF OF THE `beat_at` CONTRACT. A call that is not wrapped
 * here is a call during which the worker says nothing, so a slow model and a
 * dead process look identical from outside and the card will offer the editor
 * "Retry on next model" for a job that is working perfectly. Every await on a
 * model, an OCR pass or a transcription that can run past 60s goes through
 * this. The ticker is `unref`ed so it never holds the process open by itself,
 * and it stops before the caller's own terminal writes (see `executeJob`).
 *
 * THIS IS ALSO WHERE CANCEL REACHES A CALL IN FLIGHT. A twenty-minute model
 * call has no stage boundary in it, so before this the editor's Cancel did
 * nothing at all until the model answered -- the button was honest and useless.
 * The same tick that reports progress asks whether the editor has asked to
 * stop, and if so abandons the wait with `JobCancelledError`. The underlying
 * call is not killed (nothing here can kill a provider's socket); it is left to
 * finish and its result discarded, which is what "stop cleanly at the next
 * boundary" means for a boundary that is inside an await.
 *
 * `now`, `report`, `cancelPoll` and `lastStepAt` are injection seams: the tests
 * drive a fake clock instead of waiting 12 real seconds, and assert on the
 * reported steps.
 */
export async function waitForModel<T>(opts: {
  jobId: number;
  /**
   * Editor-facing label, already resolved ("Codex Sol", "textflowkit"). A
   * function is accepted for the callers whose model can change while the call
   * is in flight -- the scan and OCR paths hand the work to the failover helper
   * inside `run`, and a ticker still naming the rung that already failed would
   * be telling the editor something untrue about the call they are waiting on.
   */
  label: string | (() => string);
  /** The await itself. Any model, OCR or transcription call is a candidate. */
  run: () => Promise<T>;
  tickMs?: number;
  now?: () => number;
  report?: typeof reportProgress;
  cancelPoll?: (jobId: number) => Promise<boolean>;
  /**
   * When this job's step was last written by the worker itself. Defaults to the
   * module's own record; only the tests pass it.
   */
  lastStepAt?: (jobId: number) => number | undefined;
}): Promise<T> {
  const tick = opts.tickMs ?? JOB_TICK_MS;
  const now = opts.now ?? (() => Date.now());
  // The ticker's own writes go through the non-owning writer, so its "Waiting
  // on ..." sentence never counts as a step the worker wrote.
  const report: typeof reportProgress = opts.report ??
    ((jobId, progress) => writeProgress(jobId, progress, false));
  const lastStepAt = opts.lastStepAt ?? ((jobId: number) => lastOwnStepAt.get(jobId));
  const cancelPoll = opts.cancelPoll ?? jobCancelRequested;
  const labelNow = () => (typeof opts.label === "function" ? opts.label() : opts.label);
  let cancelled = false;
  let rejectCancel: (err: JobCancelledError) => void = () => undefined;
  const cancelSignal = new Promise<never>((_, reject) => {
    rejectCancel = reject;
  });
  // Handled up front so that a run which finishes first does not leave this
  // rejection loose once the ticker stops.
  void cancelSignal.catch(() => undefined);
  const say = () => {
    const at = lastStepAt(opts.jobId);
    const fresh = at !== undefined && now() - at < WAIT_STEP_HOLD_MS;
    // A fresh step of the worker's own gets a beat and nothing else: `{}` still
    // bumps `beat_at` (so the card is never called stalled) and leaves
    // `step_text` alone.
    void report(opts.jobId, fresh ? {} : { step: `Waiting on ${labelNow()}` }).catch(
      () => undefined,
    );
  };
  // Speak once immediately: a worker entering a model call right after a long
  // stretch of local work is alive now, and the card should show that at once
  // rather than 12 seconds later.
  say();
  const timer = setInterval(() => {
    say();
    void cancelPoll(opts.jobId)
      .then((yes) => {
        // Once only: the ticker keeps firing until `finally`, and the second
        // rejection would be a loose one.
        if (yes && !cancelled) {
          cancelled = true;
          rejectCancel(new JobCancelledError());
        }
      })
      .catch(() => undefined);
  }, tick);
  (timer as unknown as { unref?: () => void }).unref?.();
  const run = opts.run();
  try {
    return await Promise.race([run, cancelSignal]);
  } finally {
    clearInterval(timer);
    // The run is over, so the wait is over too; nothing should read this job's
    // stale step time into the next call it makes.
    lastOwnStepAt.delete(opts.jobId);
    if (cancelled) {
      /*
        The abandoned call will still settle, usually by rejecting -- a provider
        socket closing, a timeout firing. Nobody is left to hear it, and an
        unhandled rejection here would take the process down over a job the
        editor already stopped on purpose.
      */
      void run.catch(() => undefined);
    }
  }
}
