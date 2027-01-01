// guards: an installation set to sign-in only still bills (or fails on) an API key in the environment.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAnthropic, resolveProvider } from "./ai.ts";
import { claudeCodeChat, probeClaudeCode, resetClaudeCliCache } from "./ai-claude-code.server.ts";
import { claudeChildEnv } from "./cli-child-env.server.ts";
import { scanPreflight } from "./preflight.ts";
import { automaticFailoverReason } from "./automatic-failover.ts";
import { editorDraftError } from "./desk-copy.ts";

const KEYS = ["TOWNREPORTER_CLAUDE_AUTH", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CLI_PATH", "LLM_BASE_URL", "LLM_API_KEY"];
const saved = KEYS.map((key) => process.env[key]);
let dir = "";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "claude-oauth-"));
  const cli = join(dir, "claude.mjs");
  await writeFile(
    cli,
    `if (process.argv.includes('status')) {
  process.stdout.write(JSON.stringify({loggedIn:false}));
  process.exit(1);
}
process.stdin.resume();
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({type:'result',is_error:true,result:'Not logged in · Please run /login'})+'\\n');
});`,
  );
  process.env.CLAUDE_CLI_PATH = cli;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.ANTHROPIC_AUTH_TOKEN = "test-token";
  delete process.env.LLM_BASE_URL;
  delete process.env.LLM_API_KEY;
  resetClaudeCliCache();
});

after(async () => {
  KEYS.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  });
  resetClaudeCliCache();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("TOWNREPORTER_CLAUDE_AUTH", () => {
  it("unset: the API key is used as before", () => {
    delete process.env.TOWNREPORTER_CLAUDE_AUTH;
    assert.equal(resolveAnthropic()?.apiKey, "test-key");
    assert.equal(resolveProvider("claude-frontier")?.kind, "anthropic");
    assert.equal(claudeChildEnv().ANTHROPIC_API_KEY, "test-key");
    assert.equal(claudeChildEnv().ANTHROPIC_AUTH_TOKEN, "test-token");
  });

  it("oauth: no key or token reaches the API transport or the Claude program", () => {
    process.env.TOWNREPORTER_CLAUDE_AUTH = "oauth";
    assert.equal(resolveAnthropic(), null);
    for (const choice of ["claude-frontier", "claude-sonnet", "auto"]) {
      assert.equal(resolveProvider(choice)?.kind, "claude-code", choice);
    }
    assert.equal(claudeChildEnv().ANTHROPIC_API_KEY, undefined);
    assert.equal(claudeChildEnv().ANTHROPIC_AUTH_TOKEN, undefined);
  });

  it("oauth: signed out says to run claude auth login, never to add a key", async () => {
    process.env.TOWNREPORTER_CLAUDE_AUTH = "oauth";
    const probe = await probeClaudeCode();
    const call = await claudeCodeChat({ system: "s", user: "u", model: "claude-opus-5-6", timeoutMs: 20_000 });
    for (const result of [probe, call]) {
      assert.equal(result.ok, false);
      const error = result.ok ? "" : result.error;
      assert.match(error, /claude auth login/);
      const shown = scanPreflight({ ok: false, error });
      assert.equal(shown.ok, false);
      if (!shown.ok) {
        assert.match(shown.guidance, /claude auth login/);
        assert.doesNotMatch(shown.guidance, /ANTHROPIC_API_KEY/);
      }
    }
  });

  it("oauth: a missing program or a missing model is not answered with 'add a key'", async () => {
    process.env.TOWNREPORTER_CLAUDE_AUTH = "oauth";
    const cli = process.env.CLAUDE_CLI_PATH;
    process.env.CLAUDE_CLI_PATH = join(dir, "no-claude-here.exe");
    resetClaudeCliCache();
    try {
      const call = await claudeCodeChat({ system: "s", user: "u", model: "claude-opus-5-6", timeoutMs: 20_000 });
      assert.equal(call.ok, false);
      const error = call.ok ? "" : call.error;
      assert.match(error, /CLI not found.*claude auth login/);
      assert.doesNotMatch(error, /ANTHROPIC_API_KEY/);
      // A missing program stays "unavailable", so Automatic still moves on.
      assert.equal(automaticFailoverReason(error), "unavailable");
      for (const raw of [error, "AI is not available. No model is set up yet."]) {
        const shown = editorDraftError(raw) ?? "";
        assert.match(shown, /claude auth login/);
        assert.doesNotMatch(shown, /ANTHROPIC_API_KEY/);
      }
    } finally {
      process.env.CLAUDE_CLI_PATH = cli;
      resetClaudeCliCache();
    }
  });
});
