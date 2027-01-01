import { test } from "node:test";
import assert from "node:assert/strict";
import { automaticLadder, FORCED_FAILOVER_LADDER, providersFor, providerEntry, modelEffort } from "./provider-registry.ts";
import { grokChat } from "./ai.ts";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planAutomaticFailover, automaticFailoverReason } from "./automatic-failover.ts";
import { validateForcedRuntime, runForcedChat } from "./forced-runtime.server.ts";
import { resetGeminiCliCache } from "./ai-gemini-cli.server.ts";

test("Gemini Pro plan models are named picks on every writing surface", () => {
  for (const surface of ["story", "scan", "follow-up", "opinion", "dark", "forced"] as const) {
    assert.ok(providersFor(surface).some(entry => entry.id === "gemini-flash"));
    assert.ok(providersFor(surface).some(entry => entry.id === "gemini-pro"));
  }
  assert.equal(providerEntry("gemini-flash")?.label, "Gemini Helium (Pro plan)");
  assert.equal(modelEffort("gemini-pro", "medium"), "medium");
});
test("Automatic and failover use Gemini Neon then Helium, between Codex Sol and Claude Sonnet", async () => {
  assert.deepEqual(automaticLadder(), [
    "deepseek-flash", "qwen-local", "codex-balanced", "gemini-pro", "gemini-flash", "claude-sonnet",
  ]);
  const ready = (ids: string[]) => async (choice: string) => ids.includes(choice)
    ? { ok: true as const, choice: choice as "gemini-pro", label: choice }
    : { ok: false as const, error: "not available" };
  const hop = async (current: string, ids: string[]) => (await planAutomaticFailover({
    source: "auto", current, error: "Codex usage limit reached", probe: ready(ids),
  }))?.next;
  assert.equal(await hop("codex-balanced", ["gemini-pro", "gemini-flash", "claude-sonnet"]), "gemini-pro");
  assert.equal(await hop("gemini-pro", ["gemini-flash", "claude-sonnet"]), "gemini-flash");
  // A machine without the Gemini program passes both rungs by.
  assert.equal(await hop("codex-balanced", ["claude-sonnet"]), "claude-sonnet");
  assert.deepEqual([...FORCED_FAILOVER_LADDER], ["codex-balanced", "gemini-pro", "gemini-flash", "claude-sonnet"]);
});
test("a failover hop onto Gemini is refused on a machine without the program", async () => {
  const saved = { ...process.env };
  const nowhere = await mkdtemp(join(tmpdir(), "no-agy-"));
  Object.assign(process.env, { GEMINI_CLI_PATH: join(nowhere, "agy.exe"), USERPROFILE: nowhere, HOME: nowhere, PATH: nowhere });
  resetGeminiCliCache();
  try {
    await assert.rejects(
      validateForcedRuntime(1, "gemini-pro", "medium", { failoverHop: true }),
      /Gemini program was not found/,
    );
  } finally {
    for (const name of ["GEMINI_CLI_PATH", "USERPROFILE", "HOME", "PATH"]) {
      if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
    }
    resetGeminiCliCache();
    await rm(nowhere, { recursive: true, force: true });
  }
});
test("the selected Gemini program returns its own failure words to the hop", async () => {
  let called = false;
  const result = await grokChat("system", "draft", 100, { choice: "gemini-pro", reasoningEffort: "medium" }, {
    "gemini-cli": async (provider, request) => {
      called = true;
      assert.equal(provider.kind, "gemini-cli");
      assert.equal(request.model, "gemini-4-neon-medium");
      assert.equal(request.reasoningEffort, "medium");
      return { ok: false, error: "Gemini says: Google Pro usage limit reached" };
    },
  });
  assert.equal(called, true);
  assert.deepEqual(result, { ok: false, error: "Gemini says: Google Pro usage limit reached" });
});


test("a real fake-Gemini transport failure hops with Gemini's own reason", async () => {
  const saved = { path: process.env.GEMINI_CLI_PATH, error: process.env.FAKE_GEMINI_ERROR, signedOut: process.env.FAKE_GEMINI_SIGNED_OUT };
  process.env.GEMINI_CLI_PATH = fileURLToPath(new URL("../../../scripts/fakes/fake-gemini-cli.mjs", import.meta.url));
  process.env.FAKE_GEMINI_ERROR = "Google Pro usage limit reached";
  delete process.env.FAKE_GEMINI_SIGNED_OUT;
  resetGeminiCliCache();
  try {
    const failed = await grokChat("Write JSON", "Longmont council meeting", 100, { choice: "gemini-pro", timeoutMs: 120000 });
    assert.equal(failed.ok, false);
    if (failed.ok) return;
    assert.match(failed.error, /Google Pro usage limit reached/);
    const hop = await planAutomaticFailover({ source: "editor", current: "gemini-pro", error: failed.error,
      probe: async (choice) => choice === "gemini-flash"
        ? { ok: true, choice: "gemini-flash", label: "Gemini Helium (Pro plan)" }
        : { ok: false, error: "not available" },
    });
    assert.equal(hop?.next, "gemini-flash");
    assert.equal(hop?.reason, "quota");
  } finally {
    if (saved.path === undefined) delete process.env.GEMINI_CLI_PATH; else process.env.GEMINI_CLI_PATH = saved.path;
    if (saved.error === undefined) delete process.env.FAKE_GEMINI_ERROR; else process.env.FAKE_GEMINI_ERROR = saved.error;
    if (saved.signedOut === undefined) delete process.env.FAKE_GEMINI_SIGNED_OUT; else process.env.FAKE_GEMINI_SIGNED_OUT = saved.signedOut;
    resetGeminiCliCache();
  }
});
test("Gemini missing and signed out are technical failures, but content refusals stay terminal", () => {
  assert.equal(automaticFailoverReason("The Gemini program was not found on this server. Install it or set GEMINI_CLI_PATH."), "unavailable");
  assert.equal(automaticFailoverReason("The Gemini program is not signed in."), "auth");
  assert.equal(automaticFailoverReason("Gemini says: backend connection dropped"), "unavailable");
  assert.equal(automaticFailoverReason("Gemini says: I cannot write this request"), null);
});


test("an unavailable Gemini program stays a named forced choice and reports its own failure", async () => {
  const saved = process.env.GEMINI_CLI_PATH;
  process.env.GEMINI_CLI_PATH = "C:/missing-release-h-gemini.exe";
  resetGeminiCliCache();
  try {
    const snapshot = await validateForcedRuntime(1, "gemini-pro", "low");
    assert.equal(snapshot.modelChoice, "gemini-pro");
    assert.equal(snapshot.transport, "gemini-cli");
    if (snapshot.transport !== "gemini-cli") return;
    assert.equal(snapshot.model, "gemini-4-neon-low");
    const result = await runForcedChat<import("./ai.ts").GrokOk | import("./ai.ts").GrokErr>(snapshot, "JSON", "Draft", 100, undefined, {
      codex: async () => { throw new Error("Unexpected Codex"); },
      claude: async () => { throw new Error("Unexpected Claude"); },
      local: async () => { throw new Error("Unexpected local"); },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /Gemini program was not found/);
  } finally {
    if (saved === undefined) delete process.env.GEMINI_CLI_PATH; else process.env.GEMINI_CLI_PATH = saved;
    resetGeminiCliCache();
  }
});

test("every way a Gemini call can fail moves Automatic on to Claude Sonnet", async () => {
  const names = ["GEMINI_CLI_PATH", "FAKE_GEMINI_EMPTY", "FAKE_GEMINI_ERROR", "FAKE_GEMINI_SIGNED_OUT", "FAKE_GEMINI_DELAY_MS"];
  const saved = names.map((name) => [name, process.env[name]] as const);
  const fake = fileURLToPath(new URL("../../../scripts/fakes/fake-gemini-cli.mjs", import.meta.url));
  const cases: Array<[string, Record<string, string>, { model?: string; timeoutMs?: number }]> = [
    ["empty reply", { FAKE_GEMINI_EMPTY: "1" }, {}],
    ["signed out", { FAKE_GEMINI_SIGNED_OUT: "1" }, {}],
    ["quota used up", { FAKE_GEMINI_ERROR: "Quota exceeded (429)" }, {}],
    ["model the program refuses", { FAKE_GEMINI_ERROR: "unknown model" }, {}],
    ["model the desk cannot name", {}, { model: "not-a-gemini-model" }],
    ["timeout", { FAKE_GEMINI_DELAY_MS: "20000" }, { timeoutMs: 400 }],
    ["program missing", { GEMINI_CLI_PATH: "C:/missing-gemini-program.exe" }, {}],
  ];
  const { geminiChat } = await import("./ai-gemini-cli.server.ts");
  try {
    for (const [name, env, input] of cases) {
      for (const key of names) delete process.env[key];
      process.env.GEMINI_CLI_PATH = fake;
      Object.assign(process.env, env);
      resetGeminiCliCache();
      const failed = await geminiChat({
        system: "Write JSON", user: "Longmont council meeting",
        model: input.model ?? "gemini-helium-medium", timeoutMs: input.timeoutMs ?? 60_000,
      });
      assert.equal(failed.ok, false, name);
      if (failed.ok) continue;
      const hop = await planAutomaticFailover({
        source: "auto", current: "gemini-flash", error: failed.error,
        probe: async (choice) => ({ ok: true, choice, label: choice }) as never,
      });
      assert.equal(hop?.next, "claude-sonnet", `${name}: ${failed.error}`);
    }
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    resetGeminiCliCache();
  }
});
