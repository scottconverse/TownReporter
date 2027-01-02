import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  INTERNAL_PROVIDER_IDS,
  KIND_BUDGETS,
  MAX_BUDGET_MS,
  MIN_BUDGET_MS,
  PICKER_PROVIDER_IDS,
  PIPELINE_BUDGET,
  PROVIDER_REGISTRY,
  RETIRED_PROVIDER_IDS,
  automaticLadder,
  clampBudgetMs,
  effectiveBudget,
  enabledAutomaticLadder,
  defaultModelEffort,
  modelEffort,
  modelEffortLabel,
  modelEffortsFor,
  automaticEffortNote,
  pickerShownEffort,
  recordedModelEffort,
  opinionAutomaticLadder,
  plannerModelFor,
  providerEnabled,
  providerEntry,
  providerModel,
  providerRunsToolPass,
  providersFor,
  validateProviderSeconds,
  type ProviderSurface,
} from "./provider-registry.ts";

const ENV_KEYS = [
  "TOWNREPORTER_CODEX",
  "TOWNREPORTER_CLAUDE_CODE",
  "TOWNREPORTER_LOCAL",
  "TOWNREPORTER_DEEPSEEK",
  "TOWNREPORTER_QWEN",
  "TOWNREPORTER_DEEPSEEK_BASE_URL",
  "TOWNREPORTER_QWEN_BASE_URL",
  "TOWNREPORTER_DEEPSEEK_MODEL",
  "TOWNREPORTER_QWEN_MODEL",
  "TOWNREPORTER_CODEX_TERRA_MODEL",
  "TOWNREPORTER_CODEX_SOL_MODEL",
  "ANTHROPIC_MODEL",
  "LLM_BASE_URL",
  "LLM_API_KEY",
  "LLM_MODEL",
];

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const prev: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) {
    prev[k] = process.env[k];
    delete process.env[k];
  }
  try {
    for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
    fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

const SURFACES: ProviderSurface[] = ["story", "scan", "follow-up", "opinion", "dark", "ocr", "forced"];

/**
 * `withEnv`, for a check that wants the value back instead of just a verdict.
 *
 * Unlike `withEnv` it clears ONLY the keys it is given, so it nests safely
 * inside one: the outer call's switches have to stay in force while the inner
 * one adds an endpoint.
 */
function withEnvValue<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const keys = Object.keys(vars);
  const prev: Record<string, string | undefined> = {};
  for (const k of keys) {
    prev[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

describe("model-specific thinking effort", () => {
  it("offers only values accepted by each exact Codex model", () => {
    assert.deepEqual(modelEffortsFor("codex-astra"), ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
    for (const choice of ["codex-frontier", "codex-balanced"] as const) {
      assert.deepEqual(modelEffortsFor(choice), ["low", "medium", "high", "xhigh", "max", "ultra"]);
      assert.equal(defaultModelEffort(choice), "medium");
    }
    assert.deepEqual(modelEffortsFor("codex-luna"), ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(defaultModelEffort("codex-luna"), "medium");
    for (const choice of ["claude-fable", "claude-frontier", "claude-sonnet", "claude-haiku"] as const) {
      assert.deepEqual(modelEffortsFor(choice), ["low", "medium", "high", "xhigh", "max"]);
      assert.equal(defaultModelEffort(choice), "medium");
    }
    assert.equal(modelEffort("codex-astra", "none"), "medium");
    assert.equal(modelEffort("codex-astra", "max"), "max");
    assert.deepEqual(modelEffortsFor("auto"), ["low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(modelEffortsFor("local-model"), []);
    assert.deepEqual(
      modelEffortsFor("local-model", "deepseek-v4.1-flash:cloud"),
      ["none", "low", "high", "max"],
    );
    assert.deepEqual(modelEffortsFor("local-model", "qwen3.8-27b"), ["none"]);
    assert.deepEqual(modelEffortsFor("local-model", "qwen3.5:397b-cloud"), ["none"]);
    assert.deepEqual(
      modelEffortsFor("custom:11111111-1111-4111-8111-111111111111", "gemini-2.5-flash"),
      [],
      "the saved Gemini preset uses provider default instead of invented OpenAI values",
    );
    assert.deepEqual(
      modelEffortsFor("custom:11111111-1111-4111-8111-111111111111", "unknown-model"),
      [],
      "an unknown OpenAI-compatible model must not advertise unverified levels",
    );
    // A retired id has no entry and therefore no effort vocabulary at all --
    // it names nothing this desk can call (GR-C removed Grok/xAI).
    assert.deepEqual(modelEffortsFor("grok-oauth"), []);
    assert.equal(defaultModelEffort("local-model"), null);
    assert.equal(
      defaultModelEffort("local-model", "deepseek-v4.1-flash:cloud"),
      "none",
      "the picker default must agree with its Off label",
    );
    assert.equal(defaultModelEffort("local-model", "qwen3.8-27b"), "none");
    assert.equal(defaultModelEffort("local-model", "qwen3.5:397b-cloud"), "none");
    // Test walk 1 (Oct 12): LM Studio names models with a publisher folder in
    // front. These are the exact loaded names; each must still run thinking off.
    for (const loaded of ["qwen/qwen3.8-27b", "halo/qwen3.8-27b-q6-fast", "study/qwen3.8-27b-q6"]) {
      assert.deepEqual(modelEffortsFor("local-model", loaded), ["none"], loaded);
      assert.equal(defaultModelEffort("local-model", loaded), "none", loaded);
    }
    assert.deepEqual(modelEffortsFor("local-model", "halo/qwen3-coder-30b-a3b-q4km"), [], "another Qwen is not Qwen 3.8");
    assert.equal(
      defaultModelEffort(
        "custom:11111111-1111-4111-8111-111111111111",
        "deepseek-v4.1-flash:cloud",
      ),
      "none",
    );
    assert.equal(defaultModelEffort("custom:11111111-1111-4111-8111-111111111111"), null);
    assert.equal(defaultModelEffort("grok-oauth"), null);
    // G25-EF-1 (rule 24): DeepSeek v4.1 Flash 1214 runs a Max picked by hand,
    // and a value it does not offer runs at its default, none.
    assert.equal(modelEffort("local-model", "max", "deepseek-v4.1-flash:cloud"), "max");
    assert.equal(
      modelEffort("local-model", "medium", "deepseek-v4.1-flash:cloud"),
      "none",
      "a stale value DeepSeek does not offer runs DeepSeek at none (G25-EF-1)",
    );
    assert.equal(
      modelEffort("custom:11111111-1111-4111-8111-111111111111", "high", "gemini-2.5-flash"),
      null,
    );
  });
});

describe("the provider registry is the one description of a writing model", () => {
  it("gives every entry the fields the rest of the desk reads off it", () => {
    for (const entry of PROVIDER_REGISTRY) {
      assert.ok(entry.label.trim(), `${entry.id} needs a label the picker can show`);
      assert.ok(entry.detail.trim(), `${entry.id} needs the half-line under its label`);
      /*
        0.6.69 (Unit AL item 4): a rung that picks the model at call time names
        none, on purpose -- an empty `model` is what makes it impossible to call
        without a resolved, verified-loaded model. Every other entry still has
        to carry one.
      */
      if (!entry.picksLoadedLocalModel) {
        assert.ok(entry.model.trim(), `${entry.id} needs a default model identifier`);
      }
      assert.ok(KIND_BUDGETS[entry.kind], `${entry.id} has a kind with no default budget`);
      for (const field of ["wallMs", "callMs", "reserveMs"] as const) {
        assert.equal(
          typeof entry.budget[field],
          "number",
          `${entry.id}.budget.${field} must be a number of milliseconds`,
        );
        assert.ok(entry.budget[field] > 0, `${entry.id}.budget.${field} must be positive`);
      }
      assert.equal(typeof entry.enabled, "function");
      for (const surface of SURFACES) {
        assert.equal(
          typeof entry.offeredFor[surface],
          "boolean",
          `${entry.id} must say whether it is offered for ${surface}`,
        );
      }
    }
  });

  it("keeps unique ids, and the id lists agree with the registry itself", () => {
    const ids = PROVIDER_REGISTRY.map((entry) => entry.id);
    assert.equal(new Set(ids).size, ids.length, "two entries share an id");
    /*
      Two lists name registry entries: the pickers' and the internal ones.
      `RETIRED_PROVIDER_IDS` is deliberately NOT in this assertion any more.
      While Grok was only retired from the pickers, a retired id still had an
      entry -- its transport was live -- so the three lists together named the
      registry exactly. GR-C removed the provider, the transport and the entry,
      so a retired id is now a NAME with nothing behind it, and asserting it
      against the registry would be asserting the thing that was deleted.
      The loop below states what is true of it instead.

      Unit U29 (owner decision 2026-09-30): `deepseek-flash` is in BOTH lists.
      It is Automatic's first rung on every surface -- which is why the desk
      resolves it rather than a picker -- and Opinion's menu offers it by name.
      The two lists therefore overlap by exactly that one id, which is what
      the set comparison below and the explicit assertion after it pin.
    */
    assert.deepEqual(
      [...ids].sort(),
      [...new Set([...PICKER_PROVIDER_IDS, ...INTERNAL_PROVIDER_IDS])].sort(),
      "the picker list and the internal list must name exactly the registry's entries",
    );
    const inBothLists = PICKER_PROVIDER_IDS.filter((id) =>
      (INTERNAL_PROVIDER_IDS as readonly string[]).includes(id),
    );
    assert.deepEqual(
      inBothLists,
      ["deepseek-flash"],
      "an id the desk resolves on its own AND a menu offers is a deliberate exception, not a habit",
    );
    /*
      An INTERNAL id is one no picker offers -- the configured gateway and the
      LM Studio rung, plus the one exception above, whose menu is asserted at
      the entry itself.
    */
    for (const id of INTERNAL_PROVIDER_IDS) {
      if ((PICKER_PROVIDER_IDS as readonly string[]).includes(id)) continue;
      const entry = providerEntry(id)!;
      assert.ok(
        SURFACES.every((surface) => !entry.offeredFor[surface]),
        `${id} is an internal provider but some picker offers it`,
      );
    }
    // A RETIRED id is a stored string an older build could write, and nothing
    // else: no entry, no transport, no picker and no rung. That is exactly what
    // makes a row holding it normalise to Automatic instead of running.
    for (const id of RETIRED_PROVIDER_IDS) {
      assert.equal(providerEntry(id), null, `${id} is retired but the registry still describes it`);
      assert.ok(!automaticLadder().includes(id), `${id} is retired but still on the ladder`);
      assert.ok(!(PICKER_PROVIDER_IDS as readonly string[]).includes(id));
      assert.ok(!(INTERNAL_PROVIDER_IDS as readonly string[]).includes(id));
    }
  });

  it("offers Opinion the supported Codex, Claude and local writing providers", () => {
    // Availability and successful delivery are separate: content refusals
    // remain failed requests, while editors can select each supported runtime.
    assert.deepEqual(
      providersFor("opinion").map((entry) => entry.id),
      [
        "codex-astra",
        "codex-frontier",
        "codex-balanced",
        "codex-luna",
        "gemini-flash",
        "gemini-pro",
        "claude-fable",
        "claude-frontier",
        "claude-sonnet",
        "claude-haiku",
        "local-model",
        // The shared picker names DeepSeek anywhere ordinary writing can run it.
        "deepseek-flash",
      ],
    );
    // Every chat surface can name DeepSeek, including its forced runtime.
    // OCR still requires vision support.
    const deepseek = providerEntry("deepseek-flash")!;
    assert.deepEqual(
      SURFACES.filter((surface) => deepseek.offeredFor[surface]),
      ["story", "scan", "follow-up", "opinion", "dark", "forced"],
      "the shared picker offers DeepSeek anywhere ordinary chat work can run",
    );
    assert.ok(automaticLadder().includes("deepseek-flash"), "and it is the desk's first rung too");
  });

  it("gives Dark Desk the same providers Story has -- every model that drafts can dig", () => {
    assert.deepEqual(
      providersFor("dark").map((entry) => entry.id),
      providersFor("story").map((entry) => entry.id),
    );
  });
});

describe("the Automatic ladder is derived, not typed out", () => {
  it("orders Automatic with DeepSeek first and the local model last, Gemini after Codex", () => {
    // 0.6.63, Unit Y item 1, on the owner's measured blind research test:
    // DeepSeek v4.1 Flash 1214 30.9, Qwen3.6-35B 15.8, Terra 15.3. Oct 18, 2026:
    // Automatic uses any subscribed model, so Claude Sonnet is on it. Jan 1
    // 2027: the local model is used last.
    const ladder = automaticLadder();
    assert.deepEqual(ladder, ["deepseek-flash", "codex-balanced", "gemini-pro", "gemini-flash", "claude-sonnet", "qwen-local"]);
    for (const id of ladder) {
      assert.ok(providerEntry(id), `ladder names ${id}, which is not in the registry`);
    }
    // DeepSeek is the named rung in the shared Story picker. The other named
    // ladder providers are the non-selectable local rung and the picker rungs.
    assert.deepEqual(
      ladder.filter((id) => providersFor("story").some((entry) => entry.id === id)),
      ["deepseek-flash", "codex-balanced", "gemini-pro", "gemini-flash", "claude-sonnet"],
    );
    assert.deepEqual(
      ladder.filter((id) => !providersFor("story").some((entry) => entry.id === id)),
      ["qwen-local"],
    );
  });

  it("orders Opinion's own Automatic with DeepSeek first, then Codex Sol 6.2, then Sonnet", () => {
    /*
      Unit U29, the owner's decision of 2026-09-30 ("use deepseek ... deepseek
      is the best model at the lowest price we have"). Read from the registry's
      `opinionLadderRank`, so this order is DATA: dropping DeepSeek's rank from
      its entry -- or changing a rank -- fails here rather than shipping a
      picker sentence, a readiness line and a failover list that describe an
      order the desk does not walk.
    */
    assert.deepEqual(opinionAutomaticLadder(), [
      "deepseek-flash",
      "codex-frontier",
      "claude-sonnet",
    ]);
    for (const id of opinionAutomaticLadder()) {
      assert.ok(providerEntry(id), `Opinion's ladder names ${id}, which is not in the registry`);
    }
    // Opinion's ladder is its own: the LM Studio rung and the configured
    // gateway are on neither, and Codex Terra is a hand pick here.
    assert.ok(!opinionAutomaticLadder().includes("qwen-local"));
    assert.ok(!opinionAutomaticLadder().includes("configured"));
    assert.ok(!opinionAutomaticLadder().includes("codex-balanced"));
    // Its first rung is the desk's first rung -- the one model both ladders
    // research and draft with.
    assert.equal(opinionAutomaticLadder()[0], automaticLadder()[0]);
  });

  it("asks a rung that must already be loaded before Automatic may use it", () => {
    assert.equal(providerEntry("qwen-local")!.requiresLoadedLocalModel, true);
    assert.equal(providerEntry("deepseek-flash")!.requiresLoadedLocalModel, undefined);
  });

  /*
    Unit U29: whether a provider can run a tool-using research pass is a fact
    about its TRANSPORT, so it is answered once, here, and read by both the
    two-pass Opinion flow and the picker's help sentence.
  */
  it("says which providers can run a tool-using research pass", () => {
    for (const id of ["claude-fable", "claude-frontier", "claude-sonnet", "claude-haiku", "codex-astra", "codex-frontier", "codex-balanced", "codex-luna"] as const) {
      assert.equal(providerRunsToolPass(providerEntry(id)), true, `${id} has a web-tool loop`);
    }
    for (const id of ["local-model", "deepseek-flash", "qwen-local", "configured"] as const) {
      assert.equal(
        providerRunsToolPass(providerEntry(id)),
        false,
        `${id} speaks OpenAI-compatible HTTP: there is no tool surface to give it`,
      );
    }
    assert.equal(providerRunsToolPass(null), false, "an unknown id has no transport at all");
  });

  it("leaves the frontier model, the gateway and the retired id out of the ladder", () => {
    // Codex Sol is a deliberate, expensive choice; the gateway is resolved
    // before the ladder runs at all; and `grok-oauth` has no entry since GR-C
    // removed Grok (xAI), so it cannot be a rung.
    assert.ok(!automaticLadder().includes("codex-frontier"));
    assert.ok(!automaticLadder().includes("configured"));
    assert.ok(!automaticLadder().includes("grok-oauth"));
    assert.equal(providerEntry("grok-oauth"), null);
  });

  it("drops a rung the machine has switched off, without changing the static ladder", () => {
    // The two local rungs need a discovered local server (or a hand-named
    // endpoint), which this test's environment does not have, so the only
    // rung left standing is Codex. Naming the endpoints makes them stand.
    withEnv({ TOWNREPORTER_CODEX: "0" }, () => {
      assert.deepEqual(enabledAutomaticLadder(), ["gemini-pro", "gemini-flash", "claude-sonnet"]);
      assert.deepEqual(
        withEnvValue(
          {
            TOWNREPORTER_DEEPSEEK_BASE_URL: "http://127.0.0.1:11434/v1",
            TOWNREPORTER_QWEN_BASE_URL: "http://127.0.0.1:1234/v1",
          },
          () => enabledAutomaticLadder(),
        ),
        ["deepseek-flash", "gemini-pro", "gemini-flash", "claude-sonnet", "qwen-local"],
      );
      // The static list is unchanged: it is read at module load by ai.ts, and
      // the probe loop already copes with a rung that turns out to be gone.
      assert.deepEqual(automaticLadder(), ["deepseek-flash", "codex-balanced", "gemini-pro", "gemini-flash", "claude-sonnet", "qwen-local"]);
    });
    withEnv({ TOWNREPORTER_CLAUDE_CODE: "0", TOWNREPORTER_CODEX: "0" }, () => {
      assert.deepEqual(enabledAutomaticLadder(), ["gemini-pro", "gemini-flash"]);
    });
  });

  it("takes DeepSeek out of the enabled ladder on its own off switch", () => {
    // The Qwen rung stays: the switch is per rung, not per kind. This is how
    // the live-paper proof (Unit Y item 6) forces the ladder past DeepSeek.
    assert.deepEqual(
      withEnvValue(
        {
          TOWNREPORTER_DEEPSEEK: "0",
          TOWNREPORTER_CODEX: "0",
          TOWNREPORTER_DEEPSEEK_BASE_URL: "http://127.0.0.1:11434/v1",
          TOWNREPORTER_QWEN_BASE_URL: "http://127.0.0.1:1234/v1",
        },
        () => enabledAutomaticLadder(),
      ),
      ["gemini-pro", "gemini-flash", "claude-sonnet", "qwen-local"],
    );
  });
});

describe("environment overrides are config, not code", () => {
  it("lets an install rename the model behind an entry", () => {
    withEnv({ TOWNREPORTER_CODEX_TERRA_MODEL: "gpt-9-terra" }, () => {
      assert.equal(providerModel(providerEntry("codex-balanced")!), "gpt-9-terra");
    });
    withEnv({}, () => {
      assert.equal(providerModel(providerEntry("codex-balanced")!), "gpt-6.2-sol");
    });
  });

  it("the registry entry called Claude Opus runs Opus 5.6 (claude-opus-5-6)", () => {
    assert.equal(providerEntry("claude-frontier")?.model, "claude-opus-5-6");
  });

  it("does not let ANTHROPIC_MODEL redefine the entry called Claude Opus", () => {
    // The menu says "Claude Opus 5.6". An install that points ANTHROPIC_MODEL at
    // Sonnet must not make that label a lie; the variable still steers the
    // no-explicit-choice default path in resolveProvider().
    withEnv({ ANTHROPIC_MODEL: "claude-sonnet-5" }, () => {
      assert.equal(providerModel(providerEntry("claude-frontier")!), "claude-opus-5-6");
    });
  });

  it("reads the off switch through enabled(), and the paper's switch on top of it", () => {
    withEnv({ TOWNREPORTER_CODEX: "0" }, () => {
      assert.equal(providerEnabled("codex-balanced"), false);
      // The paper cannot turn on what the machine does not have.
      assert.equal(
        providerEnabled("codex-balanced", { "codex-balanced": { enabled: true } }),
        false,
      );
    });
    withEnv({}, () => {
      assert.equal(providerEnabled("codex-balanced"), true);
      // ...and the machine having it does not force it onto this desk.
      assert.equal(
        providerEnabled("codex-balanced", { "codex-balanced": { enabled: false } }),
        false,
      );
    });
    assert.equal(providerEnabled("not-a-provider"), false);
  });
});

describe("the planner substitution rule", () => {
  it("substitutes a cheaper model from the SAME provider, never another's", () => {
    withEnv({}, () => {
      // Claude plans on Haiku: same searches as Opus, more claims, a quarter
      // of the cost. All Codex entries plan on Sol 6.2.
      assert.match(plannerModelFor("claude-frontier"), /haiku/i);
      assert.match(plannerModelFor("claude-fable"), /haiku/i);
      assert.match(plannerModelFor("claude-sonnet"), /haiku/i);
      assert.match(plannerModelFor("claude-haiku"), /haiku/i);
      assert.equal(plannerModelFor("codex-astra"), "gpt-6.2-sol");
      assert.equal(plannerModelFor("codex-luna"), "gpt-6.2-sol");
      assert.equal(plannerModelFor("codex-balanced"), "gpt-6.2-sol");
      assert.equal(plannerModelFor("codex-frontier"), "gpt-6.2-sol");
      /*
        Audit finding TW-001: the gateway gets NO opinion. Returning a Claude
        identifier here meant every Dark Desk hop against LM Studio or Ollama
        asked for a model that endpoint had never heard of; the call failed and
        the planner fell back to keyword matching without a word.
      */
      assert.equal(plannerModelFor("configured"), "");
      assert.equal(plannerModelFor("not-a-provider"), "");
      assert.equal(plannerModelFor(undefined), "");
    });
  });

  it("honours the same rename the entry's own model honours", () => {
    withEnv({ TOWNREPORTER_CODEX_TERRA_MODEL: "gpt-9-terra" }, () => {
      assert.equal(plannerModelFor("codex-frontier"), "gpt-9-terra");
    });
  });
});

describe("effectiveBudget merges the paper's override over the shipped default", () => {
  it("returns the entry's own numbers when the paper has said nothing", () => {
    assert.deepEqual(effectiveBudget("claude-frontier"), KIND_BUDGETS["claude-code"]);
    assert.deepEqual(effectiveBudget("codex-balanced"), KIND_BUDGETS.codex);
    // The gateway keeps the generous pipeline budget, not the fast-HTTP one.
    assert.deepEqual(effectiveBudget("configured"), PIPELINE_BUDGET);
    assert.deepEqual(effectiveBudget("not-a-provider"), PIPELINE_BUDGET);
  });

  it("takes a per-call override and leaves the reserve alone", () => {
    const merged = effectiveBudget("claude-frontier", {
      "claude-frontier": { callMs: 300_000 },
    });
    assert.equal(merged.callMs, 300_000);
    assert.equal(merged.reserveMs, KIND_BUDGETS["claude-code"].reserveMs);
  });

  it("never lets the wall budget fall below one call's own ceiling", () => {
    /*
      A pipeline given less wall clock than one of its own calls cannot make
      that call at all. An editor raising only the per-call number must not
      thereby break the pipeline around it.
    */
    const merged = effectiveBudget("claude-frontier", {
      "claude-frontier": { callMs: 900_000, wallMs: 60_000 },
    });
    assert.equal(merged.callMs, 900_000);
    assert.equal(merged.wallMs, 900_000);
  });

  it("clamps a number outside the allowed range rather than trusting it", () => {
    assert.equal(clampBudgetMs(1), MIN_BUDGET_MS);
    assert.equal(clampBudgetMs(999_999_999), MAX_BUDGET_MS);
    assert.equal(
      effectiveBudget("codex-balanced", { "codex-balanced": { callMs: 1 } }).callMs,
      MIN_BUDGET_MS,
    );
    assert.equal(
      effectiveBudget("codex-balanced", { "codex-balanced": { callMs: 99_999_999 } }).callMs,
      MAX_BUDGET_MS,
    );
  });

  it("ignores a missing, null, zero or nonsense override instead of reading it as a budget", () => {
    const shipped = KIND_BUDGETS.codex;
    for (const bad of [
      { callMs: null },
      { callMs: 0 },
      { callMs: Number.NaN },
      { callMs: undefined },
      {},
    ]) {
      assert.deepEqual(
        effectiveBudget("codex-balanced", { "codex-balanced": bad }),
        shipped,
        `override ${JSON.stringify(bad)} must not be read as a number`,
      );
    }
    assert.deepEqual(effectiveBudget("codex-balanced", null), shipped);
    // Another provider's override is not this provider's business.
    assert.deepEqual(
      effectiveBudget("codex-balanced", { "claude-frontier": { callMs: 300_000 } }),
      shipped,
    );
  });

  it("reserves a generous default for the local entry", () => {
    /*
      The operator's rule: "next we'll be adding local LLMs (llama.cpp / LM
      Studio) -- build the pickers so that is config, not code", and "timeouts
      are likely too short for local models". A 30B on this box answers a
      20,000-character pack in minutes, so the local kind gets ten minutes for
      one call rather than the CLI's two and a half.
    */
    assert.deepEqual(effectiveBudget("local-model"), KIND_BUDGETS.local);
    assert.ok(KIND_BUDGETS.local.callMs >= 600_000);
    assert.ok(KIND_BUDGETS.local.callMs > KIND_BUDGETS["claude-code"].callMs);
    assert.ok(KIND_BUDGETS.local.callMs <= MAX_BUDGET_MS);
  });
});

describe("what the editor is allowed to type", () => {
  it("accepts the whole range and refuses either side of it, in words", () => {
    assert.equal(validateProviderSeconds(10), null);
    assert.equal(validateProviderSeconds(150), null);
    assert.equal(validateProviderSeconds(3_600), null);
    for (const bad of [9, 0, -1, 3_601, Number.NaN, Number.POSITIVE_INFINITY]) {
      const problem = validateProviderSeconds(bad);
      assert.ok(problem, `${bad} seconds must be refused`);
      // Says what IS allowed, so the editor knows what to type next. The old
      // habit here would be to clamp silently, which tells them nothing.
      assert.match(problem, /number of seconds|between 10 seconds and 3600 seconds/);
    }
  });

  it("names the ceiling in minutes as well as seconds, because 3600 is not a duration anyone reads", () => {
    assert.match(validateProviderSeconds(99_999)!, /60 minutes/);
  });
});

describe("the local model is a named pick, everywhere an AI acts", () => {
  it("is offered on every model work surface", () => {
    const entry = providerEntry("local-model")!;
    for (const surface of SURFACES) {
      assert.equal(entry.offeredFor[surface], true, `local-model must be offered for ${surface}`);
    }
  });

  it("reuses the documented LLM_BASE_URL / LLM_MODEL / LLM_API_KEY wiring, not a split env", () => {
    // docs/local-models.md already tells an operator to point LLM_BASE_URL at
    // llama.cpp / LM Studio for the `configured` gateway. A second, separate
    // LOCAL_BASE_URL for this named pick would split one server's config
    // across two variable names for no reason -- so this entry reads the
    // exact same three variables.
    const entry = providerEntry("local-model")!;
    assert.deepEqual(entry.envOverrides, {
      model: "LLM_MODEL",
      baseUrl: "LLM_BASE_URL",
      apiKey: "LLM_API_KEY",
    });
  });

  /*
    Audit finding "a 'local' pick can hit the real paid OpenAI cloud": a key
    plus a model with no LLM_BASE_URL used to be enough to mark this entry
    enabled, and ai.ts's old resolution path for it fell back to
    "https://api.openai.com/v1" -- so an editor's "Local model" pick could be
    ready and yet quietly draft on OpenAI's paid cloud. This entry is named
    "Local model": it must require an actual local endpoint, full stop.
  */
  it("is disabled until LLM_BASE_URL is configured -- a key plus a model alone is not enough", () => {
    withEnv({}, () => assert.equal(providerEnabled("local-model"), false));
    withEnv({ LLM_BASE_URL: "http://127.0.0.1:1234/v1" }, () =>
      assert.equal(providerEnabled("local-model"), true),
    );
    withEnv({ LLM_API_KEY: "sk-test", LLM_MODEL: "qwen" }, () =>
      assert.equal(
        providerEnabled("local-model"),
        false,
        "LLM_API_KEY + LLM_MODEL alone must not make a 'local' pick ready -- it has no local endpoint",
      ),
    );
  });

  it("honours its own off switch even when a base URL is configured", () => {
    withEnv({ LLM_BASE_URL: "http://127.0.0.1:1234/v1", TOWNREPORTER_LOCAL: "0" }, () =>
      assert.equal(providerEnabled("local-model"), false),
    );
  });

  /*
    0.6.19: discovery-only readiness. Before this, LLM_BASE_URL was the ONLY
    way this entry became ready even when LM Studio or Ollama was already
    answering on this machine with zero config -- `local-models.ts`'s
    probes flip this flag, and `local-model.enabled()` OR's it in.
  */
  it("becomes enabled from discovery alone, with no LLM_BASE_URL set", async () => {
    const { setLocalDiscoveryReachable, resetLocalDiscoveryReachableForTests } =
      await import("./provider-registry.ts");
    try {
      withEnv({}, () => assert.equal(providerEnabled("local-model"), false));
      setLocalDiscoveryReachable(true);
      withEnv({}, () =>
        assert.equal(
          providerEnabled("local-model"),
          true,
          "a discovered local server must make this entry ready with no env set at all",
        ),
      );
      withEnv({ TOWNREPORTER_LOCAL: "0" }, () =>
        assert.equal(
          providerEnabled("local-model"),
          false,
          "the operator off switch still wins over a discovered server",
        ),
      );
    } finally {
      resetLocalDiscoveryReachableForTests();
    }
  });

  it("is not in the Automatic ladder -- the configured gateway already pins Automatic to it", () => {
    assert.ok(!automaticLadder().includes("local-model"));
  });

  it("has no planner substitution -- a local server has never heard of another provider's model", () => {
    assert.equal(plannerModelFor("local-model"), "");
  });
});

describe("DeepSeek v4.1 Flash 1214 runs with effort none, and the receipt says so", () => {
  it("a local-model run of deepseek-v4.1-flash:cloud with no pick records none", () => {
    assert.equal(recordedModelEffort("local-model", null, "deepseek-v4.1-flash:cloud"), "none");
    assert.equal(recordedModelEffort("local-model", undefined, "deepseek-v4.1-flash:cloud"), "none");
    assert.equal(recordedModelEffort("deepseek-flash", null, "deepseek-v4.1-flash:1214-cloud"), "none");
  });

  it("a DeepSeek run the editor set to High by hand records High", () => {
    assert.equal(recordedModelEffort("deepseek-flash", "high", "deepseek-v4.1-flash:1214-cloud"), "high");
  });

  it("the picker and Models read the same label for that model: None — fastest", () => {
    assert.equal(modelEffortLabel("none", "deepseek-v4.1-flash:cloud"), "None — fastest");
    assert.equal(modelEffortLabel("none", "deepseek-flash"), "None — fastest");
  });

  it("Qwen models that default to thinking off keep their own wording", () => {
    assert.equal(modelEffortLabel("none", "qwen3.8"), "Off — no extra thinking");
  });
});

describe("Automatic never shows a false Medium (Release H)", () => {
  it("Automatic with no pick shows no single effort, so the picker cannot print Medium", () => {
    assert.equal(defaultModelEffort("auto"), null);
    assert.equal(pickerShownEffort("auto", null, null), null);
  });

  it("a DeepSeek rung reached through Automatic records none when the editor picked medium", () => {
    assert.equal(modelEffort("local-model", "medium", "deepseek-v4.1-flash:cloud"), "none");
  });
});

describe("Automatic's effort line names each model, not one Medium (Release H)", () => {
  it("with no pick it names each model's default and DeepSeek's thinking-off default", () => {
    const note = automaticEffortNote(null);
    assert.match(note, /each model's own default/);
    assert.match(note, /DeepSeek v4\.1 Flash runs with thinking off/);
    assert.doesNotMatch(note, /Medium/);
  });

  it("with a pick DeepSeek does not offer it says DeepSeek runs with thinking off", () => {
    const note = automaticEffortNote("medium");
    assert.match(note, /^Thinking effort: Medium — balanced where a model offers it/);
    assert.match(note, /DeepSeek v4\.1 Flash runs with thinking off/);
  });

  it("with a pick DeepSeek offers it says DeepSeek runs that pick", () => {
    const note = automaticEffortNote("high");
    assert.match(note, /DeepSeek v4\.1 Flash runs with High/);
    assert.equal(modelEffort("deepseek-flash", "high"), "high");
  });
});

describe("DeepSeek v4.1 Flash runs with effort none unless the editor picks one", () => {
  // G25-EF-1 (rule 24; it replaced D168's forced "low"): a DeepSeek rung runs
  // the editor's pick when DeepSeek offers it, otherwise none.
  it("a picked High or Max runs as picked; a pick DeepSeek lacks runs at none", () => {
    assert.equal(modelEffort("deepseek-flash", "high"), "high");
    assert.equal(modelEffort("deepseek-flash", "max"), "max");
    assert.equal(modelEffort("deepseek-flash", "low"), "low");
    assert.equal(modelEffort("deepseek-flash", "medium"), "none");
    assert.equal(modelEffort("deepseek-flash", null), "none");
    assert.equal(modelEffort("local-model", "high", "deepseek-v4.1-flash:cloud"), "high");
  });
});
