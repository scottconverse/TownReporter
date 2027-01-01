// guards: a tool gets a newer model and the editor's pick still names or runs the old one.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newestCodexModels, newestGeminiModels } from "./model-catalog.ts";
import { refreshResolvedModels, resetModelDiscoveryForTests } from "./model-catalog.server.ts";
import { modelChoicesFor, pastRunModelName } from "./model-choice.ts";
import {
  defaultModelEffort,
  effectiveModels,
  modelEffort,
  modelEffortsFor,
  plannerModelFor,
  providerModel,
  providerEntry,
  resetResolvedModelsForTests,
  setResolvedModels,
} from "./provider-registry.ts";
import { buildCodexArgs } from "./ai-codex.server.ts";
import { parseForcedRuntimeSnapshot } from "./forced-runtime.server.ts";
import { resolveClaudeAlias, resetClaudeCliCache } from "./ai-claude-code.server.ts";

const CODEX_CACHE = JSON.stringify({
  models: [
    { slug: "gpt-7-sol", visibility: "list" },
    { slug: "gpt-6.9-sol", visibility: "list" },
    { slug: "gpt-8-sol", visibility: "hide" },
    { slug: "gpt-6.3-astra", visibility: "list" },
    { slug: "gpt-reserve", visibility: "list" },
    { slug: "gpt-5.6-luna", visibility: "list" },
    { slug: "gpt-6-luna", visibility: "list" },
  ],
});

const GEMINI_LIST = [
  "Fetching available models...",
  "gemini-helium-high\tGemini Helium (High)",
  "gemini-helium-medium\tGemini Helium (Medium)",
  "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
  "gemini-4-carbon-medium\tGemini Carbon (Medium)",
  "gemini-5-carbon-low\tGemini Carbon (Low)",
  "gemini-5-carbon-medium\tGemini Carbon (Medium)",
  "gemini-4-neon-medium\tGemini Neon (Medium)",
  "gemini-5-neon-low\tGemini Neon (Low)",
  "gemini-5-neon-medium\tGemini Neon (Medium)",
  "gemini-pro-orchestrator\tOrchestrator (Carbon)",
  "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
].join("\r\n");

/* The shared test environment turns discovery off; this file is what tests it,
   with stand-in sources, so no program on the machine is asked. */
delete process.env.TOWNREPORTER_MODEL_DISCOVERY;

const label = (id: string) => modelChoicesFor("story").find((option) => option.value === id)?.label;

afterEach(() => {
  resetModelDiscoveryForTests();
  resetResolvedModelsForTests();
  delete process.env.TOWNREPORTER_CODEX_SOL_MODEL;
});

describe("newest model per family", () => {
  it("takes the newest listed Codex model and skips hidden ones", () => {
    assert.deepEqual(newestCodexModels(CODEX_CACHE), {
      "codex-astra": "gpt-6.3-astra",
      "codex-frontier": "gpt-7-sol",
      "codex-balanced": "gpt-7-sol",
      "codex-luna": "gpt-6-luna",
    });
    assert.deepEqual(newestCodexModels("not json"), {});
  });

  it("takes the newest Helium and Neon, never Flash or Carbon", () => {
    assert.deepEqual(newestGeminiModels(GEMINI_LIST), {
      "gemini-flash": "gemini-helium-medium",
      "gemini-pro": "gemini-5-neon-medium",
    });
  });
});

describe("the picker and the run follow what the tools offer", () => {
  it("names the shipped models before any tool answers", () => {
    assert.equal(label("claude-sonnet"), "Claude Sonnet 5.6");
    assert.equal(label("claude-frontier"), "Claude Opus 5.6");
    assert.equal(label("codex-frontier"), "Codex Sol 6.2");
    assert.equal(label("codex-astra"), "Codex Astra 6.3");
    assert.equal(label("gemini-flash"), "Gemini Helium (Pro plan)");
    assert.equal(label("gemini-pro"), "Gemini Neon (Pro plan)");
  });

  it("moves labels, run models and the Codex planner together", async () => {
    await refreshResolvedModels({
      codexCache: () => CODEX_CACHE,
      geminiList: async () => GEMINI_LIST,
      claudeAlias: async (alias) => (alias === "sonnet" ? "claude-sonnet-6" : null),
    });
    assert.equal(label("codex-frontier"), "Codex Sol 7");
    assert.equal(providerModel(providerEntry("codex-frontier")!), "gpt-7-sol");
    assert.equal(plannerModelFor("codex-astra"), "gpt-7-sol");
    assert.equal(label("claude-sonnet"), "Claude Sonnet 6");
    assert.equal(providerModel(providerEntry("claude-sonnet")!), "claude-sonnet-6");
    // A family the tool did not answer for keeps its last name.
    assert.equal(label("claude-frontier"), "Claude Opus 5.6");
    assert.equal(effectiveModels()["gemini-pro"], "gemini-5-neon-medium");
    // A run recorded before the change is not renamed to the newer model.
    assert.equal(
      pastRunModelName({ choice: "claude-sonnet", actualModelId: "claude-sonnet-5-6", choiceLabel: "Claude Sonnet 6" }),
      "claude-sonnet-5-6",
    );
  });

  it("asks again in ten minutes, not twelve hours, when a tool gave no answer", async () => {
    let clock = 1_000_000;
    let gemini = 0;
    let claude = 0;
    let answering = false;
    const sources = {
      codexCache: () => CODEX_CACHE,
      geminiList: async () => {
        gemini += 1;
        if (!answering) throw new Error("timed out");
        return GEMINI_LIST;
      },
      claudeAlias: async (alias: string) => {
        if (alias !== "sonnet") return null;
        claude += 1;
        return answering ? "claude-sonnet-6" : null;
      },
      now: () => clock,
    };
    await refreshResolvedModels(sources);
    assert.deepEqual([gemini, claude], [1, 1]);
    clock += 60_000;
    await refreshResolvedModels(sources);
    assert.deepEqual([gemini, claude], [1, 1]);
    clock += 9 * 60_000;
    answering = true;
    await refreshResolvedModels(sources);
    assert.deepEqual([gemini, claude], [2, 2]);
    assert.equal(label("claude-sonnet"), "Claude Sonnet 6");
    // Once answered, the usual wait applies.
    clock += 10 * 60_000;
    await refreshResolvedModels(sources);
    assert.deepEqual([gemini, claude], [2, 2]);
  });

  it("asks again only the Claude alias that gave no answer, three times at most", async () => {
    let clock = 1_000_000;
    let opusAnswers = false;
    let asked: string[] = [];
    const sources = {
      codexCache: () => CODEX_CACHE,
      geminiList: async () => GEMINI_LIST,
      claudeAlias: async (alias: string) => {
        asked.push(alias);
        // What the real question gives back when it times out.
        return alias === "opus" && !opusAnswers ? null : `claude-${alias}-9`;
      },
      now: () => clock,
    };
    const check = async (minutes: number) => {
      clock += minutes * 60_000;
      asked = [];
      await refreshResolvedModels(sources);
      return asked;
    };
    assert.deepEqual(await check(0), ["fable", "opus", "sonnet", "haiku"]);
    // One alias failing does not lose the others' answers.
    assert.equal(label("claude-sonnet"), "Claude Sonnet 9");
    assert.deepEqual(await check(10), ["opus"]);
    assert.deepEqual(await check(10), ["opus"]);
    assert.deepEqual(await check(10), []);
    // Twelve hours after the third try, and after the others answered.
    opusAnswers = true;
    assert.deepEqual(await check(12 * 60), ["fable", "opus", "sonnet", "haiku"]);
    assert.equal(label("claude-frontier"), "Claude Opus 9");
    assert.deepEqual(await check(10), []);
  });

  it("keeps an environment override and names it", async () => {
    process.env.TOWNREPORTER_CODEX_SOL_MODEL = "gpt-6-sol";
    await refreshResolvedModels({
      codexCache: () => CODEX_CACHE,
      geminiList: async () => null,
      claudeAlias: async () => null,
    });
    assert.equal(providerModel(providerEntry("codex-frontier")!), "gpt-6-sol");
    assert.equal(label("codex-frontier"), "Codex Sol 6");
    process.env.TOWNREPORTER_CODEX_SOL_MODEL = "my-own-model";
    assert.equal(label("codex-frontier"), "Codex Sol (my-own-model)");
  });

  it("reads the model a Claude alias resolves to from the CLI's first line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "claude-alias-"));
    const saved = process.env.CLAUDE_CLI_PATH;
    try {
      const cli = join(dir, "claude.mjs");
      await writeFile(
        cli,
        `const alias = process.argv[process.argv.indexOf('--model') + 1];
process.stdout.write(JSON.stringify({type:'system',subtype:'init',model:'claude-'+alias+'-9-1'})+'\\n');
setTimeout(() => {}, 20000);`,
      );
      process.env.CLAUDE_CLI_PATH = cli;
      resetClaudeCliCache();
      assert.equal(await resolveClaudeAlias("opus"), "claude-opus-9-1");
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CLI_PATH;
      else process.env.CLAUDE_CLI_PATH = saved;
      resetClaudeCliCache();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});

describe("effort levels", () => {
  const entryLevels = (id: string) => [...modelEffortsFor(id)];
  const six = ["low", "medium", "high", "xhigh", "max", "ultra"];

  it("offers every level each tool takes before any tool answers", () => {
    assert.deepEqual(entryLevels("codex-astra"), [...six, "persistent"]);
    assert.deepEqual(entryLevels("codex-frontier"), six);
    assert.deepEqual(entryLevels("codex-luna"), ["low", "medium", "high", "xhigh", "max"]);
    for (const id of ["gemini-flash", "gemini-pro"]) {
      assert.deepEqual(entryLevels(id), ["low", "medium", "high", "xhigh"]);
      assert.equal(defaultModelEffort(id), "medium");
    }
    for (const id of ["claude-fable", "claude-frontier", "claude-sonnet", "claude-haiku"]) {
      assert.deepEqual(entryLevels(id), ["low", "medium", "high", "xhigh", "max"]);
    }
  });

  it("takes Codex's own list over the built-in one, and hands it to the run", async () => {
    await refreshResolvedModels({
      codexCache: () => JSON.stringify({ models: [
        { slug: "gpt-6.2-sol", visibility: "list", supported_reasoning_levels: [{ effort: "high" }, { effort: "ultra" }, { effort: "unheard-of" }] },
      ] }),
      geminiList: async () => null,
      claudeAlias: async () => null,
    });
    assert.deepEqual(entryLevels("codex-frontier"), ["high", "ultra"]);
    assert.deepEqual(effectiveModels().codexEfforts?.["gpt-6.2-sol"], ["high", "ultra", "unheard-of"]);
    const args = buildCodexArgs({ model: "gpt-6.2-sol", reasoningEffort: "ultra" });
    assert.ok(args.includes("model_reasoning_effort=ultra"), args.join(" "));
  });

  it("defaults to a level the model offers when it offers no medium", async () => {
    await refreshResolvedModels({
      codexCache: () => JSON.stringify({ models: [
        { slug: "gpt-6.2-sol", visibility: "list", supported_reasoning_levels: [{ effort: "high" }, { effort: "ultra" }] },
      ] }),
      geminiList: async () => "gemini-5-neon-low\tNeon\ngemini-5-neon-high\tNeon",
      claudeAlias: async () => null,
    });
    assert.equal(defaultModelEffort("codex-frontier"), "high");
    assert.equal(modelEffort("codex-frontier", "low"), "high");
    const args = buildCodexArgs({ model: "gpt-6.2-sol", reasoningEffort: defaultModelEffort("codex-frontier") });
    assert.ok(args.includes("model_reasoning_effort=high"), args.join(" "));
    // The Gemini program takes the level in the model's name.
    assert.equal(defaultModelEffort("gemini-pro"), "high");
  });

  it("moves a saved run to the newest model, keeping a level that model takes", () => {
    const saved = {
      runtime: "codex-astra", modelChoice: "codex-astra", transport: "codex",
      model: "gpt-6.3-astra", modelEffort: "persistent",
    };
    setResolvedModels({ "codex-astra": "gpt-7-astra" });
    assert.deepEqual(parseForcedRuntimeSnapshot(saved), { ...saved, model: "gpt-7-astra", modelEffort: "medium" });
    assert.equal(parseForcedRuntimeSnapshot({ ...saved, modelEffort: "ultra" })?.modelEffort, "ultra");
  });

  it("runs the model the operator named, even for a saved run that named a newer one", () => {
    const before = process.env.TOWNREPORTER_CODEX_SOL_MODEL;
    process.env.TOWNREPORTER_CODEX_SOL_MODEL = "gpt-6.2-sol";
    try {
      const saved = {
        runtime: "codex-sol", modelChoice: "codex-frontier", transport: "codex", model: "gpt-7-sol",
      };
      const run = parseForcedRuntimeSnapshot(saved);
      assert.ok(run && "model" in run);
      assert.equal(run.model, "gpt-6.2-sol");
    } finally {
      if (before === undefined) delete process.env.TOWNREPORTER_CODEX_SOL_MODEL;
      else process.env.TOWNREPORTER_CODEX_SOL_MODEL = before;
    }
  });
});

