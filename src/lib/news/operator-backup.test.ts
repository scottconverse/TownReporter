/*
  The operator's backup model: TOWNREPORTER_QWEN_BASE_URL and
  TOWNREPORTER_QWEN_MODEL both set. Every server here is a stub on an ephemeral
  loopback port, so no model is called.
*/
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, afterEach, before, describe, it } from "node:test";

import { grokChat, probeProvider, resolveProvider } from "./ai.ts";
import { chatWithOperatorBackup, planAutomaticFailover } from "./automatic-failover.ts";
import { parseForcedRuntimeSnapshot } from "./forced-runtime.server.ts";
import { opinionModelChoice, opinionRunLadder, OPINION_AUTOMATIC_LADDER } from "./model-choice.ts";
import { automaticLadder, FORCED_FAILOVER_LADDER, operatorBackupModel, storyLadder } from "./provider-registry.ts";
import { validateDailyRuntime } from "./daily-scan.server.ts";
import { runScanChatWithFailover } from "./scan-model-run.ts";
import { resetGeminiCliCache } from "./ai-gemini-cli.server.ts";

const BACKUP_MODEL = "peer/qwen4-35b-a3b-test";
const DEEPSEEK = "deepseek-v4.1-flash:1214-cloud";

type Seen = { model: string; reasoning_effort?: string; max_tokens: number };
let server: Server;
let base = "";
const seen: Seen[] = [];
/** What the stub lists on /models. It reports no load state, like llama-swap. */
let listed = [BACKUP_MODEL];

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: listed.map((id) => ({ id })) }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        seen.push(JSON.parse(raw) as Seen);
        res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "from the backup" } }] }));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1`;
});
after(() => new Promise<void>((done) => server.close(() => done())));

const KEYS = [
  "TOWNREPORTER_STORY_FIRST", "TOWNREPORTER_QWEN", "TOWNREPORTER_QWEN_BASE_URL", "TOWNREPORTER_QWEN_MODEL", "TOWNREPORTER_QWEN_API_KEY",
  "TOWNREPORTER_DEEPSEEK", "TOWNREPORTER_DEEPSEEK_BASE_URL", "TOWNREPORTER_DEEPSEEK_MODEL",
  "TOWNREPORTER_CLAUDE_CODE", "TOWNREPORTER_CODEX", "GEMINI_CLI_PATH", "LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL", "LLM_REASONING_EFFORT", "OPENAI_API_KEY",
];
const saved = new Map(KEYS.map((key) => [key, process.env[key]]));
function setEnv(values: Record<string, string>) {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
}
function backupOn(extra: Record<string, string> = {}) {
  setEnv({ TOWNREPORTER_QWEN_BASE_URL: base, TOWNREPORTER_QWEN_MODEL: BACKUP_MODEL, ...extra });
}
afterEach(() => {
  seen.length = 0;
  listed = [BACKUP_MODEL];
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** A desk's saved local pick: the first-choice model on another server. */
const PIN = { baseUrl: "http://127.0.0.1:9/v1", id: DEEPSEEK };
const DOWN = "DeepSeek is unreachable. Check that it is running.";
/** The story-draft order with no setting. */
const USUAL_STORY_ORDER = ["claude-sonnet", "codex-balanced", "gemini-pro", "gemini-flash", "deepseek-flash", "qwen-local"];
const ready = async (choice: string) => ({ ok: true as const, label: choice, choice: "auto" as const });

describe("operator backup model", () => {
  it("is off unless both variables are set and the rung is not switched off", () => {
    setEnv({ TOWNREPORTER_QWEN_MODEL: BACKUP_MODEL });
    assert.equal(operatorBackupModel(), null);
    setEnv({ TOWNREPORTER_QWEN_BASE_URL: base });
    assert.equal(operatorBackupModel(), null);
    backupOn({ TOWNREPORTER_QWEN: "0" });
    assert.equal(operatorBackupModel(), null);
    backupOn();
    assert.deepEqual(operatorBackupModel(), { baseUrl: base, id: BACKUP_MODEL });
  });

  it("is that server and model even when a caller passes a saved pick", () => {
    backupOn();
    const provider = resolveProvider("qwen-local", PIN, null);
    assert.ok(provider && "baseUrl" in provider);
    assert.equal(provider.baseUrl, base);
    assert.equal(provider.model, BACKUP_MODEL);
  });

  it("is ready when the server lists it, with no load state and no saved-pick read", async () => {
    backupOn();
    const result = await probeProvider("qwen-local", 1, {
      resolveLocalCatalog: async () => ({ servers: [], defaultModel: null }) as never,
    }, "story");
    assert.ok(result.ok, result.ok ? "" : result.error);
    assert.deepEqual(result.localModel, { baseUrl: base, id: BACKUP_MODEL });
  });

  it("is not ready when the server does not list the model", async () => {
    backupOn();
    listed = ["something-else"];
    const result = await probeProvider("qwen-local");
    assert.equal(result.ok, false);
  });

  it("is what Automatic picks when DeepSeek's address does not answer", async () => {
    // Every other model is switched off or missing on purpose.
    backupOn({
      TOWNREPORTER_DEEPSEEK_BASE_URL: "http://127.0.0.1:9/v1", TOWNREPORTER_CODEX: "0",
      TOWNREPORTER_CLAUDE_CODE: "0", GEMINI_CLI_PATH: "no-such-gemini-program",
    });
    resetGeminiCliCache();
    const result = await probeProvider("auto");
    resetGeminiCliCache();
    assert.ok(result.ok, result.ok ? "" : result.error);
    assert.equal(result.choice, "qwen-local");
  });

  it("is called with thinking off and the full output room", async () => {
    backupOn();
    const reply = await grokChat("system", "user", 700, { choice: "qwen-local", localModel: PIN });
    assert.ok(reply.ok, reply.ok ? "" : reply.error);
    assert.equal(seen[0].model, BACKUP_MODEL);
    assert.equal(seen[0].reasoning_effort, "none");
    assert.equal(seen[0].max_tokens, 16_384);
  });
});

describe("failover order with the backup set", () => {
  const plan = (current: string, source: "editor" | "auto" | "scheduled", ladder?: readonly string[]) =>
    planAutomaticFailover({ current, source, error: DOWN, probe: ready, ladder });

  /** Every model is ready except the ones named. */
  const readyBut = (...down: string[]) => async (choice: string) =>
    down.includes(choice) ? { ok: false as const, error: "down" } : ready(choice);

  for (const [name, source, ladder] of [
    ["an editor's DeepSeek pick", "editor", undefined],
    ["an editor's DeepSeek pick on the hand-pick ladder", "editor", FORCED_FAILOVER_LADDER],
    ["DeepSeek on Automatic", "auto", undefined],
    ["DeepSeek on Automatic with the hand-pick ladder", "auto", FORCED_FAILOVER_LADDER],
  ] as const) {
    it(`${name} goes to Codex, and to the backup only when no other model is ready`, async () => {
      backupOn();
      assert.equal((await plan("deepseek-flash", source, ladder))?.next, "codex-balanced");
      const last = await planAutomaticFailover({
        current: "deepseek-flash", source, error: DOWN, ladder, probe: readyBut(...FORCED_FAILOVER_LADDER),
      });
      assert.equal(last?.next, "qwen-local");
    });
  }

  for (const [name, ladder] of [
    ["the usual ladder", undefined],
    ["the hand-pick ladder", FORCED_FAILOVER_LADDER],
    ["the story ladder", "story"],
  ] as const) {
    it(`an editor's failed Claude Sonnet pick on ${name} does not go to the backup while others are ready`, async () => {
      backupOn();
      const order = ladder === "story" ? storyLadder() : ladder;
      const next = (await plan("claude-sonnet", "editor", order))?.next;
      assert.ok(next && next !== "qwen-local" && next !== "claude-sonnet", `went to ${next}`);
      const last = await planAutomaticFailover({
        current: "claude-sonnet", source: "editor", error: DOWN, ladder: order,
        probe: readyBut("deepseek-flash", "codex-balanced", "gemini-pro", "gemini-flash"),
      });
      assert.equal(last?.next, "qwen-local");
    });
  }

  it("does not send an Automatic run on Claude Sonnet to the local model when no list is named", async () => {
    backupOn();
    assert.notEqual((await plan("claude-sonnet", "auto"))?.next, "qwen-local");
    const only = await planAutomaticFailover({
      current: "claude-sonnet", source: "auto", error: DOWN, tried: new Set(["codex-balanced"]),
      probe: async (choice) => (["codex-balanced", "qwen-local"].includes(choice) ? ready(choice) : { ok: false, error: "down" }),
    });
    assert.equal(only?.next, "qwen-local", "a model that already failed is not offered again");
  });

  it("sends an Automatic run that starts on DeepSeek back to the top of the story list, not to the local model", async () => {
    backupOn();
    assert.equal((await plan("deepseek-flash", "auto", storyLadder()))?.next, "claude-sonnet");
  });

  it("asks every other model, DeepSeek too, before the local model takes an editor's pick", async () => {
    backupOn();
    for (const ladder of [undefined, FORCED_FAILOVER_LADDER]) {
      const asked: string[] = [];
      const result = await planAutomaticFailover({
        current: "codex-balanced", source: "editor", error: DOWN, ladder,
        probe: async (choice) => { asked.push(choice); return choice === "qwen-local" ? ready(choice) : { ok: false, error: "down" }; },
      });
      assert.equal(result?.next, "qwen-local");
      assert.deepEqual([...asked].sort(), automaticLadder().filter((id) => id !== "codex-balanced").sort());
      assert.equal(asked.at(-1), "qwen-local");
    }
  });

  it("moves an explicit Local model pick to the backup and nowhere else", async () => {
    backupOn();
    assert.equal(await plan("qwen-local", "editor"), null, "the backup failed too: the story stays on this computer");
    assert.equal((await plan("local-model", "editor"))?.next, "qwen-local");
    const none = await planAutomaticFailover({
      current: "local-model", source: "editor", error: DOWN,
      probe: async (choice) => (choice === "qwen-local" ? { ok: false, error: "down" } : ready(choice)),
    });
    assert.equal(none, null);
  });

  it("writes stories with the operator's model first when asked, and then does not come back to it", async () => {
    backupOn({ TOWNREPORTER_STORY_FIRST: "qwen-local" });
    assert.deepEqual(storyLadder().slice(0, 2), ["qwen-local", "claude-sonnet"]);
    assert.equal(automaticLadder()[0], "deepseek-flash", "scans keep their order");
    assert.equal((await plan("qwen-local", "auto", storyLadder()))?.next, "claude-sonnet");
    assert.equal((await plan("claude-sonnet", "auto", storyLadder()))?.next, "codex-balanced");
    const after = (await plan("deepseek-flash", "auto", storyLadder()))?.next;
    assert.ok(after && after !== "qwen-local", `went to ${after}`);
  });

  it("keeps the usual story order without the setting, or without that model", () => {
    backupOn();
    assert.deepEqual(storyLadder(), USUAL_STORY_ORDER);
    setEnv({ TOWNREPORTER_STORY_FIRST: "qwen-local" });
    assert.deepEqual(storyLadder(), USUAL_STORY_ORDER);
  });

  it("changes nothing when the backup is not set", async () => {
    setEnv({});
    assert.equal(await plan("local-model", "editor"), null);
    assert.equal((await plan("deepseek-flash", "editor", FORCED_FAILOVER_LADDER))?.next, "codex-balanced");
    assert.deepEqual(opinionRunLadder(), OPINION_AUTOMATIC_LADDER);
    assert.equal(opinionModelChoice("qwen-local"), "auto");
  });

  it("joins the end of Opinion's order and reads back as itself", () => {
    backupOn();
    assert.deepEqual(opinionRunLadder(), [...OPINION_AUTOMATIC_LADDER, "qwen-local"]);
    assert.equal(opinionModelChoice("qwen-local"), "qwen-local");
  });

  it("lets a hand-picked run store the backup as its runtime", () => {
    const snapshot = {
      runtime: "qwen-local", modelChoice: "qwen-local", transport: "local",
      localModel: { baseUrl: "http://127.0.0.1:9/v1", id: BACKUP_MODEL },
    };
    setEnv({});
    assert.equal(parseForcedRuntimeSnapshot(snapshot), null);
    backupOn();
    assert.equal(parseForcedRuntimeSnapshot(snapshot)?.modelChoice, "qwen-local");
  });

  for (const [pick, order] of [
    ["deepseek-flash", ["deepseek-flash", ...FORCED_FAILOVER_LADDER, "qwen-local"]],
    ["local-model", ["local-model", "qwen-local"]],
  ] as const) {
    it(`moves a failed scan read from ${pick} to the backup${pick === "local-model" ? " at once" : " after the other models fail"}`, async () => {
      backupOn();
      const asked: string[] = [];
      const reply = await runScanChatWithFailover({
        job: { id: 1, model_choice: pick, model_choice_source: "editor" },
        system: "s", user: "u", maxTokens: 10, timeoutMs: () => 1_000,
        grokChat: async (_s, _u, _m, opts) => {
          asked.push(opts?.choice ?? "");
          return opts?.choice === "qwen-local" ? { ok: true, text: "read" } : { ok: false, error: DOWN };
        },
        probe: ready, setModelChoice: async () => {}, setStage: async () => {},
      });
      assert.ok(reply.ok, JSON.stringify({ asked, reply }));
      assert.deepEqual(asked, order, JSON.stringify(reply));
    });
  }
});

describe("scheduled scans", () => {
  const only = (ok: string) => async (_id: number, runtime: string) => {
    if (runtime !== ok) throw new Error(`${runtime} is unavailable.`);
    return { runtime, modelChoice: runtime, transport: "local", localModel: { baseUrl: base, id: BACKUP_MODEL } };
  };
  for (const pick of ["deepseek-flash", "local-model"] as const) {
    const first = pick === "local-model" ? "before any other model" : "after every other model";
    it(`a saved ${pick} policy moves to the backup ${first}`, async () => {
      backupOn();
      const tried: string[] = [];
      const receipt = await validateDailyRuntime(1, pick, null, (async (id: number, runtime: string) => {
        tried.push(runtime);
        return only("qwen-local")(id, runtime);
      }) as never);
      assert.deepEqual(tried, pick === "local-model"
        ? ["local-model", "qwen-local"]
        : ["deepseek-flash", ...FORCED_FAILOVER_LADDER, "qwen-local"]);
      assert.equal(receipt.resolvedRuntime, "qwen-local");
      assert.equal(receipt.requestedRuntime, pick);
      assert.match(String(receipt.switchNote), /Local model/);
    });
  }

  it("a saved local-model policy still has nowhere to go without the backup", async () => {
    setEnv({});
    await assert.rejects(validateDailyRuntime(1, "local-model", null, only("qwen-local") as never));
  });
});

describe("single-call jobs", () => {
  const ALL = [...FORCED_FAILOVER_LADDER, "qwen-local"];
  const run = async (
    choice: "auto" | "deepseek-flash" | "local-model" | "codex-balanced",
    answer: (asked: string) => string | null,
  ) => {
    const asked: string[] = [];
    const reply = await chatWithOperatorBackup(
      async (_s, _u, _m, opts) => {
        const id = opts?.choice ?? "";
        asked.push(id);
        const error = answer(id);
        return error === null ? { ok: true, text: "read" } : { ok: false, error };
      },
      "s", "u", 10, { choice },
    );
    return { asked, reply };
  };
  const onlyBackupAnswers = (id: string) => (id === "qwen-local" ? null : DOWN);

  for (const choice of ["deepseek-flash", "auto"] as const) {
    it(`reaches the backup last after a technical failure on ${choice}, and says who answered`, async () => {
      backupOn();
      const { asked, reply } = await run(choice, onlyBackupAnswers);
      assert.deepEqual(asked, [...new Set([choice, "deepseek-flash", ...ALL])]);
      assert.ok(reply.ok, JSON.stringify({ asked, reply }));
      assert.equal(reply.answeredBy, "qwen-local");
    });
  }

  it("stops at the first model that answers", async () => {
    backupOn();
    const { asked, reply } = await run("deepseek-flash", (id) => (id === "gemini-pro" ? null : DOWN));
    assert.deepEqual(asked, ["deepseek-flash", "codex-balanced", "gemini-pro"]);
    assert.ok(reply.ok, JSON.stringify({ asked, reply }));
    assert.equal(reply.answeredBy, "gemini-pro");
  });

  it("stops on a refusal from a later model", async () => {
    backupOn();
    const { asked, reply } = await run("deepseek-flash", (id) =>
      id === "gemini-pro" ? "The model declined this request" : DOWN);
    assert.deepEqual(asked, ["deepseek-flash", "codex-balanced", "gemini-pro"]);
    assert.deepEqual(reply, { ok: false, error: DOWN });
  });

  it("moves past a later model that is switched off or fails without a known reason", async () => {
    backupOn();
    const { reply } = await run("deepseek-flash", (id) =>
      id === "codex-balanced" ? "Codex could not complete this draft." : id === "gemini-pro" ? null : DOWN);
    assert.ok(reply.ok);
    assert.equal(reply.answeredBy, "gemini-pro");
  });

  it("gives all the later models together one call's time", async () => {
    backupOn();
    const limits: number[] = [];
    await chatWithOperatorBackup(async (_s, _u, _m, opts) => {
      limits.push(opts?.timeoutMs ?? 0);
      if (limits.length > 1) await new Promise((done) => setTimeout(done, 60));
      return { ok: false, error: DOWN };
    }, "s", "u", 10, { choice: "deepseek-flash", timeoutMs: 100 });
    assert.ok(limits.length < 5, `asked ${limits.length} models`);
    assert.ok(limits.slice(2).every((limit) => limit < 100));
  });

  it("keeps a Local model pick on the backup only", async () => {
    backupOn();
    const { asked, reply } = await run("local-model", onlyBackupAnswers);
    assert.deepEqual(asked, ["local-model", "qwen-local"]);
    assert.ok(reply.ok, JSON.stringify({ asked, reply }));
    assert.equal(reply.answeredBy, "qwen-local");
    assert.deepEqual((await run("local-model", () => DOWN)).asked, ["local-model", "qwen-local"]);
  });

  it("does not for a refusal, another model, or no backup", async () => {
    backupOn();
    assert.equal((await run("deepseek-flash", () => "The model declined this request")).asked.length, 1);
    assert.equal((await run("codex-balanced", () => DOWN)).asked.length, 1);
    setEnv({});
    assert.equal((await run("deepseek-flash", () => DOWN)).asked.length, 1);
  });
});
