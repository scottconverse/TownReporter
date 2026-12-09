/**
 * Unit AA (0.6.64): the daily scan can run on Automatic.
 *
 * Until this unit a scheduled run could not: `DailyScanRuntime` excluded
 * "auto" and Automatic's own rungs, and a scheduled run that failed failed
 * over along `FORCED_FAILOVER_LADDER` (Codex Terra, then Claude Sonnet),
 * never onto the ladder stories walk. This file pins the four behaviours the
 * unit asks for, in the order they matter:
 *
 *   1. an Automatic policy resolves to the first rung, DeepSeek v4.1 Flash 1017;
 *   2. a rung that has to be loaded and is not is SKIPPED, with the reason
 *      recorded, and the ladder moves on to the next ready rung;
 *   3. a run already pinned to a rung fails over mid-run, walking down the
 *      list until a model answers, with the same reason phrase and switch
 *      note a story gets;
 *   4. a policy with no runtime reads as Automatic, the scan policy schema
 *      accepts "auto", and a hand pick keeps today's behaviour (the
 *      Automatic rungs are still not reachable by a stored hand pick).
 *
 * Real models are never called: the HTTP endpoints are stubbed at
 * `globalThis.fetch`, and the last rung of the ladder is the fake Codex CLI
 * (`scripts/fakes/fake-codex-cli.mjs`), exactly as ai.test.ts does it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { probeProvider } from "./ai.ts";
import { validateDailyRuntime } from "./daily-scan.server.ts";
import { cleanDailyScanPolicyInput, dailyScanRuntime } from "./daily-scan.ts";
import { validateForcedRuntime } from "./forced-runtime.server.ts";
import { runScanChatWithFailover } from "./scan-model-run.ts";
import { resetLocalCatalogCacheForTests } from "./local-models.ts";

async function withEnvAsync<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>) {
  const prev: Record<string, string | undefined> = {};
  const keys = [
    "LLM_API_KEY",
    "LLM_BASE_URL",
    "LLM_MODEL",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_EFFORT",
    "TOWNREPORTER_CLAUDE_CODE",
    "TOWNREPORTER_CODEX",
    "TOWNREPORTER_LOCAL",
    "CLAUDE_CLI_PATH",
    "TOWNREPORTER_DEEPSEEK",
    "TOWNREPORTER_QWEN",
    "TOWNREPORTER_DEEPSEEK_BASE_URL",
    "TOWNREPORTER_QWEN_BASE_URL",
    "TOWNREPORTER_DEEPSEEK_MODEL",
    "TOWNREPORTER_QWEN_MODEL",
    "CODEX_CLI_PATH",
    "FAKE_CODEX_SIGNED_IN",
    // The local catalog walk is part of test 3's second half; an ambient
    // "0" in the shell would silently empty it.
    "TOWNREPORTER_LOCAL_DISCOVERY",
  ];
  for (const k of keys) prev[k] = process.env[k];
  for (const k of keys) delete process.env[k];
  for (const [k, v] of Object.entries(vars)) {
    if (v !== undefined) process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

/** No keys, no local CLI: every provider but the one under test is a failure. */
const BARE = { TOWNREPORTER_CLAUDE_CODE: "0" };

/**
 * The Codex rung's own stand-in, so "the ladder reached Codex Terra" can be
 * told apart from "this test started a real agent CLI on the machine".
 */
const FAKE_CODEX = fileURLToPath(
  new URL("../../../scripts/fakes/fake-codex-cli.mjs", import.meta.url),
);

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** The exact shape `discoverLocalModels` reads from LM Studio. */
const LM_STUDIO_CATALOG = {
  servers: [
    {
      kind: "lmstudio",
      baseUrl: "http://127.0.0.1:1234/v1",
      reachable: true,
      models: [
        { id: "halo/qwen3.6-35b-a3b", label: "Qwen 3.6 35B", loaded: true }],
    },
  ],
};

/**
 * Answer only the URLs this test knows; every other local port refuses to
 * connect, which is what a machine with nothing listening does.
 */
function stubFetch(respond: (url: string) => Response | null) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const response = respond(url);
    if (!response) throw new TypeError(`fetch failed: ${url}`);
    return response;
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

describe("daily scan on Automatic", () => {
  it("resolves an Automatic policy to DeepSeek v4.1 Flash 1017, the ladder's first rung", async () => {
    await withEnvAsync(
      {
        ...BARE,
        TOWNREPORTER_DEEPSEEK_BASE_URL: "http://127.0.0.1:11434/v1",
        CODEX_CLI_PATH: FAKE_CODEX,
      },
      async () => {
        const restore = stubFetch((url) =>
          url === "http://127.0.0.1:11434/v1/models"
            ? json({ data: [{ id: "deepseek-v4.1-flash:1017-cloud" }] })
            : null,
        );
        try {
          const receipt = await validateDailyRuntime(1, "auto", null);
          assert.equal(receipt.requestedRuntime, "auto");
          // Automatic has no single effort of its own: no pick is recorded as
          // requested, and the run record below shows what the rung really ran at.
          assert.equal(receipt.requestedEffort, null);
          assert.equal(receipt.resolvedRuntime, "deepseek-flash");
          assert.equal(receipt.modelChoice, "deepseek-flash");
          assert.equal(receipt.transport, "local");
          // The rung's endpoint, not LLM_BASE_URL: this is what lets the run
          // actually reach DeepSeek on the Ollama port.
          assert.deepEqual(receipt.localModel, {
            baseUrl: "http://127.0.0.1:11434/v1",
            id: "deepseek-v4.1-flash:1017-cloud",
          });
          // DeepSeek's own effort default is thinking off ("none"), which is
          // the effort the run record shows as resolved (G25-EF-1, rule 24).
          assert.equal(receipt.modelEffort, "none");
          assert.equal(receipt.switchReason, null);
          assert.equal(receipt.switchNote, null);
        } finally {
          restore();
        }
      },
    );
  });

  it("skips a rung that is not loaded, records why, and lands on Codex Sol 6.1 (balanced)", async () => {
    await withEnvAsync(
      {
        ...BARE,
        TOWNREPORTER_DEEPSEEK: "0",
        CODEX_CLI_PATH: FAKE_CODEX,
        FAKE_CODEX_SIGNED_IN: "1",
      },
      async () => {
        const { resolveAutomaticForcedRuntime } = (await import(
          "./forced-runtime.server.ts"
        )) as unknown as {
          resolveAutomaticForcedRuntime?: (
            newsroomId: number,
            effort?: null,
            deps?: { probe?: (rung: string) => Promise<unknown> },
          ) => Promise<{ modelChoice: string; transport: string; skippedRungs?: string[] }>;
        };
        assert.equal(typeof resolveAutomaticForcedRuntime, "function");
        const notLoaded = {
          servers: [
            {
              kind: "lmstudio",
              baseUrl: "http://127.0.0.1:1234/v1",
              reachable: true,
              models: [
                { id: "halo/qwen3.6-35b-a3b", label: "Qwen 3.6 35B", loaded: false }],
            },
          ],
        };
        const restore = stubFetch(() => null);
        const probed: string[] = [];
        try {
          const snapshot = await resolveAutomaticForcedRuntime!(1, null, {
            probe: async (rung: string) => {
              probed.push(rung);
              return probeProvider(
                rung,
                1,
                { resolveLocalCatalog: async () => notLoaded } as never,
                "forced",
              );
            },
          });
          assert.deepEqual(probed, ["deepseek-flash", "qwen-local", "codex-balanced"]);
          assert.equal(snapshot.modelChoice, "codex-balanced");
          assert.equal(snapshot.transport, "codex");
          /*
            0.6.69 (Unit AL item 4): the rung names no model of its own, so the
            skip says the rung's own words -- nothing loaded in LM Studio -- not
            a model id. The catalog above still lists the model as downloaded
            (`loaded: false`), which is exactly the case that has to skip.
          */
          assert.deepEqual(snapshot.skippedRungs, [
            "Local model skipped: nothing loaded in LM Studio",
          ]);
        } finally {
          restore();
        }
      },
    );
  });

  it("moves one rung mid-run on a usage limit and records the switch", async () => {
    resetLocalCatalogCacheForTests();
    await withEnvAsync(
      {
        ...BARE,
        TOWNREPORTER_DEEPSEEK_BASE_URL: "http://127.0.0.1:11434/v1",
        // A rung is enabled by its own base URL or by a discovery probe, and a
        // test process has no discovery cache -- the same reason ai.test.ts
        // names the Qwen endpoint whenever its rung is the one under test.
        TOWNREPORTER_QWEN_BASE_URL: "http://127.0.0.1:1234/v1",
        CODEX_CLI_PATH: FAKE_CODEX,
      },
      async () => {
        const restore = stubFetch((url) => {
          if (url === "http://127.0.0.1:1234/api/v0/models")
            return json({
              data: [{ id: "halo/qwen3.6-35b-a3b", state: "loaded", type: "llm" }],
            });
          if (url === "http://127.0.0.1:1234/v1/models")
            return json({ data: [{ id: "halo/qwen3.6-35b-a3b" }] });
          return null;
        });
        try {
          const calls: string[] = [];
          /*
            A holder rather than two `let`s: both are written from inside the
            `onSwitch` callback below, which control-flow analysis cannot see,
            so a `let` initialised to null would still read as null here and
            `assert.ok` would narrow it to `never`. Property reads carry the
            declared type instead.
          */
          const seen: {
            receipt?: {
              previousChoice: string;
              nextChoice: string;
              previousLabel: string;
              nextLabel: string;
              nextEffort: unknown;
              reason: string;
              switchReason: string;
              switchNote: string;
            };
            resolved?: Awaited<ReturnType<typeof validateForcedRuntime>>;
          } = {};
          const reply = await runScanChatWithFailover({
            job: { id: 7, model_choice: "deepseek-flash", model_choice_source: "scheduled" },
            newsroomId: 1,
            system: "You are the desk.",
            user: "Read the sources.",
            maxTokens: 100,
            timeoutMs: () => 1000,
            grokChat: (async (
              _system: string,
              _user: string,
              _maxTokens: number,
              options: { choice?: string } | undefined,
            ) => {
              calls.push(String(options?.choice));
              return options?.choice === "deepseek-flash"
                ? { ok: false, error: "DeepSeek v4.1 Flash 1017 is rate limited (429)." }
                : { ok: true, text: '{"claims":[]}' };
            }) as never,
            probe: (choice) =>
              probeProvider(
                choice,
                1,
                { resolveLocalCatalog: async () => LM_STUDIO_CATALOG } as never,
                "scan",
              ),
            setModelChoice: async () => {},
            setStage: async () => {},
            // The first half of the real `runDailyScanWork` closure: the hop
            // names a rung, and the desk re-validates it into the snapshot the
            // stored reservation and run record are written from. The DB
            // persist itself is not exercised here (it needs a live PGlite
            // schema and belongs to the browser walk).
            onSwitch: async (next) => {
              seen.receipt = next as unknown as typeof seen.receipt;
              seen.resolved = await validateForcedRuntime(
                1,
                next.nextChoice as never,
                next.nextEffort,
                { automaticRung: true },
              );
            },
          });
          assert.deepEqual(calls, ["deepseek-flash", "qwen-local"]);
          const receipt = seen.receipt;
          assert.ok(receipt);
          assert.equal(receipt.previousChoice, "deepseek-flash");
          assert.equal(receipt.previousLabel, "DeepSeek v4.1 Flash 1017");
          assert.equal(receipt.nextChoice, "qwen-local");
          /*
            The probe is the real one here, so the label is the one it reports
            for a rung that picks at call time: the picked model by name (0.6.69,
            Unit AL item 4). The switch note therefore names the model that will
            actually be asked, not just the rung.
          */
          assert.equal(receipt.nextLabel, "Local model (halo/qwen3.6-35b-a3b)");
          assert.equal(receipt.reason, "quota");
          assert.match(
            receipt.switchNote,
            /moved to Local model \(halo\/qwen3\.6-35b-a3b\) because DeepSeek v4.1 Flash 1017 reached its usage limit/i,
          );
          const resolved = seen.resolved;
          assert.ok(resolved);
          assert.equal(resolved.modelChoice, "qwen-local");
          assert.equal(resolved.transport, "local");
          assert.deepEqual(resolved.localModel, {
            baseUrl: "http://127.0.0.1:1234/v1",
            id: "halo/qwen3.6-35b-a3b",
          });
          assert.equal(reply.ok, true);
        } finally {
          restore();
          resetLocalCatalogCacheForTests();
        }
      },
    );
  });

  it("does not pass the DeepSeek preflight on a missing Claude program", async () => {
    /*
      Dec 8 2026: the preflight asked the Ollama endpoint, got 200, and let the
      run start on deepseek-flash -- whose call actually runs inside the Claude
      CLI, whose binary had been deleted the day before. The preflight must
      check the transport the call will really use.
    */
    const { resetClaudeCliCache } = await import("./ai-claude-code.server.ts");
    await withEnvAsync(
      {
        CLAUDE_CLI_PATH: "C:\\definitely\\missing\\claude.exe",
        TOWNREPORTER_DEEPSEEK_BASE_URL: "http://127.0.0.1:11434/v1",
      },
      async () => {
        resetClaudeCliCache();
        // The endpoint is healthy; only the program is gone. That is the Dec 8
        // shape: Ollama answered 200 and the preflight still has to refuse.
        const restore = stubFetch((url) =>
          url === "http://127.0.0.1:11434/v1/models"
            ? json({ data: [{ id: "deepseek-v4.1-flash:1017-cloud" }] })
            : null,
        );
        try {
          const probe = await probeProvider("deepseek-flash", 1, undefined, "forced");
          assert.equal(probe.ok, false);
          assert.match(String(probe.error), /Claude Code CLI not found/i);
        } finally {
          restore();
          resetClaudeCliCache();
        }
      },
    );
  });

  it("Dec 8: a Local model whose Claude program is gone resolves to Codex Sol and is called unavailable", async () => {
    const missing =
      "Claude Code CLI not found. Install it (npm i -g @anthropic-ai/claude-code) and sign in with `claude`, set CLAUDE_CLI_PATH to its binary, or set ANTHROPIC_API_KEY instead.";
    const calls: string[] = [];
    const fakeValidate = async (_newsroomId: number, runtime: string) => {
      calls.push(runtime);
      if (runtime === "codex-balanced") {
        return {
          runtime: "codex-balanced",
          modelChoice: "codex-balanced",
          transport: "codex" as const,
          model: "gpt-5.2-codex",
        };
      }
      throw new Error(missing);
    };
    const receipt = await validateDailyRuntime(1, "local-model", null, fakeValidate as never);
    assert.equal(receipt.requestedRuntime, "local-model");
    assert.equal(receipt.resolvedRuntime, "codex-balanced");
    // The missing program is "unavailable", never "sign-in lapsed".
    assert.match(String(receipt.switchReason), /Local model was unavailable/i);
    assert.doesNotMatch(String(receipt.switchReason), /sign-in|signed out|log ?in/i);
    // Automatic's internal rungs are never a hand pick's destination.
    assert.equal(calls.includes("deepseek-flash"), false);
  });

  it("Dec 8: a run whose first models lose the Claude program walks down to Codex Sol and files leads", async () => {
    /*
      A single hop was the bug: the run moved to the next rung, that rung failed
      on the same missing program, and the batch stopped with Codex -- signed in
      the whole time -- never tried. Every model in the list that fails
      technically moves the unfinished read on.
    */
    resetLocalCatalogCacheForTests();
    const missing =
      "Claude Code CLI not found. Install it (npm i -g @anthropic-ai/claude-code) and sign in with `claude`, set CLAUDE_CLI_PATH to its binary, or set ANTHROPIC_API_KEY instead.";
    await withEnvAsync({ ...BARE }, async () => {
      const calls: string[] = [];
      const switched: string[] = [];
      const reply = await runScanChatWithFailover({
        job: { id: 9, model_choice: "deepseek-flash", model_choice_source: "scheduled" },
        newsroomId: 1,
        system: "You are the desk.",
        user: "Read the sources.",
        maxTokens: 100,
        timeoutMs: () => 1000,
        grokChat: (async (
          _system: string,
          _user: string,
          _maxTokens: number,
          options: { choice?: string } | undefined,
        ) => {
          calls.push(String(options?.choice));
          return options?.choice === "codex-balanced"
            ? { ok: true, text: '{"leads":[]}' }
            : { ok: false, error: missing };
        }) as never,
        probe: (async (choice: string) =>
          choice === "claude-sonnet"
            ? { ok: false, error: "Claude Code CLI not found." }
            : { ok: true, label: choice }) as never,
        setModelChoice: async () => {},
        setStage: async () => {},
        onSwitch: async (receipt) => { switched.push(receipt.switchReason); },
      });
      assert.equal(reply.ok, true);
      assert.equal(reply.text, '{"leads":[]}');
      // deepseek -> Local model -> Codex Sol, three models tried, leads filed.
      assert.deepEqual(calls, ["deepseek-flash", "qwen-local", "codex-balanced"]);
      assert.equal(switched.length, 2);
      assert.match(switched[0], /was unavailable/i);
    });
    resetLocalCatalogCacheForTests();
  });

  it("reads a policy with no runtime as Automatic, and leaves a hand pick alone", async () => {
    // The read path `readDailyScanPolicy` uses for a newsroom with no row yet
    // (`dailyScanRuntime(p?.runtime)`), and the fallback for anything stored
    // that this build no longer offers.
    assert.equal(dailyScanRuntime(undefined), "auto");
    assert.equal(dailyScanRuntime(null), "auto");
    assert.equal(dailyScanRuntime("auto"), "auto");
    assert.equal(dailyScanRuntime("grok-oauth"), "auto");
    // A stored hand pick is NOT rewritten: the legacy names keep their own
    // meanings, so an existing policy keeps the model it names.
    assert.equal(dailyScanRuntime("local"), "local-model");
    assert.equal(dailyScanRuntime("codex-terra"), "codex-balanced");
    assert.equal(dailyScanRuntime("claude-frontier"), "claude-frontier");
    assert.equal(dailyScanRuntime("custom:gemini"), "custom:gemini");

    const base = {
      enabled: true,
      localTime: "06:00",
      sourceCap: 1,
      selectedSourceIds: [],
      expectedRevision: 0,
    };
    const automatic = cleanDailyScanPolicyInput({ ...base, runtime: "auto" });
    assert.equal(automatic.runtime, "auto");
    assert.equal(automatic.invalidError, undefined);
    // DeepSeek is both a named runtime and Automatic's first rung.
    assert.equal(cleanDailyScanPolicyInput({ ...base, runtime: "deepseek-flash" }).invalidError,
      undefined,
    );

    /*
      The hand pick's own failover is unchanged: it walks
      FORCED_FAILOVER_LADDER. `fakeValidate` would happily accept
      "deepseek-flash", so resolving to Codex Terra proves the rung was never
      a candidate -- exactly today's behaviour, kept on purpose.
    */
    const calls: string[] = [];
    const fakeValidate = async (
      _newsroomId: number,
      runtime: string,
      _effort?: unknown) => {
      calls.push(runtime);
      if (runtime === "codex-balanced")
        return {
          runtime: "codex-balanced",
          modelChoice: "codex-balanced",
          transport: "codex" as const,
          model: "gpt-5.2-codex",
        };
      if (runtime === "deepseek-flash")
        return {
          runtime: "deepseek-flash",
          modelChoice: "deepseek-flash",
          transport: "local" as const,
        };
      throw new Error(`${runtime} is unavailable`);
    };
    const kept = await validateDailyRuntime(1, "claude-sonnet", "max", fakeValidate as never);
    assert.equal(kept.requestedRuntime, "claude-sonnet");
    assert.equal(kept.resolvedRuntime, "codex-balanced");
    assert.equal(calls.includes("deepseek-flash"), false);
  });
});
