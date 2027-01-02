import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createServer, type ViteDevServer } from "vite";
import type { DeskJob } from "./jobs.ts";
import type { ReportedDraftResult } from "./desk-model-run.ts";
import type { EffectiveProviderChoice } from "./ai.ts";
import { automaticLadder } from "./provider-registry.ts";

/** The rung after DeepSeek on Automatic's ladder. */
const NEXT = automaticLadder()[1]!;
let vite: ViteDevServer;
let getSql: typeof import("../db.ts").getSql;
let ensureJobsSchema: typeof import("./jobs.ts").ensureJobsSchema;
let performDraftWork: typeof import("./desk.ts").performDraftWork;
let ensureStoryDocuments: typeof import("./story-documents.server.ts").ensureStoryDocuments;
let readStoryDocuments: typeof import("./story-documents.server.ts").readStoryDocuments;
let modelChoiceLabel: typeof import("./model-choice.ts").modelChoiceLabel;
let withClaimedLeadDraftCheckpointLock: typeof import("./draft-order.server.ts").withClaimedLeadDraftCheckpointLock;
let withClaimedLeadDraftLock: typeof import("./draft-order.server.ts").withClaimedLeadDraftLock;
/** The machine's own values, put back when the file finishes. */
let previousClaudeCliPath: string | undefined;
let previousDataRoot: string | undefined;
/** A temp data root for this file's runs, removed when the file finishes. */
let dataRoot = "";

before(async () => {
  /*
    Seal this file from a real Claude Code agent and from the worktree. A news
    lead on a Claude pick runs the report-local-news skill first (D234); with no
    CLI the skill cannot start, and the four-pass writer finishes the draft on the
    same pick -- the path this file checks. `claudeCliCandidates()` returns ONLY
    `CLAUDE_CLI_PATH` when it is set, so a missing path makes "not found" certain.
    The skill's folders go to a temp data root, not the worktree's .townreporter-data.
  */
  previousClaudeCliPath = process.env.CLAUDE_CLI_PATH;
  process.env.CLAUDE_CLI_PATH = join(tmpdir(),`tr-no-claude-cli-${process.pid}-${Date.now().toString(36)}`,"claude.exe");
  previousDataRoot = process.env.TOWNREPORTER_DATA_ROOT;
  dataRoot = mkdtempSync(join(tmpdir(),"tr-draft-checkpoint-data-"));
  process.env.TOWNREPORTER_DATA_ROOT = dataRoot;
  vite=await createServer({configFile:false,cacheDir:join(tmpdir(),`townreporter-draft-checkpoint-${process.pid}`),server:{middlewareMode:true,hmr:{port:0}},resolve:{alias:{"@":join(process.cwd(),"src")}}});
  ({getSql}=await vite.ssrLoadModule("/src/lib/db.ts"));
  ({ensureJobsSchema}=await vite.ssrLoadModule("/src/lib/news/jobs.ts"));
  ({performDraftWork}=await vite.ssrLoadModule("/src/lib/news/desk.ts"));
  ({ensureStoryDocuments,readStoryDocuments}=await vite.ssrLoadModule("/src/lib/news/story-documents.server.ts"));
  ({withClaimedLeadDraftCheckpointLock,withClaimedLeadDraftLock}=await vite.ssrLoadModule("/src/lib/news/draft-order.server.ts"));
  ({modelChoiceLabel}=await vite.ssrLoadModule("/src/lib/news/model-choice.ts"));
  // Clear the memoized CLI lookup on the module instance the app code imports.
  const cli=await vite.ssrLoadModule("/src/lib/news/ai-claude-code.server.ts");
  cli.resetClaudeCliCache();
});
after(async()=>{
  await vite?.close();
  if(previousClaudeCliPath===undefined) delete process.env.CLAUDE_CLI_PATH; else process.env.CLAUDE_CLI_PATH=previousClaudeCliPath;
  if(previousDataRoot===undefined) delete process.env.TOWNREPORTER_DATA_ROOT; else process.env.TOWNREPORTER_DATA_ROOT=previousDataRoot;
  if(dataRoot) rmSync(dataRoot,{recursive:true,force:true});
});

test("persists a writer checkpoint without completing the job when later reporting fails", async()=>{
  await ensureJobsSchema();
  const sql=await getSql(), room=88401, user="checkpoint-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Checkpoint room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Checkpoint lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  await sql.query("insert into drafts(user_id,newsroom_id,lead_id,headline,dek,body,topic,source_urls) values($1,$2,$3,'Earlier saved draft','','Original saved data','council','[]')",[user,room,lead.id]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'local-model','editor','public','default','running','Writing','checkpoint-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"public",lane:"default",status:"running",stage:"Writing",claim_token:"checkpoint-claim"} as DeskJob;
  await assert.rejects(performDraftWork(job,{setJobStage:async()=>{},reportAndDraft:async(_input,deps)=>{
    await deps!.onWriterDraft?.({headline:"Saved writer",dek:"Saved dek",body:"Expensive writer output",topic:"council",source_urls:["https://records.example/item"],integrity_notes:"Prior warning",form:"brief",found:null,unanswered:[],claims:[],reporting_trail:[],captures:[{url:"https://records.example/item",title:"Record",version_id:44,capture_event_id:55}]});
    return {error:"Later gate failed"};
  }}),/Later gate failed/);
  const drafts=await sql.query<{headline:string;body:string;model_body:string|null;provenance_json:string;integrity_notes:string;research_json:string}>("select headline,body,model_body,provenance_json,integrity_notes,research_json from drafts where newsroom_id=$1 and lead_id=$2 order by id",[room,lead.id]);
  assert.equal(drafts.length,2);
  assert.equal(drafts[0].body,"Original saved data");
  assert.equal(drafts[1].body,"Expensive writer output");
  // 0119: the writer's checkpoint row records the model's own body beside it, so
  // the editor's later save on this row can be told apart from what the model wrote.
  assert.equal(drafts[1].model_body,"Expensive writer output");
  assert.deepEqual(JSON.parse(drafts[1].provenance_json),[{url:"https://records.example/item",title:"Record",version_id:44,capture_event_id:55,role:"followed",organization:"records.example"}]);
  assert.match(drafts[1].integrity_notes,/Prior warning/);
  assert.match(drafts[1].integrity_notes,/Evidence reconciliation not completed/);
  assert.deepEqual(JSON.parse(drafts[1].research_json).writerCheckpoint,{version:1,jobId:job.id,evidenceCheckIncomplete:true});
  const [storedJob]=await sql.query<{status:string;result_json:string}>("select status,result_json from desk_jobs where id=$1",[job.id]);
  assert.equal(storedJob.status,"running");
  assert.equal(JSON.parse(storedJob.result_json).checkpointDraftId>0,true);
  const [storedLead]=await sql.query<{status:string}>("select status from leads where id=$1",[lead.id]);
  assert.equal(storedLead.status,"new");
  await sql.query("update desk_jobs set claim_token='replacement' where id=$1",[job.id]);
  await assert.rejects(withClaimedLeadDraftCheckpointLock(job,lead.id,async()=>assert.fail("stale lease entered checkpoint write")),/lease was lost/i);
  await sql.query("update desk_jobs set claim_token='checkpoint-claim' where id=$1",[job.id]);
  await sql.query("delete from newsroom_members where newsroom_id=$1 and user_id=$2",[room,user]);
  await assert.rejects(withClaimedLeadDraftCheckpointLock(job,lead.id,async()=>assert.fail("withdrawn editor entered checkpoint write")),/permission was withdrawn/i);
});

test("document reading retries only the failed chunk and keeps completed chunks", async () => {
  await ensureJobsSchema();
  const sql = await getSql(), room = 88404, user = "document-failover-editor";
  await ensureStoryDocuments(sql);
  await sql.query("insert into newsrooms(id,name) values($1,'Document failover room') on conflict(id) do nothing", [room]);
  const [lead] = await sql.query<{ id: number }>(
    "insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Packet lead','Uploaded packet','council','new','[]','',1,'{}') returning id",
    [user, room],
  );
  // Exactly two model-sized chunks: one completes on the requested provider,
  // then only the second chunk is retried after the technical switch.
  const text = `${"First completed section. ".repeat(850)}${"Second failed section. ".repeat(850)}`;
  await sql.query(
    "insert into story_documents(id,newsroom_id,user_id,lead_id,filename,mime,original) values($1,$2,$3,$4,'packet.txt','text/plain',$5)",
    [`checkpoint-${Date.now()}`, room, user, lead.id, Buffer.from(text)],
  );
  const calls: Array<{ choice: string; marker: string }> = [];
  const switches: string[] = [];
  const evidence = await readStoryDocuments(
    room,
    lead.id,
    "deepseek-flash",
    "Read the packet",
    async () => undefined,
    [],
    user,
    true,
    undefined,
    {
      modelEffort: "none",
      source: "auto",
      /* Start on DeepSeek so the failed second evidence call advances to
         the next rung, preserving the completed first evidence slice. */
      probe: async (choice) => ({
        ok: true,
        label: modelChoiceLabel(choice),
        choice: choice as EffectiveProviderChoice,
      }),
      chat: async (_system, prompt, _tokens, opts) => {
        const choice = String(opts?.choice);
        const marker = prompt.includes("Characters 1-24000") ? "first" : "second";
        calls.push({ choice, marker });
        if (choice === "deepseek-flash" && marker === "second") {
          return { ok: false as const, error: "DeepSeek request timed out after 150s, 0 bytes out" };
        }
        return { ok: true as const, text: `${marker} evidence from ${choice}` };
      },
      onSwitch: async ({ nextChoice }) => { switches.push(nextChoice); },
    },
  );
  assert.deepEqual(calls, [
    { choice: "deepseek-flash", marker: "first" },
    { choice: "deepseek-flash", marker: "second" },
    { choice: NEXT, marker: "second" },
  ]);
  assert.deepEqual(switches, [NEXT]);
  assert.match(evidence, /first evidence from deepseek-flash/);
  assert.match(evidence, new RegExp(`second evidence from ${NEXT}`));
});
test("Story retries only the failed writer call and keeps completed research", async (t) => {
  const interval = globalThis.setInterval;
  t.mock.method(globalThis, "setInterval", (callback: () => void, delay: number) => interval(callback, delay === 12_000 ? 5 : delay));
  await ensureJobsSchema();
  const sql = await getSql(), room = 88405, user = "writer-call-failover-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Writer failover room') on conflict(id) do nothing", [room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')", [user, room]);
  const [lead] = await sql.query<{ id: number }>(
    "insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Writer failover lead','Why','council','new','[]','',1,'{}') returning id",
    [user, room],
  );
  const [jobRow] = await sql.query<{ id: number }>(
    "insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token,result_json) values($1,$2,'draft',$3,'codex-balanced','editor','supplied','default','running','Writing','writer-failover-claim',$4) returning id",
    [user, room, lead.id, JSON.stringify({ modelEffort: "low" })],
  );
  const job = {
    id: jobRow.id, user_id: user, newsroom_id: room, kind: "draft", subject_id: lead.id,
    model_choice: "codex-balanced", model_choice_source: "editor", research_scope: "supplied",
    lane: "default", status: "running", stage: "Writing", claim_token: "writer-failover-claim",
    result_json: JSON.stringify({ modelEffort: "low" }),
  } as DeskJob;
  let reportCalls = 0;
  let upstreamResearchCalls = 0;
  const providerCalls: Array<{ choice: unknown; effort: unknown }> = [];

  await performDraftWork(job, {
    readStoryDocuments: async () => "",
    reportAndDraft: async (_input, deps) => {
      reportCalls += 1;
      upstreamResearchCalls += 1;
      const written = await deps!.chat?.("writer system", "assembled research packet", 2200);
      assert.equal(written?.ok, true);
      return {
        headline: "Writer failover lead", dek: "", body: "The completed research packet was reused.",
        topic: "council", source_urls: [], integrity_notes: "", memory_entities: [], form: "news",
        provenance: [], found_note: "", findings: [], unanswered: [], claims: [], research_memo: {},
      } as unknown as ReportedDraftResult;
    },
    chat: async (_system, _user, _tokens, opts) => {
      providerCalls.push({ choice: opts?.choice, effort: opts?.reasoningEffort });
      if (providerCalls.length === 2) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        const [progress] = await sql.query<{ step_text: string }>("select step_text from desk_jobs where id=$1", [job.id]);
        assert.match(progress.step_text, /Waiting on Gemini Neon \(Pro plan\)/);
      }
      return providerCalls.length === 1
        ? { ok: false as const, error: "Codex request timed out after 150s, 0 bytes out" }
        : { ok: true as const, text: "writer result" };
    },
    probe: async (choice) => ({
      ok: true,
      label: modelChoiceLabel(choice),
      choice: choice as EffectiveProviderChoice,
    }),
    setJobStage: async () => undefined,
    setJobModelChoice: async (_id, choice) => { job.model_choice = choice; },
    setJobFailoverNote: async () => undefined,
  });

  assert.equal(reportCalls, 1, "the reporting pipeline must not restart");
  assert.equal(upstreamResearchCalls, 1, "completed ingestion/search/report gathering must be reused");
  /*
    Gemini Neon is the rung after balanced Codex. This explicit Codex choice moves forward without repeating
    completed research; the selected low effort follows the unfinished
    writer call.
  */
  assert.deepEqual(providerCalls, [
    { choice: "codex-balanced", effort: "low" },
    { choice: "gemini-pro", effort: "low" },
  ]);
});

/*
  D269: the Claude CLI road reports "Claude Code error (429): ..." with no
  model in it. The saved note must still name the rung that failed, or the
  editor reads a switch away from nobody. The CI failover walk asserts it.
*/
test("the saved failover note names the rung a Claude CLI error came from", async () => {
  await ensureJobsSchema();
  const sql = await getSql(), room = 88407, user = "hop-label-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Hop label room') on conflict(id) do nothing", [room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor') on conflict do nothing", [user, room]);
  const [lead] = await sql.query<{ id: number }>(
    "insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Hop label lead','Why','council','new','[]','',1,'{}') returning id",
    [user, room],
  );
  const [jobRow] = await sql.query<{ id: number }>(
    "insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token,result_json) values($1,$2,'draft',$3,'deepseek-flash','editor','supplied','default','running','Writing','hop-label-claim',$4) returning id",
    [user, room, lead.id, JSON.stringify({ modelEffort: "low" })],
  );
  const job = {
    id: jobRow.id, user_id: user, newsroom_id: room, kind: "draft", subject_id: lead.id,
    model_choice: "deepseek-flash", model_choice_source: "editor", research_scope: "supplied",
    lane: "default", status: "running", stage: "Writing", claim_token: "hop-label-claim",
    result_json: JSON.stringify({ modelEffort: "low" }),
  } as DeskJob;
  const notes: string[] = [];
  const providerCalls: string[] = [];
  const claudeCliError =
    "Claude Code error (429): Rate limit reached for deepseek-v4.1-flash:1214-cloud on tokens per minute (TPM).";

  await performDraftWork(job, {
    readStoryDocuments: async () => "",
    // The DeepSeek pick would run the news skill writer; the stub ends without
    // a story so the four-pass writer (and its chat hop) is the one exercised.
    newsWriterRun: async () => ({ ok: true, exitCode: 0, timedOut: false, durationMs: 5, lastText: "" }),
    reportAndDraft: async (_input, deps) => {
      const written = await deps!.chat?.("writer system", "assembled research packet", 2200);
      assert.equal(written?.ok, true);
      return {
        headline: "Hop label lead", dek: "", body: "The next rung wrote this.", topic: "council",
        source_urls: [], integrity_notes: "", memory_entities: [], form: "news",
        provenance: [], found_note: "", findings: [], unanswered: [], claims: [], research_memo: {},
      } as unknown as ReportedDraftResult;
    },
    chat: async (_system, _user, _tokens, opts) => {
      providerCalls.push(String(opts?.choice));
      return providerCalls.length === 1
        ? { ok: false as const, error: claudeCliError }
        : { ok: true as const, text: "writer result" };
    },
    probe: async (choice) => choice === "deepseek-flash" || choice === "codex-balanced"
      ? { ok: true, label: modelChoiceLabel(choice), choice: choice as EffectiveProviderChoice }
      : { ok: false as const, error: "Qwen is not loaded" },
    setJobStage: async () => undefined,
    setJobModelRuntime: async () => undefined,
    setJobFailoverNote: async (_id, note) => { notes.push(note); },
  });

  assert.equal(providerCalls.length, 2, "one hop to the ready rung");
  const note = notes.find((n) => n.includes("Claude Code error (429)")) ?? "";
  assert.ok(
    note.includes(`${modelChoiceLabel("deepseek-flash")}: Claude Code error (429)`),
    `the note must name the rung the error came from, got: ${note}`,
  );
  assert.ok(
    note.endsWith(`-> ${modelChoiceLabel("codex-balanced")}`),
    `the note must name the next rung, got: ${note}`,
  );
});

test("a later writer checkpoint cannot supersede an intervening editor draft",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88402,user="checkpoint-race-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Checkpoint race room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Race lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'local-model','editor','public','default','running','Writing','race-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"public",lane:"default",status:"running",stage:"Writing",claim_token:"race-claim"} as DeskJob;
  const checkpoint={headline:"Writer one",dek:"",body:"Writer one body",topic:"council",source_urls:[],integrity_notes:"",form:"brief",found:null,unanswered:[],claims:[],reporting_trail:[],captures:[]};
  await assert.rejects(performDraftWork(job,{setJobStage:async()=>{},reportAndDraft:async(_input,deps)=>{
    await deps!.onWriterDraft?.(checkpoint);
    await sql.query("insert into drafts(user_id,newsroom_id,lead_id,headline,dek,body,topic,source_urls) values($1,$2,$3,'Editor saved','','Editor newer body','council','[]')",[user,room,lead.id]);
    await deps!.onWriterDraft?.({...checkpoint,headline:"Writer two",body:"Writer two body"});
    return {error:"unreachable"};
  }}),/draft changed/i);
  const rows=await sql.query<{headline:string}>("select headline from drafts where newsroom_id=$1 and lead_id=$2 order by id",[room,lead.id]);
  assert.deepEqual(rows.map(row=>row.headline),["Writer one","Editor saved"]);
});

/*
  0.6.67. A writer checkpoint is a revision, not a scratch pad: it INSERTs a
  row, and it used to take the model's headline unconditionally. So a redraft
  after an editor had rewritten the headline replaced it -- and, because the
  checkpoint row then became the newest one, the finished draft's own
  keep-the-editor's-headline rule read the model's words off it and agreed with
  the model. The rule has to hold on the checkpoint write too.
*/
test("a writer checkpoint keeps a headline the editor wrote",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88406,user="checkpoint-headline-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Checkpoint headline room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Headline lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  await sql.query("insert into drafts(user_id,newsroom_id,lead_id,headline,dek,body,topic,source_urls,model_headline,headline_source) values($1,$2,$3,'The editor''s line','','Editor body','council','[]','The scan''s line','editor')",[user,room,lead.id]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'local-model','editor','public','default','running','Writing','headline-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"public",lane:"default",status:"running",stage:"Writing",claim_token:"headline-claim"} as DeskJob;
  await assert.rejects(performDraftWork(job,{setJobStage:async()=>{},reportAndDraft:async(_input,deps)=>{
    await deps!.onWriterDraft?.({headline:"The model's rewrite",dek:"",body:"Writer body",topic:"council",source_urls:[],integrity_notes:"",form:"brief",found:null,unanswered:[],claims:[],reporting_trail:[],captures:[]});
    return {error:"Later gate failed"};
  }}),/Later gate failed/);
  const rows=await sql.query<{headline:string;model_headline:string;headline_source:string}>("select headline,model_headline,headline_source from drafts where newsroom_id=$1 and lead_id=$2 order by id",[room,lead.id]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].headline_source,"editor");
  assert.equal(rows[1].headline,"The editor's line","the checkpoint must not replace the editor's headline");
  assert.equal(rows[1].model_headline,"The model's rewrite","and must still file what the model wrote");
  assert.equal(rows[1].headline_source,"editor","so the finished draft knows the headline is the editor's");
  await sql.query("delete from newsroom_members where newsroom_id=$1 and user_id=$2",[room,user]);
});

test("the atomic final-draft commit exposes a review-required terminal stage",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88403,user="review-stage-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Review stage room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Review stage lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  const receipt=JSON.stringify({version:2,finalDraftId:501,draftId:501,quality:{version:1,citationStatus:"repaired",evidenceCheckIncomplete:false,nameCheckComplete:false,namesVerified:false,reviewRequired:true,reviewReasons:["name-check-incomplete"]}});
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token,result_json) values($1,$2,'draft',$3,'local-model','editor','supplied','default','running','Checking names','review-stage-claim',$4) returning id",[user,room,lead.id,receipt]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"supplied",lane:"default",status:"running",stage:"Checking names",claim_token:"review-stage-claim"} as DeskJob;
  await withClaimedLeadDraftLock(job,lead.id,async()=>undefined);
  const [stored]=await sql.query<{status:string;stage:string}>("select status,stage from desk_jobs where id=$1",[job.id]);
  assert.deepEqual(stored,{status:"completed",stage:"Draft saved — review required"});
});

/*
  TUB-2 (D263). A run that wrote a checkpoint and then finished successfully
  used to leave TWO rows: the checkpoint INSERT and the final INSERT. The
  Drafts page shows only the newest, so the stale copy was invisible, but the
  table collected one per run. The final write now updates this run's own
  checkpoint row in place when it is still the newest row.
*/
const goodResult = (body: string) =>
  ({headline:"TUB-2 lead",dek:"",body,topic:"council",source_urls:[],integrity_notes:"",memory_entities:[],form:"news",provenance:[],found_note:"",findings:[],unanswered:[],claims:[],research_memo:{}} as unknown as ReportedDraftResult);

const successDeps = (job: DeskJob, extra: Partial<Parameters<typeof performDraftWork>[1]>): Parameters<typeof performDraftWork>[1] => ({
  readStoryDocuments:async()=>"",
  chat:async()=>({ok:true as const,text:"writer result"}),
  probe:async(choice)=>({ok:true,label:modelChoiceLabel(choice),choice:choice as EffectiveProviderChoice}),
  setJobStage:async()=>undefined,
  setJobModelChoice:async(_id:number,choice:string)=>{job.model_choice=choice;},
  setJobFailoverNote:async()=>undefined,
  ...extra,
});

test("a successful run with a writer checkpoint leaves one draft row, the checkpoint updated in place",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88410,user="tub2-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'TUB-2 room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'TUB-2 lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  await sql.query("insert into drafts(user_id,newsroom_id,lead_id,headline,dek,body,topic,source_urls) values($1,$2,$3,'Earlier saved draft','','Original saved data','council','[]')",[user,room,lead.id]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'local-model','editor','public','default','running','Writing','tub2-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"public",lane:"default",status:"running",stage:"Writing",claim_token:"tub2-claim"} as DeskJob;
  await performDraftWork(job,successDeps(job,{reportAndDraft:async(_input,deps)=>{
    await deps!.onWriterDraft?.({headline:"Checkpoint headline",dek:"",body:"Checkpoint body",topic:"council",source_urls:[],integrity_notes:"Prior warning",form:"brief",found:null,unanswered:[],claims:[],reporting_trail:[],captures:[]});
    return goodResult("The writer's finished body");
  }}));
  const rows=await sql.query<{id:number;body:string;integrity_notes:string;research_json:string;created_at:string;updated_at:string}>("select id,body,integrity_notes,research_json,created_at,updated_at from drafts where newsroom_id=$1 and lead_id=$2 order by id",[room,lead.id]);
  assert.equal(rows.length,2,"the seed row plus one row for the run, not one per write");
  const final=rows[1];
  assert.equal(final.body,"The writer's finished body","the row holds the finished body, not the checkpoint body");
  assert.doesNotMatch(final.integrity_notes??"",/Evidence reconciliation not completed/);
  assert.equal(JSON.parse(final.research_json).writerCheckpoint,undefined);
  assert.ok(new Date(final.updated_at).getTime()>=new Date(final.created_at).getTime());
  const [stored]=await sql.query<{result_json:string}>("select result_json from desk_jobs where id=$1",[job.id]);
  const receipt=JSON.parse(stored.result_json);
  assert.ok(receipt.checkpointDraftId>0);
  assert.equal(receipt.draftId,receipt.checkpointDraftId,"one run, one row: the receipt's two ids are the same row");
  assert.equal(final.id,receipt.checkpointDraftId);
});

test("an editor save after the checkpoint still wins and the run refuses to overwrite it",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88411,user="tub2-race-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'TUB-2 race room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'TUB-2 race lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'local-model','editor','public','default','running','Writing','tub2-race-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"public",lane:"default",status:"running",stage:"Writing",claim_token:"tub2-race-claim"} as DeskJob;
  await assert.rejects(performDraftWork(job,successDeps(job,{reportAndDraft:async(_input,deps)=>{
    await deps!.onWriterDraft?.({headline:"Checkpoint headline",dek:"",body:"Checkpoint body",topic:"council",source_urls:[],integrity_notes:"",form:"brief",found:null,unanswered:[],claims:[],reporting_trail:[],captures:[]});
    // The editor opens the checkpoint row and saves her own words on it.
    await sql.query("update drafts set body='The editor''s rewrite',updated_at=now() where newsroom_id=$1 and lead_id=$2",[room,lead.id]);
    return goodResult("The writer's finished body");
  }})),/draft changed/i);
  const rows=await sql.query<{body:string}>("select body from drafts where newsroom_id=$1 and lead_id=$2 order by id",[room,lead.id]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].body,"The editor's rewrite","the editor's own save is never overwritten");
});

test("a successful run with no writer checkpoint inserts one new row",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88412,user="tub2-nocheckpoint-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'TUB-2 no checkpoint room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'TUB-2 no checkpoint lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  await sql.query("insert into drafts(user_id,newsroom_id,lead_id,headline,dek,body,topic,source_urls) values($1,$2,$3,'Earlier saved draft','','Original saved data','council','[]')",[user,room,lead.id]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'local-model','editor','public','default','running','Writing','tub2-nocheckpoint-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"local-model",model_choice_source:"editor",research_scope:"public",lane:"default",status:"running",stage:"Writing",claim_token:"tub2-nocheckpoint-claim"} as DeskJob;
  await performDraftWork(job,successDeps(job,{reportAndDraft:async()=>goodResult("The writer's finished body")}));
  const rows=await sql.query<{id:number;body:string}>("select id,body from drafts where newsroom_id=$1 and lead_id=$2 order by id",[room,lead.id]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].body,"Original saved data");
  assert.equal(rows[1].body,"The writer's finished body");
});

test("the draft receipt records the model the runner reported as actualModelId",async()=>{
  await ensureJobsSchema();
  const sql=await getSql(),room=88407,user="served-model-editor";
  await sql.query("insert into newsrooms(id,name) values($1,'Served model room') on conflict(id) do nothing",[room]);
  await sql.query("insert into newsroom_members(user_id,newsroom_id,role) values($1,$2,'editor')",[user,room]);
  const [lead]=await sql.query<{id:number}>("insert into leads(user_id,newsroom_id,headline,why,topic,status,source_urls,evidence,newsworthiness,notes_json) values($1,$2,'Served model lead','Why','council','new','[]','',1,'{}') returning id",[user,room]);
  const [jobRow]=await sql.query<{id:number}>("insert into desk_jobs(user_id,newsroom_id,kind,subject_id,model_choice,model_choice_source,research_scope,lane,status,stage,claim_token) values($1,$2,'draft',$3,'claude-frontier','editor','supplied','default','running','Writing','served-model-claim') returning id",[user,room,lead.id]);
  const job={id:jobRow.id,user_id:user,newsroom_id:room,kind:"draft",subject_id:lead.id,model_choice:"claude-frontier",model_choice_source:"editor",research_scope:"supplied",lane:"default",status:"running",stage:"Writing",claim_token:"served-model-claim"} as DeskJob;
  await performDraftWork(job,{
    readStoryDocuments:async()=>"",
    reportAndDraft:async(_input,deps)=>{
      const written=await deps!.chat?.("writer system","assembled research packet",2200);
      assert.equal(written?.ok,true);
      return {headline:"Served model lead",dek:"",body:"The runner reported the model it ran.",topic:"council",source_urls:[],integrity_notes:"",memory_entities:[],form:"news",provenance:[],found_note:"",findings:[],unanswered:[],claims:[],research_memo:{}} as unknown as ReportedDraftResult;
    },
    chat:async()=>({ok:true as const,text:"writer result",meta:{provider:"claude-code",model:"claude-opus-5-6",durationMs:1,timedOut:false}}),
    probe:async(choice)=>({ok:true,label:modelChoiceLabel(choice),choice:choice as EffectiveProviderChoice}),
    setJobStage:async()=>undefined,
    setJobModelChoice:async(_id,choice)=>{job.model_choice=choice;},
    setJobFailoverNote:async()=>undefined,
  });
  const [stored]=await sql.query<{status:string;result_json:string}>("select status,result_json from desk_jobs where id=$1",[job.id]);
  assert.equal(stored.status,"completed");
  assert.equal(JSON.parse(stored.result_json).actualModelId,"claude-opus-5-6");
});
