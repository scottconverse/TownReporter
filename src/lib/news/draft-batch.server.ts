import { resolveRequestedJobModel } from "./job-model-runtime.server.ts";
import { editorWarning } from "./editor-override.ts";
import { ensureSchemaOnce, getSql, withTransaction, type Sql } from "../db.ts";
import { assertRate, checkRate, ensureDeskRateSchema, ensureAuditEventsSchema } from "./ops.ts";
import { parseNotes } from "./notes.ts";
import { kickJobs } from "./jobs.ts";
import {
  forcedRuntimeLabel,
  parseForcedRuntimeSnapshot,
  resolveAutomaticForcedRuntime,
  validateForcedRuntime,
  type ForcedRuntimeSnapshot,
} from "./forced-runtime.server.ts";
import type {
  DraftBatchFailure,
  DraftBatchResult,
  DraftBatchStartItem,
  DraftBatchView,
} from "./draft-batch.ts";
import type { AuthenticatedEditorContext } from "./model-request-commit.server.ts";
import { parseDraftCompletionReceipt } from "./draft-completion.ts";
import {
  automaticFailoverReason,
  failoverNoteSentence,
  failoverReasonPhrase,
  planAutomaticFailover,
} from "./automatic-failover.ts";
import { automaticLadder, FORCED_FAILOVER_LADDER, modelEffort, storyLadder, type ModelEffort } from "./provider-registry.ts";
import { modelChoiceLabel } from "./model-choice.ts";
import type { ForcedRuntime } from "./forced-runtime.server.ts";
import type { DraftBatchRuntime } from "./draft-batch.ts";

type BatchRuntimeReceipt = {
  requestedRuntime: string;
  requestedEffort: ModelEffort | null;
  resolvedRuntime: string;
  switchReason: string | null;
  switchNote: string | null;
};

export function attachDraftBatchRuntimeReceipt(
  snapshot: ForcedRuntimeSnapshot,
  receipt: Omit<BatchRuntimeReceipt, "resolvedRuntime">,
): ForcedRuntimeSnapshot & BatchRuntimeReceipt {
  return {
    ...snapshot,
    requestedRuntime: receipt.requestedRuntime,
    requestedEffort: receipt.requestedEffort,
    resolvedRuntime: snapshot.runtime,
    switchReason: receipt.switchReason,
    switchNote: receipt.switchNote,
  };
}

async function batchHasMeetingLead(newsroomId: number, leadIds: readonly number[]): Promise<boolean> {
  if (!leadIds.length) return false;
  const sql = await getSql();
  const rows = await sql.query(
    `select 1 from leads where newsroom_id=$1 and id=any($2) and meeting_video_id is not null
       and meeting_artifact_id is not null and meeting_lead_purpose='transcript-story' limit 1`,
    [newsroomId, [...leadIds]],
  );
  return rows.length > 0;
}

export async function validateBatchRuntime(
  newsroomId: number,
  runtime: ForcedRuntime | "auto",
  effort?: ModelEffort | null,
  validate: typeof validateForcedRuntime = validateForcedRuntime,
  resolveAutomatic: typeof resolveAutomaticForcedRuntime = resolveAutomaticForcedRuntime,
modelChoiceExplicit = false,
  leadIds: readonly number[] = [],
): Promise<ForcedRuntimeSnapshot & BatchRuntimeReceipt> {
  const assignment = await resolveRequestedJobModel(
    newsroomId,
    "story-draft",
    runtime,
    effort,
    modelChoiceExplicit,
  );
  runtime = assignment.providerId as typeof runtime;
  effort = assignment.effort;
  const requestedEffort = runtime === "auto" ? (effort ?? null ) : modelEffort(runtime, effort);
  if (runtime === "auto") {
    // One model writes the whole batch. Meeting stories keep the desk's order,
    // so a batch that holds one does too.
    const ladder = await batchHasMeetingLead(newsroomId, leadIds) ? automaticLadder() : storyLadder();
    const snapshot = await resolveAutomatic(newsroomId, requestedEffort, { ladder });
    return attachDraftBatchRuntimeReceipt(snapshot, {
      requestedRuntime: "auto",
      requestedEffort,
      switchReason: null,
      switchNote: null,
    });
  }
  try {
    const snapshot = await validate(newsroomId, runtime, requestedEffort);
    return { ...snapshot, requestedRuntime: runtime, requestedEffort: requestedEffort ?? snapshot.modelEffort ?? null, resolvedRuntime: runtime, switchReason: null, switchNote: null ,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!automaticFailoverReason(detail)) throw error;
    const snapshots = new Map<string, ForcedRuntimeSnapshot>();
    const plan = await planAutomaticFailover({
      source: "editor",
      current: runtime,
      error: detail,
      // Named batches use the forced-runtime fallback order. DeepSeek can
      // also be named directly; the call-time local rung remains internal.
      ladder: FORCED_FAILOVER_LADDER,
      probe: async (candidate) => {
        try {
          const snapshot = await validate(newsroomId, candidate as ForcedRuntime, modelEffort(candidate, effort),
            { failoverHop: true });
          snapshots.set(candidate, snapshot);
          return { ok: true as const, label: modelChoiceLabel(candidate), choice: snapshot.modelChoice ,
          };
        } catch (candidateError) {
          return { ok: false as const, error: candidateError instanceof Error ? candidateError.message : String(candidateError) ,
          };
        }
      },
    });
    const snapshot = plan ? snapshots.get(plan.next) : null;
    if (!plan || !snapshot) throw error;
    const previousLabel = modelChoiceLabel(runtime);
    return {
      ...snapshot,
      requestedRuntime: runtime,
      requestedEffort: requestedEffort ?? snapshot.modelEffort ?? null,
      resolvedRuntime: snapshot.runtime,
      switchReason: failoverReasonPhrase(previousLabel, plan.reason),
      switchNote: failoverNoteSentence(plan.label, previousLabel, plan.reason),
    };
  }
}

/** Automatic batches may store internal rungs; named batches also admit DeepSeek. */
function parseBatchRuntimeSnapshot(value: unknown): ForcedRuntimeSnapshot | null {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>
    )
      : null;
  if (!row) return null;
  const parsed = row.requestedRuntime === "auto"
    ? parseForcedRuntimeSnapshot(value, { automaticRung: true })
    : parseForcedRuntimeSnapshot(value);
  if (!parsed || typeof row.requestedRuntime !== "string") return parsed;
  const requestedEffort = row.requestedEffort === null
    ? null
    : modelEffort(row.requestedRuntime, row.requestedEffort);
  return {
    ...parsed,
    requestedRuntime: row.requestedRuntime,
    requestedEffort,
    resolvedRuntime: typeof row.resolvedRuntime === "string" ? row.resolvedRuntime : parsed.runtime,
    switchReason: typeof row.switchReason === "string" ? row.switchReason : null,
    switchNote: typeof row.switchNote === "string" ? row.switchNote : null,
  } as ForcedRuntimeSnapshot & BatchRuntimeReceipt;
}

export function parseDraftBatchCompletion(value: unknown): {
  draftId: number;
  evidenceCheckIncomplete: boolean;
  reviewRequired: boolean;
} | null {
  const receipt = parseDraftCompletionReceipt(value);
  return receipt ? {
    draftId: receipt.finalDraftId,
    evidenceCheckIncomplete: receipt.quality.evidenceCheckIncomplete,
    reviewRequired: receipt.quality.reviewRequired,
  } : null;
}

export async function isCurrentBatchEditor(context: AuthenticatedEditorContext): Promise<boolean> {
  const [member] = await (
    await getSql()
  ).query(
    "select 1 from newsroom_members where newsroom_id=$1 and user_id=$2 and role in ('owner','editor')",
    [context.newsroomId, context.userId],
  );
  return Boolean(member);
}

export function batchRuntimeFailure(error: unknown): DraftBatchFailure {
  const message = error instanceof Error ? error.message : "The selected runtime is unavailable.";
  return {
    ok: false,
    code: /^Rate limit:/i.test(message) ? "rate-limited" : "runtime-unavailable",
    error: message,
  };
}

/**
 * Statement for statement as it was, in the same order.
 *
 * The `do $$ ... $$` entry is why this is a list and not a `split(";")`: it has
 * semicolons of its own. Routing the list through `ensureSchemaOnce` replaces
 * the former per-process promise memo -- which was the stale-cache hazard
 * `dark-schema-rebuild.test.ts` exists to forbid, and which could not see a
 * database dropped and recreated underneath it -- with a marker recorded in the
 * database, and stops the three `alter`/`create index` statements from running
 * on a request path. See `paper-settings-read-lock.test.ts`.
 */
const DRAFT_BATCH_SCHEMA = [
  "create table if not exists draft_batches(id serial primary key,newsroom_id integer not null references newsrooms(id),user_id text not null,runtime_snapshot jsonb not null,created_at timestamptz not null default now())",
  /*
    Unit BS. `ensureSchemaOnce` keys on a fingerprint of this list, so changing
    it re-runs the whole list on a database that already has the table -- which
    is why the column arrives as `add column if not exists` and not as a second
    create. migrations/0104 carries the same statement for the deploy path
    (scripts/migrate.mjs), the way 0051 carries the rest of this table.
  */
  "alter table draft_batches add column if not exists dismissed_at timestamptz",
  "alter table desk_jobs add column if not exists draft_batch_id integer",
  "create index if not exists draft_batches_newsroom_idx on draft_batches(newsroom_id,id desc)",
  "do $$ begin if not exists(select 1 from pg_constraint where conname='desk_jobs_draft_batch_fk') then alter table desk_jobs add constraint desk_jobs_draft_batch_fk foreign key(draft_batch_id) references draft_batches(id); end if; end $$",
  "create index if not exists desk_jobs_draft_batch_idx on desk_jobs(newsroom_id,draft_batch_id,id) where draft_batch_id is not null",
];

export async function ensureDraftBatchSchema(provided?: Sql): Promise<void> {
  const sql = provided ?? (await getSql());
  await ensureSchemaOnce(sql, "draft-batch", DRAFT_BATCH_SCHEMA);
}

type CommitDeps = {
  accountRate?: boolean;
  kick?: boolean;
  assertRate?: typeof assertRate;
  afterSelectionLocked?: () => Promise<void>;
};
type LeadState = { id: number; status: string; notes_json: string | null };
const isIneligible = (status: string) =>
  status === "held" || status === "killed" || status === "published";

type ResolvedItem = { leadId: number; researchScope: "public" | "supplied"; allowKilledLead?: boolean ;
};

async function inspectSelection(
  sql: Sql,
  input: {
    context: AuthenticatedEditorContext;
    items: DraftBatchStartItem[];
    override?: string[];
  },
  runtimeSnapshot: ForcedRuntimeSnapshot,
  lock: boolean,
): Promise<{ ok: true; items: ResolvedItem[]; cancelJobIds: number[] } | DraftBatchFailure> {
  const [member] = await sql.query(
    "select 1 from newsroom_members where newsroom_id=$1 and user_id=$2 and role in ('owner','editor')" +
      (lock ? " for share" : ""),
    [input.context.newsroomId, input.context.userId],
  );
  if (!member) {
    return { ok: false, code: "not-found", error: "Draft batch could not be started." };
  }
  const requested = [...input.items].sort((a, b) => a.leadId - b.leadId);
  const leads = await sql.query<LeadState>(
    "select id,status,notes_json from leads where newsroom_id=$1 and id=any($2::int[]) order by id" +
      (lock ? " for update" : ""),
    [input.context.newsroomId, requested.map((item) => item.leadId)],
  );
  if (leads.length !== requested.length) {
    return { ok: false, code: "not-found", error: "Lead not found." };
  }
  const leadById = new Map(leads.map((lead) => [Number(lead.id), lead]));
  const items: ResolvedItem[] = [];
  for (const item of input.items) {
    const lead = leadById.get(item.leadId)!;
    if (isIneligible(lead.status)) {
      const key = lead.status === "killed" ? "lead-killed-draft" : `batch-lead-${lead.status}`;
      const warning = await editorWarning({ ...input.context, sql }, input.override, key, `This selected lead is ${lead.status}. Drafting will keep its saved work.`, { kind: "lead", id: item.leadId },
      );
      if (warning) return { ...warning, code: "ineligible", leadId: item.leadId };

    }
    const scope = item.researchScope ?? parseNotes(lead.notes_json).researchScope ?? "public";
    items.push({ leadId: item.leadId, researchScope: scope, allowKilledLead: lead.status === "killed" ,
    });
  }
  const open = await sql.query<{ id: number; subject_id: number; model_choice: string }>(
    "select id,subject_id,model_choice from desk_jobs where newsroom_id=$1 and kind='draft' and subject_id=any($2::int[]) and status in ('queued','running') order by id",
    [input.context.newsroomId, input.items.map((item ) => item.leadId)],
  );
  const identical = open.find((job ) => job.model_choice === runtimeSnapshot.modelChoice);
  if (identical) return { ok: false, code: "already-running", error: "A selected lead is already drafting with this model.", leadId: identical.subject_id, jobId: identical.id ,
    };
  if (open.length) {
    const warning = await editorWarning({ ...input.context, sql }, input.override, "model-change-running", `${open.length} selected leads are already drafting. Stop and restart with ${modelChoiceLabel(runtimeSnapshot.modelChoice)}.`, { kind: "job", id: open[0].id },
    );
    if (warning) return { ...warning, code: "already-running", jobId: open[0].id, leadId: open[0].subject_id };
  }
  return { ok: true, items, cancelJobIds: open.map((job ) => job.id) };

}

async function batchView(
  sql: Sql,
  context: AuthenticatedEditorContext,
  batchId?: number,
): Promise<{ ok: true; batch: DraftBatchView | null } | DraftBatchFailure> {
  const params: unknown[] = [context.newsroomId];
  const idClause = batchId === undefined ? "" : "and b.id=$2";
  if (batchId !== undefined) params.push(batchId);
  const [batch] = await sql.query<{
    id: number;
    created_at: Date | string;
    runtime_snapshot: unknown;
    dismissed_at: Date | string | null;
  }>(
    "select b.id,b.created_at,b.runtime_snapshot,b.dismissed_at from draft_batches b where b.newsroom_id=$1 " +
      idClause +
      " order by b.id desc limit 1",
    params,
  );
  if (!batch) {
    return batchId === undefined
      ? { ok: true, batch: null }
      : { ok: false, code: "not-found", error: "Draft batch not found." };
  }
  const snapshot = parseBatchRuntimeSnapshot(batch.runtime_snapshot);
  if (!snapshot) return { ok: false, code: "not-found", error: "Draft batch not found." };
  const requestedRuntime = (snapshot as ForcedRuntimeSnapshot & Partial<BatchRuntimeReceipt>).requestedRuntime;
  const jobs = await sql.query<{
    subject_id: number;
    id: number;
    status: DraftBatchView["items"][number]["status"];
    stage: string;
    error: string | null;
    result_json: string;
    lead_status: string | null;
  }>(
    /*
      Unit BS: the lead's state comes back in the same statement that reads the
      job -- a left join, no per-item round trip -- because the panel's whole
      question is what the story is NOW, and a batch can sit in front of an
      editor for days while its leads get printed. A missing lead row leaves
      `lead_status` null and is kept by `visibleDraftBatchItems`.
    */
    "select j.subject_id,j.id,j.status,j.stage,j.error,j.result_json,l.status as lead_status " +
      "from desk_jobs j left join leads l on l.id=j.subject_id and l.newsroom_id=j.newsroom_id " +
      "where j.newsroom_id=$1 and j.draft_batch_id=$2 order by j.id",
    [context.newsroomId, batch.id],
  );
  const parsed = new Map(jobs.map((job) => [job.id, parseDraftBatchCompletion(job.result_json)]));
  const candidateDraftIds = [...new Set([...parsed.values()].flatMap((row) => (row ? [row.draftId] : []))),
  ];
  const boundDrafts = candidateDraftIds.length
    ? await sql.query<{ id: number; lead_id: number }>(
        "select id,lead_id from drafts where newsroom_id=$1 and id=any($2::int[])",
        [context.newsroomId, candidateDraftIds],
      )
    : [];
  const validDrafts = new Map(boundDrafts.map((draft) => [Number(draft.id), Number(draft.lead_id)]),
  );
  return {
    ok: true,
    batch: {
      id: Number(batch.id),
      createdAt:
        batch.created_at instanceof Date
          ? batch.created_at.toISOString()
          : new Date(batch.created_at).toISOString(),
      dismissed: batch.dismissed_at != null,
      runtime: {
        runtime: snapshot.runtime,
        modelChoice: requestedRuntime === "auto" ? "auto" : (snapshot.modelChoice as DraftBatchRuntime),
        modelEffort: snapshot.modelEffort ?? null,
        label: forcedRuntimeLabel(snapshot),
      },
      items: jobs.map((job) => {
        const completion = parsed.get(job.id);
        const draftId = completion && validDrafts.get(completion.draftId) === Number(job.subject_id)
          ? completion.draftId
          : null;
        return {
        leadId: Number(job.subject_id),
        jobId: Number(job.id),
        status: job.status,
        stage: job.stage,
        error: job.error,
        draftId,
        evidenceCheckIncomplete: draftId != null && completion?.evidenceCheckIncomplete === true,
        reviewRequired: draftId != null && completion?.reviewRequired === true,
        workbenchHref: "/desk/story/" + job.subject_id,
        leadStatus: job.lead_status ?? null,
        };
      }),
    },
  };
}

export async function readDraftBatchForAuthenticatedEditor(
  context: AuthenticatedEditorContext,
  batchId?: number,
) {
  if (batchId !== undefined && (!Number.isSafeInteger(batchId) || batchId <= 0)) {
    return {
      ok: false as const,
      code: "invalid-input" as const,
      error: "Draft batch ID must be a positive integer.",
    };
  }
  if (!(await isCurrentBatchEditor(context))) {
    return batchId === undefined
      ? { ok: true as const, batch: null }
      : { ok: false as const, code: "not-found" as const, error: "Draft batch not found." };
  }
  const sql = await getSql();
  await ensureDraftBatchSchema(sql);
  return batchView(sql, context, batchId);
}

/**
 * Unit BS: mark one batch dismissed for this newsroom.
 *
 * Idempotent on purpose -- the panel's button can be pressed twice, and the
 * second press must not be an error the editor has to read about. The stamp
 * is only ever set (never cleared): "hides that batch for good" is the whole
 * point, and a batch that could be un-dismissed would be one more state for
 * the Queue to explain.
 *
 * A batch belonging to another newsroom reads as not-found, the same answer
 * `readDraftBatchForAuthenticatedEditor` gives for an explicit foreign id.
 */
export async function dismissDraftBatchForAuthenticatedEditor(
  context: AuthenticatedEditorContext,
  batchId: number,
): Promise<{ ok: true; batchId: number } | DraftBatchFailure> {
  if (!Number.isSafeInteger(batchId) || batchId <= 0) {
    return {
      ok: false,
      code: "invalid-input",
      error: "Draft batch ID must be a positive integer.",
    };
  }
  if (!(await isCurrentBatchEditor(context))) {
    return { ok: false, code: "not-found", error: "Draft batch not found." };
  }
  const sql = await getSql();
  await ensureDraftBatchSchema(sql);
  await sql.query(
    "update draft_batches set dismissed_at=now() where id=$1 and newsroom_id=$2 and dismissed_at is null",
    [batchId, context.newsroomId],
  );
  const [row] = await sql.query<{ id: number }>(
    "select id from draft_batches where id=$1 and newsroom_id=$2",
    [batchId, context.newsroomId],
  );
  if (!row) return { ok: false, code: "not-found", error: "Draft batch not found." };
  return { ok: true, batchId: Number(row.id) };
}

export async function commitDraftBatchForAuthenticatedEditor(
  input: {
    context: AuthenticatedEditorContext;
    items: DraftBatchStartItem[];
    runtimeSnapshot: unknown;
    override?: string[];
  },
  deps: CommitDeps = {},
): Promise<DraftBatchResult> {
  const ids = new Set(input.items.map((item) => item.leadId));
  if (
    ids.size !== input.items.length ||
    input.items.some(
      (item) =>
        !Number.isSafeInteger(item.leadId) ||
        item.leadId <= 0 ||
        (item.researchScope !== undefined &&
          item.researchScope !== "public" &&
          item.researchScope !== "supplied"),
    )
  ) {
    return { ok: false, code: "invalid-input", error: "Draft batch input is invalid." };
  }
  const runtimeSnapshot = parseBatchRuntimeSnapshot(input.runtimeSnapshot);
  if (!runtimeSnapshot) {
    return { ok: false, code: "invalid-input", error: "The selected runtime snapshot is invalid." };
  }
  const receipt = runtimeSnapshot as ForcedRuntimeSnapshot & Partial<BatchRuntimeReceipt>;
  if (receipt.switchReason) {
    const requestedLabel = modelChoiceLabel(
      receipt.requestedRuntime ?? runtimeSnapshot.modelChoice,
    );
    const actualLabel = modelChoiceLabel(runtimeSnapshot.modelChoice);
    const warning = await editorWarning(
      input.context,
      input.override,
      "writer-not-ready",
      `${requestedLabel}: ${receipt.switchReason}. If you draft anyway, this batch will use ${actualLabel}.`,
      { kind: "newsroom", id: input.context.newsroomId },
    );
    if (warning) return { ...warning, code: "runtime-unavailable" };
  }
  const sql = await getSql();
  await ensureDraftBatchSchema(sql);
  await ensureAuditEventsSchema(sql);
  const preflight = await inspectSelection(sql, input, runtimeSnapshot, false);
  if (!preflight.ok) return preflight;
  /*
    Scott's order (Nov 16 2026): "I want to be able to select several stories
    that are not drafted and have them bulk drafted. Any number. not just 5."
    The 1-to-5 size warning is gone: a batch of any size is the editor's call.
    An EMPTY selection is still refused, because an empty batch is a press that
    writes nothing and there is no "any number" that includes zero.
  */
  if (input.items.length < 1) {
    return { ok: false, code: "invalid-input", error: "Choose at least one lead to draft." };
  }
  if (deps.accountRate !== false) {
    if (deps.assertRate) {
      try { for (const _item of input.items) await deps.assertRate(input.context.userId, "draft", input.context.newsroomId); }
      catch(error) { return { ok: false, code: "rate-limited", error: String(error) }; }
    } else {
      const warning = await checkRate(input.context.userId, "draft", input.context.newsroomId, input.override, { amount: input.items.length, record: false },
      );
      if (warning) return { ...warning, code: "rate-limited" };
      await ensureDeskRateSchema();
    }
  }
  try {
    const created = await withTransaction(async (tx) => {
      const checked = await inspectSelection(tx, input, runtimeSnapshot, true);
      if (!checked.ok) return checked;
      await deps.afterSelectionLocked?.();
      /*
        `cancelJobIds` is drawn only from `kind='draft'` rows (inspectSelection),
        so every job stopped here is a story draft and ends `cancelled` -- the
        same word `requestJobCancel` writes. It used to say `failed` here, which
        left the batch path disagreeing with the single-draft path about a job
        stopped for exactly the same reason.
      */
      for (const jobId of checked.cancelJobIds) await tx.query("update desk_jobs set cancel_requested=true,status=case when kind='draft' then 'cancelled' else 'failed' end,stage='Cancelled',error='Stopped by the editor for a model restart.',finished_at=now(),updated_at=now(),claim_token=null where id=$1 and newsroom_id=$2 and status in ('queued','running')", [jobId, input.context.newsroomId],
        );
      const [batch] = await tx.query<{ id: number }>(
        "insert into draft_batches(newsroom_id,user_id,runtime_snapshot) values($1,$2,$3::jsonb) returning id",
        [input.context.newsroomId, input.context.userId, JSON.stringify(runtimeSnapshot)],
      );
      for (const item of checked.items) {
        const receipt = runtimeSnapshot as ForcedRuntimeSnapshot & Partial<BatchRuntimeReceipt>;
        await tx.query(
          "insert into desk_jobs(newsroom_id,user_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,failover_note,result_json,draft_batch_id) values($1,$2,'draft',$3,$4,$5,$6,'draft','queued',$7,$8,$9,$10)",
          [
            input.context.newsroomId,
            input.context.userId,
            item.leadId,
            runtimeSnapshot.modelChoice,
            receipt.requestedRuntime === "auto" ? "auto" : "editor",
            item.researchScope,
            receipt.switchReason ? `Switched to ${modelChoiceLabel(runtimeSnapshot.modelChoice)}: ${receipt.switchReason}` : "Queued",
            receipt.switchNote ?? "",
            JSON.stringify({ ...(item.allowKilledLead ? { allowKilledLead: true } : {}), requestedRuntime: receipt.requestedRuntime ?? runtimeSnapshot.modelChoice, requestedEffort: receipt.requestedEffort ?? null, actualRuntime: runtimeSnapshot.modelChoice, modelEffort: "modelEffort" in runtimeSnapshot ? (runtimeSnapshot.modelEffort ?? null ) : null, preflightFailover: receipt.switchReason ? receipt : null ,
            }),
            batch.id,
          ],
        );
      }
      if (deps.accountRate !== false && !deps.assertRate) {
        for (const _item of checked.items) await tx.query("insert into desk_rate(user_id,action,newsroom_id) values($1,'draft',$2)", [input.context.userId, input.context.newsroomId],
          );
      }
      return { ok: true as const, batchId: Number(batch.id) };
    });
    if (!created.ok) return created;
    if (deps.kick !== false) kickJobs();
    const view = await batchView(sql, input.context, created.batchId);
    if (!view.ok) return view;
    if (!view.batch) throw new Error("Draft batch disappeared after it was queued.");
    return { ok: true, batch: view.batch };
  } catch (error) {
    if (/unique|duplicate/i.test(String(error))) {
      const [open] = await sql.query<{ id: number; subject_id: number }>(
        "select id,subject_id from desk_jobs where newsroom_id=$1 and kind='draft' and subject_id=any($2::int[]) and status in ('queued','running') order by id limit 1",
        [input.context.newsroomId, input.items.map((item) => item.leadId)],
      );
      if (open) {
        return {
          ok: false,
          code: "already-running",
          error: "A selected lead is already drafting.",
          leadId: Number(open.subject_id),
          jobId: Number(open.id),
        };
      }
    }
    throw error;
  }
}

export async function assertDraftBatchCanContinue(
  sql: Sql,
  job: { id: number; newsroom_id: number; user_id: string; claim_token?: string | null },
): Promise<ForcedRuntimeSnapshot | null> {
  const [jobRow] = await sql.query<{ draft_batch_id: number | null }>(
    "select draft_batch_id from desk_jobs where id=$1 and newsroom_id=$2",
    [job.id, job.newsroom_id],
  );
  if (!jobRow?.draft_batch_id) return null;
  const [row] = await sql.query<{ runtime_snapshot: unknown }>(
    "select b.runtime_snapshot from desk_jobs j join draft_batches b on b.id=j.draft_batch_id and b.newsroom_id=j.newsroom_id and b.user_id=j.user_id join newsroom_members m on m.newsroom_id=j.newsroom_id and m.user_id=j.user_id and m.role in ('owner','editor') where j.id=$1 and j.newsroom_id=$2 and j.status='running' and j.claim_token=$3",
    [job.id, job.newsroom_id, job.claim_token],
  );
  if (!row) {
    const [batchJob] = await sql.query(
      "select 1 from desk_jobs where id=$1 and newsroom_id=$2 and draft_batch_id is not null",
      [job.id, job.newsroom_id],
    );
    if (batchJob) throw new Error("Draft batch permission or job lease was withdrawn.");
    return null;
  }
  const snapshot = parseBatchRuntimeSnapshot(row.runtime_snapshot);
  if (!snapshot) throw new Error("Draft batch runtime snapshot is invalid.");
  return snapshot;
}

/**
 * Persist a batch side effect only while the originating job lease and editor
 * membership are still current. The job row remains locked through `write`,
 * so a reclaimer cannot replace the claim between the check and the write.
 */
export async function withDraftBatchLease<T>(
  job: { id: number; newsroom_id: number; user_id: string; claim_token?: string | null },
  write: (sql: Sql) => Promise<T>,
): Promise<T> {
  return withTransaction(async (sql) => {
    const [row] = await sql.query<{ runtime_snapshot: unknown }>(
      "select b.runtime_snapshot from desk_jobs j join draft_batches b on b.id=j.draft_batch_id and b.newsroom_id=j.newsroom_id and b.user_id=j.user_id where j.id=$1 and j.newsroom_id=$2 and j.user_id=$3 and j.status='running' and j.claim_token=$4 for update of j",
      [job.id, job.newsroom_id, job.user_id, job.claim_token],
    );
    if (!row || !parseBatchRuntimeSnapshot(row.runtime_snapshot)) {
      throw new Error("Draft batch permission or job lease was withdrawn.");
    }
    const [member] = await sql.query(
      "select 1 from newsroom_members where newsroom_id=$1 and user_id=$2 and role in ('owner','editor') for share",
      [job.newsroom_id, job.user_id],
    );
    if (!member) throw new Error("Draft batch permission or job lease was withdrawn.");
    return write(sql);
  });
}

/** Promote a successful technical fallback to the immutable batch header.
 * The current job lease fences this write; queued siblings then start on the
 * working runtime instead of calling the known-dead provider again. */
export async function persistDraftBatchRuntimeSwitch(
  job: { id: number; newsroom_id: number; user_id: string; claim_token?: string | null },
  snapshot: ForcedRuntimeSnapshot,
  receipt: { requestedRuntime: string; requestedEffort: ModelEffort | null; switchReason: string; switchNote: string ;
  },
): Promise<ForcedRuntimeSnapshot & BatchRuntimeReceipt> {
  return withDraftBatchLease(job, async (sql) => {
    const [row] = await sql<{ draft_batch_id: number ;
    }>`select draft_batch_id from desk_jobs where id=${job.id} and newsroom_id=${job.newsroom_id}`;
    if (!row?.draft_batch_id) throw new Error("Draft batch permission or job lease was withdrawn.");
    const stored = attachDraftBatchRuntimeReceipt(snapshot, receipt);
    // The local model is the last try for THIS story. The next story starts on the batch's own model again.
    if (snapshot.modelChoice === "qwen-local" && !["local-model", "qwen-local"].includes(receipt.requestedRuntime)) return stored;
    await sql`update draft_batches set runtime_snapshot=${JSON.stringify(stored)}::jsonb where id=${row.draft_batch_id} and newsroom_id=${job.newsroom_id}`;
    const effort = "modelEffort" in snapshot ? (snapshot.modelEffort ?? null ) : null;
    await sql`update desk_jobs
      set model_choice=${snapshot.modelChoice},
          stage=${`Switched to ${modelChoiceLabel(snapshot.modelChoice)}: ${receipt.switchReason}`},
          failover_note=${receipt.switchNote},
          result_json=(coalesce(nullif(result_json,'')::jsonb,'{}'::jsonb) || ${JSON.stringify({ requestedRuntime: receipt.requestedRuntime, requestedEffort: receipt.requestedEffort, actualRuntime: snapshot.modelChoice, modelEffort: effort })}::jsonb)::text,
          updated_at=now()
      where newsroom_id=${job.newsroom_id} and draft_batch_id=${row.draft_batch_id} and status='queued'`;
    return stored;
  });
}
