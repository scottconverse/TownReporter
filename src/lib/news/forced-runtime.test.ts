import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getSql } from "../db.ts";
import { resetLocalCatalogCacheForTests } from "./local-models.ts";
import { productionOcr } from "./ocr.ts";
import { singleRenderedPdfFixture } from "./pdf-test-fixture.ts";
import {
  forcedOcrOptions,
  parseForcedRuntimeSnapshot,
  runForcedChat,
  validateForcedRuntime,
  type ForcedRuntimeSnapshot,
} from "./forced-runtime.server.ts";
import { ensureProviderSettingsSchema } from "./provider-settings.ts";

const claude = {
  runtime: "claude-cli",
  modelChoice: "claude-sonnet",
  transport: "claude-code",
  model: "selected-claude",
} as const satisfies ForcedRuntimeSnapshot;

describe("forced runtime snapshots", () => {
  it("runs named DeepSeek on its own endpoint and provider transport", async () => {
    const snapshot = {
      runtime: "deepseek-flash",
      modelChoice: "deepseek-flash",
      transport: "local",
      localModel: { baseUrl: "http://127.0.0.1:11434/v1", id: "deepseek-v4.1-flash:cloud" },
      modelEffort: "high",
    } as const;
    // A snapshot saved with a High pick parses and runs at High: an effort the
    // editor picked by hand wins (G25-EF-1, rule 24).
    assert.deepEqual(parseForcedRuntimeSnapshot(snapshot), snapshot);
    let received: unknown;
    const result = await runForcedChat(snapshot, "system", "user", 100, undefined, {
      claude: async () => assert.fail("DeepSeek must use its own transport"),
      codex: async () => assert.fail("DeepSeek must use its own transport"),
      local: async (_system, _user, _tokens, options) => {
        received = options;
        return "deepseek response";
      },
    });
    assert.equal(result, "deepseek response");
    assert.equal((received as { choice: string }).choice, "deepseek-flash");
    assert.deepEqual((received as { localModel: unknown }).localModel, snapshot.localModel);
    assert.equal((received as { reasoningEffort: string }).reasoningEffort, "high");
    const {resolveProvider}=await import("./ai.ts");
    const {providerEntry,providerEndpoint}=await import("./provider-registry.ts");
    const pinned={baseUrl:"http://127.0.0.1:11999/v1",id:"pinned-deepseek"};
    const provider=resolveProvider("deepseek-flash",pinned,pinned.id);
    assert.equal(provider?.kind,"openai");
    if (provider?.kind !== "openai") assert.fail("DeepSeek must keep its own compatible transport");
    // G23-ENG-6 / G24-FO-1: a Local pin never replaces the cloud DeepSeek
    // rung's endpoint, even when its model id matches the rung's.
    const entry=providerEntry("deepseek-flash");
    if (!entry) assert.fail("deepseek-flash must be in the registry");
    assert.equal(provider.baseUrl,providerEndpoint(entry));
    assert.notEqual(provider.baseUrl,pinned.baseUrl);
    assert.equal(provider.model,pinned.id);
  });
  it("keeps DeepSeek on its own server when the Local model pick is passed along", async () => {
    const {resolveProvider}=await import("./ai.ts");
    const {providerEntry,providerEndpoint,providerModel}=await import("./provider-registry.ts");
    // Callers pass the newsroom's "Local model" pick on every call (report.ts).
    // It is not DeepSeek's model, so it must not carry DeepSeek's call.
    const provider=resolveProvider("deepseek-flash",{baseUrl:"http://127.0.0.1:1234/v1",id:"flint"});
    assert.equal(provider?.kind,"openai");
    if (provider?.kind !== "openai") assert.fail("DeepSeek must keep its own compatible transport");
    const entry=providerEntry("deepseek-flash");
    if (!entry) assert.fail("deepseek-flash must be in the registry");
    assert.notEqual(provider.model,"flint");
    assert.equal(provider.model,providerModel(entry));
    assert.equal(provider.baseUrl,providerEndpoint(entry));
  });
  it("keeps qwen-local on the pinned model even when its env override names another", async () => {
    const previous = process.env.TOWNREPORTER_QWEN_MODEL;
    process.env.TOWNREPORTER_QWEN_MODEL = "env-qwen";
    try {
      const {resolveProvider}=await import("./ai.ts");
      // The "Local model" rung picks its model at call time, so a pin it is
      // given IS the model to call; the env variable only fills the slot when
      // no pin was resolved.
      const pinned={baseUrl:"http://127.0.0.1:1234/v1",id:"pinned-qwen"};
      const provider=resolveProvider("qwen-local",pinned);
      assert.equal(provider?.kind,"openai");
      if (provider?.kind !== "openai") assert.fail("qwen-local must resolve to a compatible transport");
      assert.equal(provider.model,"pinned-qwen");
      assert.equal(provider.baseUrl,pinned.baseUrl);
    } finally {
      if (previous === undefined) delete process.env.TOWNREPORTER_QWEN_MODEL;
      else process.env.TOWNREPORTER_QWEN_MODEL = previous;
    }
  });
  it("rejects a runtime paired with another provider choice", () => {
    assert.equal(parseForcedRuntimeSnapshot({ ...claude, modelChoice: "codex-balanced" }), null);
  });

  for (const malformed of [
    { runtime: "claude-cli", modelChoice: "claude-sonnet", transport: "claude-code" },
    { runtime: "local", modelChoice: "local-model", transport: "local" },
    { ...claude, transport: "codex" },
  ]) {
    it("refuses malformed snapshots before an adapter call", async () => {
      let calls = 0;
      await assert.rejects(
        runForcedChat(malformed as ForcedRuntimeSnapshot, "system", "user", 100, undefined, {
          claude: async () => {
            calls += 1;
            return { ok: true, text: "wrong" };
          },
          codex: async () => {
            calls += 1;
            return { ok: true, text: "wrong" };
          },
          local: async () => {
            calls += 1;
            return { ok: true, text: "wrong" };
          },
        }),
        /snapshot is invalid/,
      );
      assert.equal(calls, 0);
    });
  }

  it("ignores legacy noTools on forced Claude Code calls", async () => {
    let received: unknown;
    const result = await runForcedChat(
      claude,
      "system",
      "user",
      100,
      { noTools: true },
      {
        claude: async (input) => {
          received = input;
          return { ok: true as const, text: "done" };
        },
        codex: async () => {
          throw new Error("wrong transport");
        },
        local: async () => {
          throw new Error("wrong transport");
        },
      },
    );
    assert.equal(result.ok, true);
    assert.equal((received as { noTools?: boolean }).noTools, undefined);
  });

  // A run saved under an older model runs the newest of its family (owner,
  // Jan 1 2027); one newer than this process has heard of is left alone.
  for (const [modelChoice, transport, saved, model] of [
    ["codex-astra", "codex", "gpt-6-astra", "gpt-6.3-astra"],
    ["codex-frontier", "codex", "gpt-6.1-sol", "gpt-6.2-sol"],
    ["codex-balanced", "codex", "gpt-6.1-terra", "gpt-6.2-sol"],
    ["codex-luna", "codex", "gpt-5.6-luna", "gpt-6-luna"],
    ["claude-fable", "claude-code", "claude-fable-5-2", "claude-fable-5-2"],
    ["claude-frontier", "claude-code", "claude-opus-5-5", "claude-opus-5-6"],
    ["claude-sonnet", "claude-code", "claude-sonnet-5-5", "claude-sonnet-5-6"],
    ["claude-haiku", "claude-code", "claude-haiku-6", "claude-haiku-6"],
  ] as const) {
    it(`runs a saved ${modelChoice} snapshot on ${model}`, async () => {
      const snapshot = {
        runtime: modelChoice,
        modelChoice,
        transport,
        model: saved,
      } as const satisfies ForcedRuntimeSnapshot;
      assert.deepEqual(parseForcedRuntimeSnapshot(snapshot), { ...snapshot, model });
      const calls: Array<{ transport: string; model: string }> = [];
      await runForcedChat(snapshot, "system", "user", 100, undefined, {
        claude: async (input) => {
          calls.push({ transport: "claude-code", model: input.model });
          return { ok: true };
        },
        codex: async (input) => {
          calls.push({ transport: "codex", model: input.model });
          return { ok: true };
        },
        local: async () => {
          throw new Error("named cloud models must not use Local model");
        },
      });
      assert.deepEqual(calls, [{ transport, model }]);
    });
  }

  it("uses forced Claude Code OCR when a metered Anthropic key is present", async () => {
    const previous = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "must-not-be-used";
    const calls: string[] = [];
    try {
      const result = await productionOcr(
        singleRenderedPdfFixture(),
        forcedOcrOptions(claude, undefined, {
          anthropic: async () => {
            calls.push("anthropic");
            return "wrong";
          },
          "claude-code": async () => {
            calls.push("claude-code");
            return "Recorded passage";
          },
        }),
      );
      assert.deepEqual(calls, ["claude-code"]);
      assert.match(result.text, /Recorded passage/);
    } finally {
      if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = previous;
    }
  });

  it("keeps saved Custom AI credentials out of the batch snapshot and resolves them at call time", async () => {
    const snapshot = {
      runtime: "custom:11111111-1111-4111-8111-111111111111",
      modelChoice: "custom:11111111-1111-4111-8111-111111111111",
      transport: "custom",
      model: "gemini-2.5-flash",
      newsroomId: 42,
      label: "Gemini",
    } as const satisfies ForcedRuntimeSnapshot;
    assert.deepEqual(parseForcedRuntimeSnapshot(snapshot), snapshot);
    assert.doesNotMatch(JSON.stringify(snapshot), /api.?key|secret|base.?url/i);
    let received: unknown;
    const result = await runForcedChat(snapshot, "system", "user", 100, undefined, {
      claude: async () => { throw new Error("wrong transport"); },
      codex: async () => { throw new Error("wrong transport"); },
      local: async () => { throw new Error("wrong transport"); },
      custom: async (_system, _user, _maxTokens, options) => {
        received = options;
        return { ok: true as const, text: "done" };
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(received, {
      choice: snapshot.modelChoice,
      newsroomId: 42,
      model: "gemini-2.5-flash",
    });
    assert.deepEqual(forcedOcrOptions(snapshot), {
      provider: snapshot.modelChoice,
      newsroomId: "42",
      localModel: undefined,
      forcedPlan: undefined,
      beforeModelCall: undefined,
      adapters: undefined,
    });
  });

  /*
    GR-C removed Grok (xAI), so a batch row stored by an older build can still
    hold this snapshot -- and it must be REFUSED, not run. Before this change
    the row resolved the SuperGrok OAuth transport; there is no such transport
    now, and the honest answer is "this build cannot run it" rather than a
    silent switch to something else.
  */
  it("refuses a stored SuperGrok batch snapshot, which this build no longer has a transport for", () => {
    const snapshot = {
      runtime: "grok-oauth",
      modelChoice: "grok-oauth",
      transport: "xai-oauth",
      model: "grok-4.6",
      newsroomId: 42,
    };
    assert.equal(parseForcedRuntimeSnapshot(snapshot), null);
    // The credentials this record used to carry stay out of any snapshot the
    // reader hands back, and out of the row it was written from.
    assert.doesNotMatch(JSON.stringify(snapshot), /access.?token|refresh.?token|secret/i);
  });

  it("preflights the exact saved Forced model and preserves the legacy LM Studio choice", async () => {
    const newsroomId = 9063;
    const globalBase = "http://127.0.0.1:1234/v1";
    const scopedBase = "http://127.0.0.1:11434/v1";
    const legacyModel = "legacy-lmstudio-model";
    const forcedModel = "deepseek-v4.1-flash:cloud";
    const sql = await getSql();
    await ensureProviderSettingsSchema();
    await sql.query(
      "insert into newsrooms(id,name) values($1,'Forced scoped preflight test') on conflict(id) do nothing",
      [newsroomId],
    );
    await sql.query(
      "insert into provider_settings(newsroom_id,provider_id,local_model_base_url,local_model_id) values($1,'local-model',$2,$3) on conflict(newsroom_id,provider_id) do update set local_model_base_url=excluded.local_model_base_url,local_model_id=excluded.local_model_id",
      [newsroomId, globalBase, legacyModel],
    );
    await sql.query(
      "insert into newsroom_local_model_choices(newsroom_id,scope,base_url,model_id) values($1,'forced',$2,$3) on conflict(newsroom_id,scope) do update set base_url=excluded.base_url,model_id=excluded.model_id",
      [newsroomId, scopedBase, forcedModel],
    );

    const originalFetch = globalThis.fetch;
    const originalEnv = {
      base: process.env.LLM_BASE_URL,
      model: process.env.LLM_MODEL,
      discovery: process.env.TOWNREPORTER_LOCAL_DISCOVERY,
    };
    const requests: string[] = [];
    let forcedModels = [forcedModel];
    // LM Studio's native list carries each model's load state. The legacy
    // model is loaded; Unit BB refuses a hand pick the server says is not.
    let legacyState = "loaded";
    process.env.LLM_BASE_URL = globalBase;
    process.env.LLM_MODEL = legacyModel;
    process.env.TOWNREPORTER_LOCAL_DISCOVERY = "0";
    resetLocalCatalogCacheForTests();
    globalThis.fetch = (async (input) => {
      const url = String(input);
      requests.push(url);
      if (url === "http://127.0.0.1:1234/api/v0/models") {
        return new Response(JSON.stringify({ data: [{ id: legacyModel, state: legacyState, type: "llm" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        },
        );
      }
      const models = url.startsWith(`${scopedBase}/`)
        ? forcedModels
        : [legacyModel];
      return new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const scoped = await validateForcedRuntime(newsroomId, "local-model");
      assert.deepEqual(scoped, {
        runtime: "local",
        modelChoice: "local-model",
        transport: "local",
        localModel: { baseUrl: scopedBase, id: forcedModel },
        modelEffort: "none",
      });
      assert.equal(
        requests.at(-1),
        `${scopedBase}/models`,
        "the selected Forced endpoint and model must be probed, not the global LM Studio model",
      );

      forcedModels = ["another-cloud-model"];
      await assert.rejects(
        validateForcedRuntime(newsroomId, "local-model"),
        new RegExp(`model ${forcedModel} is not loaded`),
        "a scoped model missing from its exact server must block forced-run enqueue",
      );
      assert.equal(requests.at(-1), `${scopedBase}/models`);

      await sql.query(
        "delete from newsroom_local_model_choices where newsroom_id=$1 and scope='forced'",
        [newsroomId],
      );
      const legacy = await validateForcedRuntime(newsroomId, "local-model");
      assert.deepEqual(legacy, {
        runtime: "local",
        modelChoice: "local-model",
        transport: "local",
        localModel: { baseUrl: globalBase, id: legacyModel },
      });
      assert.equal(
        requests.at(-1),
        `${globalBase}/models`,
        "without a scoped choice, the existing LM Studio setting remains the selected model",
      );

      legacyState = "not-loaded";
      resetLocalCatalogCacheForTests();
      await assert.rejects(
        validateForcedRuntime(newsroomId, "local-model"),
        new RegExp(`${legacyModel} is not loaded in LM Studio`),
        "a saved LM Studio model that is not loaded must stop before any model call, never be paged in",
      );
    } finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries({
        LLM_BASE_URL: originalEnv.base,
        LLM_MODEL: originalEnv.model,
        TOWNREPORTER_LOCAL_DISCOVERY: originalEnv.discovery,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetLocalCatalogCacheForTests();
      await sql.query("delete from newsroom_local_model_choices where newsroom_id=$1 and scope='forced'", [newsroomId],
      );
      await sql.query("delete from provider_settings where newsroom_id=$1 and provider_id='local-model'", [newsroomId],
      );
      await sql.query("delete from newsrooms where id=$1", [newsroomId]);
    }
  });
});
