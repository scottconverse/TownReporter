import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";
import { getSql } from "../db.ts";
import { ensureJobsSchema } from "./jobs.ts";
import { ensureNewsroomSchema } from "./membership.ts";
import { cleanDraftBatchInput, visibleDraftBatchItems } from "./draft-batch.ts";
import { PICKER_PROVIDER_IDS } from "./provider-registry.ts";
import {
  commitDraftBatchForAuthenticatedEditor,
  dismissDraftBatchForAuthenticatedEditor,
  ensureDraftBatchSchema,
  parseDraftBatchCompletion,
  persistDraftBatchRuntimeSwitch,
  readDraftBatchForAuthenticatedEditor,
} from "./draft-batch.server.ts";

const newsroomId = 99101;
const context = { userId: "batch-editor", newsroomId };
const runtimeSnapshot = {
  runtime: "claude-sonnet" as const,
  modelChoice: "claude-sonnet",
  model: "selected-claude",
  transport: "claude-code" as const,
};

before(async () => {
  await ensureNewsroomSchema();
  await ensureJobsSchema();
  const sql = await getSql();
  await ensureDraftBatchSchema(sql);
  await sql.query(
    "insert into newsrooms(id,name) values($1,'Batch test') on conflict(id) do nothing",
    [newsroomId],
  );
  await sql.query(
    "create table if not exists leads(id serial primary key,user_id text not null,newsroom_id integer not null,headline text not null,why text not null,topic text not null,status text not null,source_urls text not null,evidence text not null,newsworthiness integer not null,notes_json text)",
  );
});

async function reset() {
  const sql = await getSql();
  await sql.query("delete from desk_jobs where newsroom_id=$1", [newsroomId]);
  await sql.query("delete from draft_batches where newsroom_id=$1", [newsroomId]);
  await sql.query("delete from leads where newsroom_id=$1 or newsroom_id=$2", [
    newsroomId,
    newsroomId + 1,
  ]);
  await sql.query("delete from newsroom_members where newsroom_id=$1 or newsroom_id=$2", [
    newsroomId,
    newsroomId + 1,
  ]);
  await sql.query("insert into newsroom_members(user_id,role,newsroom_id) values($1,'editor',$2)", [
    context.userId,
    newsroomId,
  ]);
}

async function addLead(
  status: "new" | "drafted" | "held" | "killed" | "published" = "new",
  scope: "public" | "supplied" = "public",
  room = newsroomId,
) {
  const sql = await getSql();
  const [row] = await sql.query<{ id: number }>(
    "insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Batch lead','Why','council',$3,'[]','',1,$4) returning id",
    [context.userId, room, status, JSON.stringify({ researchScope: scope })],
  );
  return row.id;
}

async function startBatch(leadIds: number[]) {
  const result = await commitDraftBatchForAuthenticatedEditor(
    { context, items: leadIds.map((leadId) => ({ leadId })), runtimeSnapshot },
    { accountRate: false, kick: false },
  );
  // `assert.equal` narrows `result.ok` to true, which leaves the refusal
  // branch typed `never`; this test only ever starts batches it knows are
  // valid, so the refusal is thrown outright.
  if (!result.ok) throw new Error("batch refused: " + result.code);
  return result.batch;
}

beforeEach(reset);

describe("draft batch validation", () => {
  const invalid = [
    null,
    {},
    { items: [], runtime: "local" },
    { items: Array.from({ length: 6 }, (_, index) => ({ leadId: index + 1 })), runtime: "local" },
    { items: [{ leadId: 0 }], runtime: "local" },
    { items: [{ leadId: 1 }, { leadId: 1 }], runtime: "local" },
    { items: [{ leadId: 1, researchScope: "everything" }], runtime: "local" },
    { items: [{ leadId: 1 }], runtime: "claude-api" },
  ];
  for (const value of invalid) {
    it("rejects malformed input " + JSON.stringify(value), () => {
      assert.equal(cleanDraftBatchInput(value).ok, false);
    });
  }

  it("accepts every named Codex, Claude and Local model as the one batch runtime", () => {
    for (const runtime of PICKER_PROVIDER_IDS) {
      const result = cleanDraftBatchInput({ items: [{ leadId: 1 }], runtime });
      assert.equal(result.ok, true, runtime);
      if (result.ok) assert.equal(result.runtime, runtime);
    }
  });

  it("accepts Automatic as the batch runtime", () => {
    const result = cleanDraftBatchInput({ items: [{ leadId: 1 }], runtime: "auto" });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.runtime, "auto");
  });

  it("accepts one saved Custom AI connection as the batch runtime", () => {
    const runtime = "custom:11111111-1111-4111-8111-111111111111";
    const result = cleanDraftBatchInput({ items: [{ leadId: 1 }], runtime });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.runtime, runtime);
  });

  /*
    0.6.63 (Unit Y item 4) took Grok out of every picker; GR-C removed the
    provider entirely. A stored batch runtime of `grok-oauth` -- a
    `draft_batches` row from a build that still offered it -- has to be
    refused here either way. The refusal is also the copy the editor reads, so
    it must not name a model the batch dialog cannot offer: a refusal that says
    "choose Grok" points at nothing.
  */
  it("refuses a stored SuperGrok batch runtime without naming Grok as a choice", () => {
    const result = cleanDraftBatchInput({ items: [{ leadId: 1 }], runtime: "grok-oauth" });
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("a retired runtime must not be accepted");
    assert.equal(result.code, "invalid-input");
    assert.doesNotMatch(result.error, /grok/i);
    assert.match(result.error, /Codex, Claude, Local, or saved Custom AI/);
  });
});

/*
  Unit BS. The owner's Queue listed five rows of already-printed stories. What
  the panel may show is this one rule, so it is tested as a rule: named states
  drop out, everything else stays.
*/
describe("draft batch panel filter", () => {
  const row = (leadId: number, leadStatus: string | null) => ({ leadId, jobId: leadId * 10, leadStatus ,
  });

  it("drops published and killed items and keeps open, drafted and held ones", () => {
    const kept = visibleDraftBatchItems([
      row(1, "published"),
      row(2, "killed"),
      row(3, "new"),
      row(4, "drafted"),
      row(5, "held"),
    ]);
    assert.deepEqual(
      kept.map((item) => item.leadId),
      [3, 4, 5],
    );
  });

  it("keeps every item of a batch that is still running", () => {
    const items = [
      { ...row(1, "new"), status: "completed" as const },
      { ...row(2, "new"), status: "running" as const },
      { ...row(3, "new"), status: "queued" as const },
      { ...row(4, "new"), status: "failed" as const },
    ];
    // Nothing published or killed here, so the same rule keeps all four and a
    // running batch is shown exactly as it was.
    assert.equal(visibleDraftBatchItems(items).length, 4);
  });

  it("keeps an item whose lead row is gone", () => {
    assert.equal(visibleDraftBatchItems([row(9, null)]).length, 1);
  });
});

describe("draft batch transaction and read", () => {
  it("warns before a named writer fallback, then retains both providers after Draft anyway", async () => {
    const leadId = await addLead();
    const snapshot = {
      ...runtimeSnapshot,
      requestedRuntime: "deepseek-flash",
      requestedEffort: "high",
      resolvedRuntime: "claude-sonnet",
      switchReason: "DeepSeek v4.1 Flash 1214 is unavailable",
      switchNote: "Using Claude Sonnet after DeepSeek v4.1 Flash 1214 became unavailable",
    };
    const input = { context, items: [{ leadId }], runtimeSnapshot: snapshot };
    const warning = await commitDraftBatchForAuthenticatedEditor(input, {
      accountRate: false,
      kick: false,
    });
    assert.equal(warning.ok, false);
    assert.match(JSON.stringify(warning), /DeepSeek.*If you draft anyway.*Claude Sonnet/);
    const sql = await getSql();
    const [count] = await sql.query<{ count: number }>(
      "select count(*) as count from desk_jobs where newsroom_id=$1",
      [newsroomId],
    );
    assert.equal(Number(count.count), 0);
    const result = await commitDraftBatchForAuthenticatedEditor(
      { ...input, override: ["writer-not-ready"] },
      { accountRate: false, kick: false },
    );
    assert.equal(result.ok, true);
    if (!result.ok) assert.fail("Acknowledged batch must enqueue");
    const [stored] = await sql.query<{ runtime_snapshot: unknown }>(
      "select runtime_snapshot from draft_batches where id=$1",
      [result.batch.id],
    );
    const receipt =
      typeof stored.runtime_snapshot === "string"
        ? JSON.parse(stored.runtime_snapshot)
        : (stored.runtime_snapshot as Record<string, unknown>);
    assert.equal(receipt.requestedRuntime, "deepseek-flash");
    assert.equal(receipt.resolvedRuntime, "claude-sonnet");
    const [job] = await sql.query<{ result_json: string }>(
      "select result_json from desk_jobs where draft_batch_id=$1",
      [result.batch.id],
    );
    const jobReceipt = JSON.parse(job.result_json);
    assert.equal(jobReceipt.requestedRuntime, "deepseek-flash");
    assert.equal(jobReceipt.actualRuntime, "claude-sonnet");
  });
  it("stores Automatic's exact resolved endpoint and source in the batch and job receipt", async () => {
    const leadId = await addLead();
    const automaticSnapshot = {
      runtime: "deepseek-flash" as const,
      modelChoice: "deepseek-flash" as const,
      transport: "local" as const,
      localModel: { baseUrl: "http://127.0.0.1:11434/v1", id: "loaded-newsroom-model" },
      requestedRuntime: "auto",
      requestedEffort: null,
      resolvedRuntime: "deepseek-flash",
      switchReason: null,
      switchNote: null,
    };
    const result = await commitDraftBatchForAuthenticatedEditor(
      { context, items: [{ leadId }], runtimeSnapshot: automaticSnapshot },
      { accountRate: false, kick: false },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.batch.runtime.modelChoice, "auto");
    const sql = await getSql();
    const [saved] = await sql.query<{ runtime_snapshot: unknown }>(
      "select runtime_snapshot from draft_batches where id=$1",
      [result.batch.id],
    );
    const [job] = await sql.query<{ model_choice: string; model_choice_source: string }>(
      "select model_choice,model_choice_source from desk_jobs where draft_batch_id=$1",
      [result.batch.id],
    );
    const savedSnapshot = typeof saved!.runtime_snapshot === "string"
      ? JSON.parse(saved!.runtime_snapshot)
      : saved!.runtime_snapshot;
    assert.equal((savedSnapshot as { localModel: { id: string } }).localModel.id, "loaded-newsroom-model",
    );
    assert.deepEqual(job, { model_choice: "deepseek-flash", model_choice_source: "auto" });
  });

  it("moves the waiting stories to a cloud model that stepped in, but never to the local backup", async () => {
    const batch = await startBatch([await addLead(), await addLead()]);
    const sql = await getSql();
    const jobs = await sql.query<{ id: number }>("select id from desk_jobs where draft_batch_id=$1 order by id", [batch.id]);
    await sql.query("update desk_jobs set status='running',claim_token='lease' where id=$1", [jobs[0]!.id]);
    const job = { id: jobs[0]!.id, newsroom_id: newsroomId, user_id: context.userId, claim_token: "lease" };
    const waiting = async () =>
      (await sql.query<{ model_choice: string }>("select model_choice from desk_jobs where id=$1", [jobs[1]!.id]))[0]!.model_choice;
    const receipt = { requestedRuntime: "auto", requestedEffort: null, switchReason: "down", switchNote: "down" };
    const local = {
      runtime: "qwen-local", modelChoice: "qwen-local", transport: "local",
      localModel: { baseUrl: "http://127.0.0.1:9/v1", id: "backup" },
    } as never;
    const own = await persistDraftBatchRuntimeSwitch(job, local, receipt);
    assert.equal(own.modelChoice, "qwen-local", "this story goes on with the local model");
    assert.equal(await waiting(), "claude-sonnet");
    const codex = { runtime: "codex-balanced", modelChoice: "codex-balanced", model: "codex", transport: "codex" } as never;
    await persistDraftBatchRuntimeSwitch(job, codex, receipt);
    assert.equal(await waiting(), "codex-balanced");
  });

  it("server commit helper refuses empty and duplicate selections", async () => {
    const leadId = await addLead();
    for (const items of [[], [{ leadId }, { leadId }]]) {
      const result = await commitDraftBatchForAuthenticatedEditor(
        { context, items, runtimeSnapshot },
        { accountRate: false, kick: false },
      );
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.code, "invalid-input");
    }
    const [{ count }] = await (
      await getSql()
    ).query<{ count: number }>(
      "select count(*)::int count from draft_batches where newsroom_id=$1",
      [newsroomId],
    );
    assert.equal(Number(count), 0);
  });

  it("schema refuses a job linked to a missing batch", async () => {
    const sql = await getSql();
    await assert.rejects(
      sql.query(
        "insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,draft_batch_id) values($1,$2,'draft',999999,'local-model','editor','public','default','queued','Queued',999999)",
        [context.userId, newsroomId],
      ),
      /foreign key|desk_jobs_draft_batch_fk/i,
    );
  });

  it("stores one runtime header and preserves or explicitly overrides per-lead scope", async () => {
    const first = await addLead("new", "public");
    const second = await addLead("drafted", "supplied");
    const result = await commitDraftBatchForAuthenticatedEditor(
      {
        context,
        items: [{ leadId: first }, { leadId: second, researchScope: "public" }],
        runtimeSnapshot,
      },
      { accountRate: false, kick: false },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const sql = await getSql();
    const headers = await sql.query<{ runtime_snapshot: typeof runtimeSnapshot }>(
      "select runtime_snapshot from draft_batches where id=$1",
      [result.batch.id],
    );
    assert.deepEqual(headers, [{ runtime_snapshot: runtimeSnapshot }]);
    const jobs = await sql.query<{ research_scope: string; draft_batch_id: number }>(
      "select research_scope,draft_batch_id from desk_jobs where draft_batch_id=$1 order by subject_id",
      [result.batch.id],
    );
    assert.deepEqual(
      jobs.map((row) => row.research_scope),
      ["public", "public"],
    );
    assert.ok(jobs.every((row) => row.draft_batch_id === result.batch.id));
  });

  for (const status of ["held", "killed", "published"] as const) {
    it("rejects " + status + " and leaves no partial job", async () => {
      await addLead();
      const refused = await addLead(status);
      const sql = await getSql();
      const ids = (
        await sql.query<{ id: number }>("select id from leads where newsroom_id=$1 order by id", [
          newsroomId,
        ])
      ).map((row) => row.id);
      const result = await commitDraftBatchForAuthenticatedEditor(
        { context, items: ids.map((leadId) => ({ leadId })), runtimeSnapshot },
        { accountRate: false, kick: false },
      );
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.code, "ineligible");
        assert.equal(result.leadId, refused);
      }
      const [{ count }] = await sql.query<{ count: number }>(
        "select count(*)::int count from desk_jobs where newsroom_id=$1",
        [newsroomId],
      );
      assert.equal(Number(count), 0);
    });
  }

  it("hides a foreign lead and leaves no partial job", async () => {
    const accepted = await addLead();
    const foreign = await addLead("new", "public", newsroomId + 1);
    const result = await commitDraftBatchForAuthenticatedEditor(
      { context, items: [{ leadId: accepted }, { leadId: foreign }], runtimeSnapshot },
      { accountRate: false, kick: false },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "not-found");
    const [{ count }] = await (
      await getSql()
    ).query<{ count: number }>("select count(*)::int count from desk_jobs where newsroom_id=$1", [
      newsroomId,
    ]);
    assert.equal(Number(count), 0);
  });

  it("does not spend a rate attempt for a known foreign selection", async () => {
    const foreign = await addLead("new", "public", newsroomId + 1);
    let attempts = 0;
    const result = await commitDraftBatchForAuthenticatedEditor(
      { context, items: [{ leadId: foreign }], runtimeSnapshot },
      {
        assertRate: async () => {
          attempts += 1;
        },
        kick: false,
      },
    );
    assert.equal(result.ok, false);
    assert.equal(attempts, 0);
  });

  it("accepts a later stored supplied scope for Codex", async () => {
    const first = await addLead("new", "public");
    const second = await addLead("new", "supplied");
    const result = await commitDraftBatchForAuthenticatedEditor(
      {
        context,
        items: [{ leadId: first }, { leadId: second }],
        runtimeSnapshot: {
          runtime: "codex-terra",
          modelChoice: "codex-balanced",
          transport: "codex",
          model: "selected-terra",
        },
      },
      { accountRate: false, kick: false },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const sql = await getSql();
    assert.equal(
      Number(
        (await sql.query<{ count: number }>(
          "select count(*)::int count from draft_batches where newsroom_id=$1",
          [newsroomId],
        ))[0].count,
      ),
      1,
    );
    const jobs = await sql.query<{ subject_id: number; research_scope: string }>(
      "select subject_id,research_scope from desk_jobs where newsroom_id=$1 order by subject_id",
      [newsroomId],
    );
    assert.deepEqual(jobs, [
      { subject_id: first, research_scope: "public" },
      { subject_id: second, research_scope: "supplied" },
    ]);
  });

  it("an open job on a later lead rolls back the whole selection", async () => {
    const first = await addLead();
    const busy = await addLead();
    const sql = await getSql();
    const [open] = await sql.query<{ id: number }>(
      "insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage) values($1,$2,'draft',$3,'local-model','editor','public','default','queued','Queued') returning id",
      [context.userId, newsroomId, busy],
    );
    const result = await commitDraftBatchForAuthenticatedEditor(
      { context, items: [{ leadId: first }, { leadId: busy }], runtimeSnapshot },
      { accountRate: false, kick: false },
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "already-running");
      assert.equal(result.leadId, busy);
      assert.equal(result.jobId, open.id);
    }
    const jobs = await sql.query<{ subject_id: number }>(
      "select subject_id from desk_jobs where newsroom_id=$1 order by id",
      [newsroomId],
    );
    assert.deepEqual(jobs, [{ subject_id: busy }]);
  });

  it("rolls back the header and earlier job when a later job insert fails", async () => {
    const first = await addLead();
    const second = await addLead();
    const sql = await getSql();
    await sql.query(
      "alter table desk_jobs add constraint draft_batch_reject_second check(subject_id<>" +
        second +
        ")",
    );
    try {
      await assert.rejects(
        commitDraftBatchForAuthenticatedEditor(
          { context, items: [{ leadId: first }, { leadId: second }], runtimeSnapshot },
          { accountRate: false, kick: false },
        ),
        /draft_batch_reject_second|check constraint/i,
      );
      assert.equal(
        Number(
          (
            await sql.query<{ count: number }>(
              "select count(*)::int count from draft_batches where newsroom_id=$1",
              [newsroomId],
            )
          )[0].count,
        ),
        0,
      );
      assert.equal(
        Number(
          (
            await sql.query<{ count: number }>(
              "select count(*)::int count from desk_jobs where newsroom_id=$1",
              [newsroomId],
            )
          )[0].count,
        ),
        0,
      );
    } finally {
      await sql.query("alter table desk_jobs drop constraint if exists draft_batch_reject_second");
    }
  });

  it("reload returns the exact stored runtime choice and effort", async () => {
    const leadId = await addLead();
    const created = await commitDraftBatchForAuthenticatedEditor(
      {
        context,
        items: [{ leadId }],
        runtimeSnapshot: {
          runtime: "codex-terra",
          modelChoice: "codex-balanced",
          transport: "codex",
          model: "selected-terra",
          modelEffort: "medium",
        },
      },
      { accountRate: false, kick: false },
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const reloaded = await readDraftBatchForAuthenticatedEditor(context, created.batch.id);
    assert.equal(reloaded.ok, true);
    if (!reloaded.ok || !reloaded.batch) return;
    assert.equal(reloaded.batch.runtime.runtime, "codex-terra");
    assert.equal(reloaded.batch.runtime.modelChoice, "codex-balanced");
    assert.equal(reloaded.batch.runtime.modelEffort, "medium");
  });

  it("returns the latest batch after reload and denies a foreign explicit id", async () => {
    const leadId = await addLead();
    const created = await commitDraftBatchForAuthenticatedEditor(
      { context, items: [{ leadId }], runtimeSnapshot },
      { accountRate: false, kick: false },
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const latest = await readDraftBatchForAuthenticatedEditor(context);
    assert.equal(latest.ok, true);
    if (latest.ok) {
      assert.equal(latest.batch?.id, created.batch.id);
      assert.equal(latest.batch?.items[0]?.workbenchHref, "/desk/story/" + leadId);
    }
    const sql = await getSql();
    await sql.query("create table if not exists drafts(id serial primary key,user_id text,newsroom_id integer,lead_id integer,headline text,body text,topic text,integrity_notes text,created_at timestamptz default now())",
    );
    const [batchDraft] = await sql.query<{ id: number }>(
      "insert into drafts(user_id,newsroom_id,lead_id,headline,body,topic,integrity_notes) values($1,$2,$3,'Batch draft','Original','council','incomplete') returning id",
      [context.userId, newsroomId, leadId],
    );
    await sql.query(
      "update desk_jobs set result_json=$1 where newsroom_id=$2 and draft_batch_id=$3",
      [JSON.stringify({ untouched: "retained", version: 1, draftId: batchDraft.id, evidenceCheckIncomplete: true ,
        }), newsroomId, created.batch.id,
      ],
    );
    await sql.query(
      "insert into drafts(user_id,newsroom_id,lead_id,headline,body,topic,integrity_notes) values($1,$2,$3,'Newer manual draft','Edited later','council','')",
      [context.userId, newsroomId, leadId],
    );
    const bound = await readDraftBatchForAuthenticatedEditor(context, created.batch.id);
    assert.equal(bound.ok && bound.batch?.items[0]?.evidenceCheckIncomplete, true);
    assert.equal(bound.ok && bound.batch?.items[0]?.draftId, batchDraft.id);
    assert.deepEqual(
      parseDraftBatchCompletion(JSON.stringify({ version: 1, draftId: 12345, evidenceCheckIncomplete: true, untouched: "retained" ,
        }),
      ),
      { draftId: 12345, evidenceCheckIncomplete: true, reviewRequired: true },
    );
    const foreign = await readDraftBatchForAuthenticatedEditor(
      { userId: "foreign", newsroomId: newsroomId + 1 },
      created.batch.id,
    );
    assert.deepEqual(foreign, {
      ok: false,
      code: "not-found",
      error: "Draft batch not found.",
    });
  });
});

/*
  Unit BS. Reading the batch has to answer the same question the panel asks:
  which of these rows is still work? The state of a lead comes back with the
  job in one read (`batchView`'s left join), so nothing here costs a round trip
  per item.
*/
describe("draft batch item state on read", () => {
  it("reports each item's current lead state and drops the printed one from the panel", async () => {
    const printed = await addLead();
    const open = await addLead();
    const batch = await startBatch([printed, open]);
    const before = await readDraftBatchForAuthenticatedEditor(context, batch.id);
    assert.equal(before.ok, true);
    if (!before.ok || !before.batch) return;
    assert.deepEqual(
      before.batch.items.map((item) => item.leadStatus),
      ["new", "new"],
    );
    assert.equal(visibleDraftBatchItems(before.batch.items).length, 2);

    // The editor prints the first story from its workbench.
    await (await getSql()).query("update leads set status='published' where id=$1", [printed]);

    const after = await readDraftBatchForAuthenticatedEditor(context, batch.id);
    assert.equal(after.ok, true);
    if (!after.ok || !after.batch) return;
    assert.deepEqual(
      after.batch.items.map((item) => item.leadStatus),
      ["published", "new"],
    );
    assert.deepEqual(
      visibleDraftBatchItems(after.batch.items).map((item) => item.leadId),
      [open],
    );
    assert.equal(after.batch.dismissed, false);
  });

  it("keeps held and drafted items in the panel", async () => {
    const held = await addLead();
    const drafted = await addLead();
    const batch = await startBatch([held, drafted]);
    const sql = await getSql();
    await sql.query("update leads set status='held' where id=$1", [held]);
    await sql.query("update leads set status='drafted' where id=$1", [drafted]);
    const read = await readDraftBatchForAuthenticatedEditor(context, batch.id);
    assert.equal(read.ok, true);
    if (!read.ok || !read.batch) return;
    assert.equal(visibleDraftBatchItems(read.batch.items).length, 2);
  });
});

describe("dismissing a batch panel", () => {
  it("puts the batch away server-side, survives a reload, and a second Dismiss is harmless", async () => {
    const batch = await startBatch([await addLead()]);
    assert.deepEqual(await dismissDraftBatchForAuthenticatedEditor(context, batch.id), {
      ok: true,
      batchId: batch.id,
    });
    // The Queue reloads with no batchId -- the "latest" read -- and it is the
    // same dismissed batch, which is what makes the panel stay gone.
    const latest = await readDraftBatchForAuthenticatedEditor(context);
    assert.equal(latest.ok, true);
    if (!latest.ok || !latest.batch) return;
    assert.equal(latest.batch.id, batch.id);
    assert.equal(latest.batch.dismissed, true);
    assert.deepEqual(await dismissDraftBatchForAuthenticatedEditor(context, batch.id), {
      ok: true,
      batchId: batch.id,
    });
  });

  it("shows the next batch this newsroom starts normally", async () => {
    const first = await startBatch([await addLead()]);
    await dismissDraftBatchForAuthenticatedEditor(context, first.id);
    const second = await startBatch([await addLead()]);
    assert.notEqual(second.id, first.id);
    const latest = await readDraftBatchForAuthenticatedEditor(context);
    assert.equal(latest.ok, true);
    if (!latest.ok || !latest.batch) return;
    assert.equal(latest.batch.id, second.id);
    assert.equal(latest.batch.dismissed, false);
  });

  it("refuses a foreign batch, a missing batch and a malformed id", async () => {
    const batch = await startBatch([await addLead()]);
    assert.deepEqual(
      await dismissDraftBatchForAuthenticatedEditor(
        { userId: "foreign", newsroomId: newsroomId + 1 },
        batch.id,
      ),
      { ok: false, code: "not-found", error: "Draft batch not found." },
    );
    assert.deepEqual(await dismissDraftBatchForAuthenticatedEditor(context, 999999), {
      ok: false,
      code: "not-found",
      error: "Draft batch not found.",
    });
    const malformed = await dismissDraftBatchForAuthenticatedEditor(context, 0);
    assert.equal(malformed.ok, false);
    if (!malformed.ok) {
      assert.equal(malformed.code, "invalid-input");
      assert.equal(malformed.error, "Draft batch ID must be a positive integer.");
    }
    // Nothing was dismissed by any of the refusals.
    const read = await readDraftBatchForAuthenticatedEditor(context, batch.id);
    assert.equal(read.ok && read.batch?.dismissed, false);
  });
});
