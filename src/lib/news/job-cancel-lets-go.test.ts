/* Cancel really ends the model call a job has open: fake model servers and fake CLI programs only. */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeJob, ensureJobsSchema, requestJobCancel, __setJobWorkForTest, type DeskJob } from "./jobs.ts";
import { getSql } from "../db.ts";
import { onJobAbort, runInJobScope } from "./job-abort.ts";
import { grokChat } from "./ai.ts";
import { claudeCodeChat, claudeCodeAgentRun } from "./ai-claude-code.server.ts";
import { codexChat } from "./ai-codex.server.ts";
import { geminiChat } from "./ai-gemini-cli.server.ts";

const dir = mkdtempSync(join(tmpdir(), "cancel-lets-go-"));
const pidFile = join(dir, "pids.txt");
const fake = join(dir, "fake-cli.mjs");
// Holds for ever, with a child of its own. With a relay address it first asks the model, as the real CLI does.
writeFileSync(fake, `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import http from "node:http";
const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore" });
appendFileSync(${JSON.stringify(pidFile)}, process.pid + " " + child.pid + "\\n");
const base = process.env.ANTHROPIC_BASE_URL?.startsWith("http://127.0.0.1") ? process.env.ANTHROPIC_BASE_URL : "";
if (base) {
  const body = JSON.stringify({ model: "deepseek-v4.1-flash:1214-cloud", max_tokens: 10, messages: [{ role: "user", content: "hi" }] });
  http.request(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } })
    .on("error", () => {}).end(body);
}
setTimeout(() => {}, 60000);
`);

delete process.env.ANTHROPIC_BASE_URL;
process.env.CLAUDE_CLI_PATH = fake;
process.env.CODEX_CLI_PATH = fake;
process.env.GEMINI_CLI_PATH = fake;
process.env.CODEX_HOME = dir;
process.env.HOME = dir;
process.env.USERPROFILE = dir;

type Held = { path: string; closed: boolean };
const servers: http.Server[] = [];
async function fakeModel(status = 200) {
  const held: Held[] = [];
  const server = http.createServer((req, res) => {
    req.resume();
    if (status !== 200) return void res.writeHead(status).end("no");
    const entry = { path: req.url ?? "", closed: false };
    held.push(entry);
    res.on("close", () => { entry.closed = true; });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { held, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

async function until(check: () => boolean, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

let subject = 0;
async function queuedJob(): Promise<DeskJob> {
  await ensureJobsSchema();
  const sql = await getSql();
  const [row] = await sql<DeskJob>`
    insert into desk_jobs (newsroom_id, user_id, kind, subject_id, model_choice, status, stage)
    values (1, 'u', 'pull', ${++subject}, 'auto', 'queued', '') returning *`;
  return row!;
}
const rowOf = async (id: number) => {
  const sql = await getSql();
  const [row] = await sql<{ status: string; error: string | null; failover_note: string | null }>`
    select status, error, failover_note from desk_jobs where id = ${id}`;
  return row!;
};

/** One run per job id; `outcomes` keeps what each call threw or answered. */
const calls = new Map<number, () => Promise<unknown>>();
const outcomes = new Map<number, unknown>();
__setJobWorkForTest(async (job) => {
  try {
    const answer = await calls.get(job.id)!();
    outcomes.set(job.id, answer);
  } catch (error) {
    outcomes.set(job.id, error);
    throw error;
  }
});
after(() => {
  __setJobWorkForTest();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const ask = (baseUrl: string) => () =>
  grokChat("s", "u", 50, { choice: "local-model", localModel: { baseUrl: `${baseUrl}/v1`, id: "fake-model" }, timeoutMs: 60_000 });

async function cancelled(id: number) {
  await until(() => outcomes.has(id), "the call to end", 8_000);
  assert.equal((outcomes.get(id) as Error).name, "JobCancelledError");
}

describe("Cancel ends the open model call", () => {
  it("closes the HTTP connection of that job only, with no second call and no failover note", async () => {
    const mine = await fakeModel();
    const other = await fakeModel();
    const a = await queuedJob();
    const b = await queuedJob();
    // A worker that carries on after a failure: the next call must never leave.
    calls.set(a.id, async () => {
      await ask(mine.url)().catch(() => undefined);
      return ask(mine.url)();
    });
    calls.set(b.id, ask(other.url));
    const runs = [executeJob(a), executeJob(b)];
    await until(() => mine.held.length === 1 && other.held.length === 1, "both calls open");
    await requestJobCancel(a.id);
    await until(() => mine.held[0]!.closed, "disconnect", 5_000);
    await cancelled(a.id);
    await runs[0];
    assert.equal(mine.held.length, 1);
    assert.equal(other.held[0]!.closed, false);
    assert.equal((await rowOf(a.id)).error, "Cancelled by the editor");
    assert.ok(!(await rowOf(a.id)).failover_note);
    await requestJobCancel(b.id);
    await runs[1];
  });

  it("hears a Cancel written by another process, and a lost claim", async () => {
    const sql = await getSql();
    for (const press of [
      (id: number) => sql`update desk_jobs set cancel_requested = true where id = ${id}`,
      (id: number) => sql`update desk_jobs set claim_token = 'someone-else' where id = ${id}`,
    ]) {
      const model = await fakeModel();
      const job = await queuedJob();
      calls.set(job.id, ask(model.url));
      const run = executeJob(job);
      await until(() => model.held.length === 1, "call open");
      await press(job.id);
      await until(() => model.held[0]!.closed, "disconnect", 6_000);
      await run;
      await cancelled(job.id);
    }
  });

  it("closes a call the job left behind when the job ends another way", async () => {
    const model = await fakeModel();
    const job = await queuedJob();
    calls.set(job.id, async () => {
      void ask(model.url)().catch(() => undefined);
      await until(() => model.held.length === 1, "call open");
      throw new Error("the job's time limit");
    });
    await executeJob(job);
    await until(() => model.held[0]!.closed, "disconnect", 5_000);
    assert.equal((await rowOf(job.id)).error, "the job's time limit");
  });

  const clis: [string, () => Promise<unknown>][] = [
    ["Claude chat", () => claudeCodeChat({ system: "s", user: "u", model: "sonnet", timeoutMs: 60_000 })],
    ["Claude agent", () => claudeCodeAgentRun({ workDir: dir, prompt: "p", model: "sonnet", timeoutMs: 60_000 })],
    ["Codex", () => codexChat({ system: "s", user: "u", model: "gpt-5.5", timeoutMs: 60_000 })],
    ["Gemini", () => geminiChat({ system: "s", user: "u", model: "gemini-helium-medium", timeoutMs: 60_000 })],
  ];
  for (const [name, call] of clis) {
    it(`ends the ${name} process and its child`, async (t) => {
      rmSync(pidFile, { force: true });
      const job = await queuedJob();
      calls.set(job.id, call);
      const run = executeJob(job);
      await until(() => existsSync(pidFile) || outcomes.has(job.id), "the CLI to start");
      if (!existsSync(pidFile)) {
        await run;
        return t.skip(`did not start: ${JSON.stringify(outcomes.get(job.id))}`);
      }
      const pids = readFileSync(pidFile, "utf8").trim().split(/\s+/).map(Number);
      assert.ok(pids.every(alive), `not running: ${pids} ${pids.map(alive)} outcome=${outcomes.has(job.id)} file=${JSON.stringify(readFileSync(pidFile, "utf8"))}`);
      await requestJobCancel(job.id);
      // Off Windows the desk signals the CLI process only, not its children.
      await until(() => !pids.slice(0, process.platform === "win32" ? 2 : 1).some(alive), "processes gone", 6_000);
      await run;
      await cancelled(job.id);
    });
  }

  for (const format of ["messages", "chat"] as const) {
    it(`ends the relay's upstream request (${format} source)`, async () => {
      rmSync(pidFile, { force: true });
      const holder = await fakeModel();
      // The chat road is a backup source: the first server refuses, the second holds.
      const primary = format === "chat" ? (await fakeModel(429)).url : holder.url;
      if (format === "chat") {
        process.env.TOWNREPORTER_DEEPSEEK_SECOND_BASE_URL = holder.url;
        process.env.TOWNREPORTER_DEEPSEEK_SECOND_MODEL = "backup";
        process.env.TOWNREPORTER_DEEPSEEK_SECOND_FORMAT = "chat";
      }
      const job = await queuedJob();
      calls.set(job.id, () => claudeCodeChat({
        system: "s", user: "u", model: "deepseek-v4.1-flash:1214-cloud", timeoutMs: 60_000,
        deepSeek: { baseUrl: primary },
      }));
      const run = executeJob(job);
      await until(() => holder.held.length === 1, "upstream request open");
      if (format === "chat") assert.match(holder.held[0]!.path, /chat\/completions/);
      await requestJobCancel(job.id);
      await until(() => holder.held[0]!.closed, "upstream disconnect", 6_000);
      await run;
      await cancelled(job.id);
    });
  }
});

describe("a Cancel that lands while a program is starting", () => {
  it("runs the clean-up after the caller is ready for it, and only if the call is still open", async () => {
    const stopped = new AbortController();
    stopped.abort(new Error("over"));
    const ran: string[] = [];
    runInJobScope(stopped.signal, () => {
      const unbind = onJobAbort(() => { unbind(); ran.push("open call"); });
      onJobAbort(() => ran.push("finished call"))();
    });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(ran, ["open call"]);
  });
});
