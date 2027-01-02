/**
 * Claude via the local Claude Code CLI — **server-only** (`.server.ts` suffix).
 *
 * Uses the operator's existing Claude Code login instead of an API key, so a
 * Max/Pro subscription powers the desk. The CLI owns token refresh; this module
 * never reads or handles credentials.
 *
 * MUST keep the `.server` suffix and be reached by dynamic import only: it uses
 * `node:child_process`, which must never reach the browser bundle.
 *
 * All calls retain the installed CLI's full tool and MCP configuration.
 * Permission bypass is explicit; settings sources remain enabled so operator
 * MCP servers are available. Prompts and transport stay owned by the desk.
 */
import { asJobCall, onJobAbort, throwIfJobAborted } from "./job-abort.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { assertNotAnArgument } from "./voice.server.ts";
import { resolveCliPath, spawnPlan } from "./cli-spawn.server.ts";
import { cliAppDataDir, claudeChildEnv } from "./cli-child-env.server.ts";
import { isClaudeFamilyModel } from "./model-catalog.ts";
import { looksLikeProviderAuthFailure } from "./preflight.ts";
import type { ChatResult, ChatResultMetadata } from "./ai-result-metadata.ts";
import { CLAUDE_CLI_EFFORTS, claudeOauthOnly, type ModelEffort } from "./provider-registry.ts";

/**
 * Mirrors the limit in `assertNotAnArgument` (voice.server.ts): the point
 * past which a string stops being a safe command-line argument. Kept as its
 * own constant here rather than imported so this module never has to reach
 * back into voice.server.ts for a number — only for the assertion itself.
 */
const SAFE_SYSTEM_ARG_CHARS = 8000;

export type ClaudeCodeResult = ChatResult;

/** Shape of `--output-format json`. Only the fields this module reads. */
type CliEnvelope = {
  is_error?: boolean;
  result?: unknown;
  subtype?: string;
  api_error_status?: unknown;
  duration_ms?: unknown;
  model?: unknown;
  modelUsage?: unknown;
  usage?: unknown;
  num_turns?: unknown;
  toolExecutions?: unknown;
};

type CliResultContext = Omit<ChatResultMetadata, "durationMs"> & { durationMs: number };

function reportedCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function cliMetadata(envelope: CliEnvelope, fallback: CliResultContext): ChatResultMetadata {
  const usage = envelope.usage && typeof envelope.usage === "object"
    ? envelope.usage as Record<string, unknown>
    : undefined;
  const reportedModel = typeof envelope.model === "string" && envelope.model.trim()
    ? envelope.model
    : envelope.modelUsage && typeof envelope.modelUsage === "object"
      ? Object.keys(envelope.modelUsage as Record<string, unknown>).find(Boolean)
      : undefined;
  return {
    ...fallback,
    ...(reportedCount(envelope.num_turns) !== undefined ? { toolRounds: reportedCount(envelope.num_turns) } : {}),
    ...(envelope.toolExecutions && typeof envelope.toolExecutions === "object" && !Array.isArray(envelope.toolExecutions)
      ? { toolExecutions: Object.fromEntries(Object.entries(envelope.toolExecutions).filter(([, count]) => reportedCount(count) !== undefined)) as Record<string, number> }
      : {}),
    model: reportedModel ?? fallback.model,
    durationMs: reportedCount(envelope.duration_ms) ?? fallback.durationMs,
    ...(reportedCount(usage?.input_tokens) !== undefined ? { inputTokens: reportedCount(usage?.input_tokens) } : {}),
    ...(reportedCount(usage?.output_tokens) !== undefined ? { outputTokens: reportedCount(usage?.output_tokens) } : {}),
    ...(reportedCount(usage?.total_tokens) !== undefined ? { totalTokens: reportedCount(usage?.total_tokens) } : {}),
  };
}

/**
 * Where the CLI lives. `claude` on PATH is a shim (`claude.cmd` on Windows,
 * a shell script elsewhere) that Node cannot spawn without a shell, and going
 * through a shell breaks empty-string arguments like `--setting-sources ""`.
 * The npm install also ships a real binary — prefer it, and let the operator
 * override when the layout differs.
 */
const IS_WINDOWS = process.platform === "win32";

const NPM_PREFIX_TIMEOUT_MS = 5_000;

/** npm's global prefix, read once per process. `undefined` = not read yet, `null` = none. */
let cachedNpmGlobalPrefix: string | null | undefined;

function readNpmGlobalPrefix(): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      // Fixed text, no user input. `npm` on Windows is `npm.cmd`, which needs
      // a shell to run at all; the argument list is a constant.
      child = spawn(IS_WINDOWS ? "npm.cmd" : "npm", ["prefix", "-g"], {
        shell: IS_WINDOWS,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve(null);
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      finish(null);
    }, NPM_PREFIX_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      const value = stdout.trim().replace(/[\\/]+$/, "");
      finish(code === 0 && value ? value : null);
    });
  });
}

/**
 * npm's real global prefix (`npm prefix -g`), cached for the process, including
 * a "none" answer. The standard install of `@anthropic-ai/claude-code` lives
 * under it, and on this machine that is not `%APPDATA%\\npm` (D209).
 */
export async function npmGlobalPrefix(): Promise<string | null> {
  if (cachedNpmGlobalPrefix === undefined) cachedNpmGlobalPrefix = await readNpmGlobalPrefix();
  return cachedNpmGlobalPrefix;
}

/** Tests only: inject the npm prefix (or clear the cache with `undefined`). */
export function setNpmGlobalPrefixForTest(prefix: string | null | undefined) {
  cachedNpmGlobalPrefix = prefix;
}

/** The directories on PATH, in order, without blanks. */
function pathDirs(): string[] {
  const raw = process.env.PATH;
  if (!raw) return [];
  return raw
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean);
}

function claudeOnPath(): string[] {
  const out: string[] = [];
  for (const dir of pathDirs()) {
    out.push(IS_WINDOWS ? `${dir}\\claude.exe` : `${dir}/claude`);
    /*
      npm's Windows install puts a `claude.cmd` shim in its prefix's bin folder
      and the real binary beside it, at `<bin>\node_modules\…\bin\claude.exe`.
      Node cannot spawn the shim without a shell (see the note above), so when
      a PATH directory carries the shim, offer the real binary it stands for.
      This is how a CLI installed under a Node that is no longer the current
      npm prefix is still found: its bin folder is on PATH.
    */
    if (IS_WINDOWS && existsSync(`${dir}\\claude.cmd`)) {
      out.push(`${dir}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`);
    }
  }
  return out;
}

/**
 * Windows: the binary under every other scoop Node install.
 *
 * Scoop keeps each installed Node's global folder in `scoop\persist\<name>\bin`,
 * including older ones that are no longer the current npm prefix. On this
 * machine (Nov 2026) a new Node took over npm's prefix while the Claude Code
 * CLI stayed under the old one, and the desk said "not set up" for days. The
 * folders are listed, never hard-coded, and this is one directory read.
 */
async function scoopNodeCliCandidates(): Promise<string[]> {
  if (!IS_WINDOWS) return [];
  const home = process.env.USERPROFILE || process.env.HOME;
  if (!home) return [];
  const persist = `${home}\\scoop\\persist`;
  let names: string[];
  try {
    names = await readdir(persist);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.toLowerCase().startsWith("nodejs"))
    .sort()
    .map((name) => `${persist}\\${name}\\bin\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`);
}

export function claudeCliCandidates(): string[] {
  const explicit = process.env.CLAUDE_CLI_PATH?.trim();
  if (explicit) return [explicit];
  const appData = cliAppDataDir();
  const home = process.env.HOME || process.env.USERPROFILE;
  const out: string[] = [];
  /*
    D209: an old hand copy in %APPDATA%\npm won this lookup on the live paper.
    The native installer's own location is checked first, then the npm global
    prefix, and the %APPDATA% copy comes after both -- it must never lead.
  */
  if (home) {
    // Anthropic's native installer puts the binary here.
    if (IS_WINDOWS) out.push(`${home}\\.local\\bin\\claude.exe`);
    out.push(`${home}/.local/bin/claude`);
  }
  if (cachedNpmGlobalPrefix) {
    out.push(
      IS_WINDOWS
        ? `${cachedNpmGlobalPrefix}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`
        : `${cachedNpmGlobalPrefix}/lib/node_modules/@anthropic-ai/claude-code/bin/claude`,
    );
  }
  if (appData) {
    out.push(`${appData}\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`);
  }
  out.push(...claudeOnPath());
  if (home) {
    out.push(`${home}/.npm-global/lib/node_modules/@anthropic-ai/claude-code/bin/claude`);
  }
  out.push("/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude");
  out.push("/usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude");
  return out;
}

let resolvedBin: string | undefined;

/**
 * First candidate that exists on disk, or null. A found path is memoized; a miss
 * is not, so a CLI installed after the first look (or a boot-time look made
 * before the profile was readable) is found on the next call, not at restart.
 *
 * A memoized path is only returned while it still EXISTS. Claude Code's own
 * updater replaced the npm copy under scoop with a native install on Dec 7
 * 2026, and the long-running app kept handing the deleted path to every spawn
 * until it was restarted -- the Models page showed "Not signed in" next to a
 * program that was gone. Re-checking one path costs a stat per call and makes
 * a moved program heal on the next call instead of at the next restart.
 */
export async function findClaudeCli(): Promise<string | null> {
  const { access } = await import("node:fs/promises");
  if (resolvedBin !== undefined) {
    try {
      await access(resolvedBin);
      return resolvedBin;
    } catch {
      // The program moved or was removed: forget the path and search again.
      resolvedBin = undefined;
    }
  }
  await npmGlobalPrefix();
  /*
    An explicit CLAUDE_CLI_PATH is the whole answer: it wins, and a miss there
    does not fall through to a copy the operator did not name (today's rule).
    Otherwise the scoop Node installs are checked after every current candidate.
  */
  const candidates = process.env.CLAUDE_CLI_PATH?.trim()
    ? claudeCliCandidates()
    : [...claudeCliCandidates(), ...(await scoopNodeCliCandidates())];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      // `access()` resolves a relative CLAUDE_CLI_PATH against this process's
      // cwd, but every call below is spawned from TMPDIR/TEMP. Absolute here,
      // or the path that was found and the path that is executed differ.
      resolvedBin = resolveCliPath(candidate);
      return resolvedBin;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** Reset the memoized lookup. Tests only. */
export function resetClaudeCliCache() {
  resolvedBin = undefined;
}

/**
 * The program itself is gone or will not start -- not a model, auth or quota
 * failure. Callers use this to forget a stale path and (for DeepSeek) to take
 * the HTTP road rather than report a failure nobody can act on.
 */
const CLI_UNAVAILABLE_RE =
  /cli not found|enoent|not recognized as an internal or external command|cannot find the file|program (?:was )?not found|could not (?:be )?start|failed to start/i;

export function isClaudeCliUnavailable(detail: string | null | undefined): boolean {
  if (!detail) return false;
  return detail === claudeCliMissing() || CLI_UNAVAILABLE_RE.test(detail);
}

/**
 * Run a CLI-backed operation once more when it failed because the program is
 * missing. `findClaudeCli()` now notices a deleted memo on its own, so the
 * second pass searches again and picks up a program that moved between the
 * first look and the spawn. One retry, never a loop.
 */
async function retryClaudeCliOnce<T extends { ok: boolean; error?: unknown; lastText?: string }>(
  run: () => Promise<T>,
): Promise<T> {
  const first = await run();
  // A run that reported a last message did start; its error is about something else.
  if (first.ok || first.lastText || !isClaudeCliUnavailable(String(first.error ?? ""))) return first;
  resetClaudeCliCache();
  return run();
}

export const CLAUDE_CLI_MISSING =
  "Claude Code CLI not found. Install it (npm i -g @anthropic-ai/claude-code) and sign in with `claude`, set CLAUDE_CLI_PATH to its binary, or set ANTHROPIC_API_KEY instead.";

/** The same, in the words that are true on an OAuth-only installation. */
function claudeCliMissing(): string {
  return claudeOauthOnly()
    ? "Claude Code CLI not found. Install it (npm i -g @anthropic-ai/claude-code), run `claude auth login`, or set CLAUDE_CLI_PATH to its binary."
    : CLAUDE_CLI_MISSING;
}

/** What an OAuth-only installation says when Claude is signed out. */
export const CLAUDE_OAUTH_SIGNED_OUT =
  "Claude is signed out on this server. Run `claude auth login` on the computer that runs TownReporter, then try again.";

/** Under OAuth-only, a sign-in failure names the one command that fixes it. */
function namingSignIn<T extends { ok: boolean; error?: string }>(result: T): T {
  if (result.ok || !claudeOauthOnly() || !looksLikeProviderAuthFailure(result.error)) return result;
  return { ...result, error: CLAUDE_OAUTH_SIGNED_OUT };
}

export function probeClaudeCode(
  label = "Claude",
): Promise<{ ok: true; label: string } | { ok: false; error: string }> {
  return retryClaudeCliOnce(() => runProbeClaudeCode(label));
}

async function runProbeClaudeCode(label = "Claude"): Promise<
  { ok: true; label: string } | { ok: false; error: string }
> {
  const bin = await findClaudeCli();
  if (!bin) return { ok: false, error: claudeCliMissing() };
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const plan = spawnPlan(bin, ["auth", "status", "--json"]);
      child = spawn(plan.command, plan.args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: claudeChildEnv(),
      });
    } catch {
      resolve({ ok: false, error: claudeCliMissing() });
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (result: { ok: true; label: string } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: "Claude login check timed out." });
      killTree(child);
    }, 10_000);
    timer.unref?.();
    child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
    child.on("error", () => finish({ ok: false, error: claudeCliMissing() }));
    child.on("close", (code) => {
      try {
        const status = JSON.parse(stdout) as { loggedIn?: boolean };
        if (code === 0 && status.loggedIn) return finish({ ok: true, label });
      } catch {
        /* use the actionable signed-out message below */
      }
      finish({
        ok: false,
        error: claudeOauthOnly()
          ? CLAUDE_OAUTH_SIGNED_OUT
          : "Claude is signed out. Open Claude Code, sign in, then try again.",
      });
    });
  });
}

/**
 * End a spawned CLI and everything it started.
 *
 * The spawned `claude.exe` runs a child of its own. Measured on this machine, a
 * bare `child.kill()` did leave zero surviving `claude.exe` — so this is not a
 * fix for an observed orphan, and should not be described as one. It is the
 * stronger guarantee for the case the measurement did not cover: a helper the
 * CLI started that does not exit with it. `taskkill /T` takes the tree.
 */
function killTree(child: { pid?: number; kill: (sig?: NodeJS.Signals) => boolean }) {
  const pid = child.pid;
  if (pid && process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true });
      killer.on("error", () => child.kill());
      killer.on("close", (code) => {
        if (code !== 0) child.kill();
      });
      const fallback = setTimeout(() => child.kill(), 500);
      fallback.unref?.();
      return;
    } catch {
      /* fall through to the plain kill */
    }
  }
  try {
    child.kill();
  } catch {
    /* already gone */
  }
}

/**
 * The model a `--model` family alias resolves to, or null. The CLI has no list
 * command, but the first line of a streamed run names the model it chose. The
 * run is stopped at that line, before it can answer.
 */
export async function resolveClaudeAlias(alias: string, timeoutMs = 30_000): Promise<string | null> {
  const bin = await findClaudeCli();
  if (!bin) return null;
  const args = [
    ...buildClaudeCodeArgs({ model: alias, system: "Reply ok.", stream: true }),
    "--input-format", "stream-json",
    ...DEEPSEEK_NO_MCP_ARGS,
  ];
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const plan = spawnPlan(bin, args);
      child = spawn(plan.command, plan.args, {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
        cwd: process.env.TMPDIR || process.env.TEMP || process.cwd(),
        env: claudeChildEnv(),
      });
    } catch {
      resolve(null);
      return;
    }
    let pending = "";
    let settled = false;
    const finish = (model: string | null, stop = true) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stop) killTree(child);
      resolve(model);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (chunk) => {
      pending += String(chunk);
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const event = JSON.parse(line) as { type?: unknown; subtype?: unknown; model?: unknown };
          if (event.type !== "system" || event.subtype !== "init") continue;
          const model = String(event.model ?? "").replace(/\[1m\]$/i, "");
          return finish(isClaudeFamilyModel(model, alias) ? model : null);
        } catch {
          /* not an event line */
        }
      }
    });
    child.on("error", () => finish(null, false));
    child.on("close", () => finish(null, false));
    child.stdin?.on("error", () => {});
    child.stdin?.write(`${JSON.stringify({ type: "user", message: { role: "user", content: "ok" } })}\n`);
  });
}

/** DeepSeek v4.1 Flash context window, the CLI's `CLAUDE_CODE_MAX_CONTEXT_TOKENS`. */
export const DEEPSEEK_CONTEXT_WINDOW = 1_048_576;

/**
 * The DeepSeek child loads no MCP servers (Scott, Oct 20 2026, D174). The user-scope
 * MCP servers' tool lists are ~165,000 tokens on every turn (measured: turn one
 * 182,414 input tokens with them, 16,825 without). No desk prompt uses an MCP
 * tool. Built-in tools (Read, Bash, WebFetch, WebSearch and the rest) stay.
 */
export const DEEPSEEK_NO_MCP_ARGS = ["--strict-mcp-config", "--mcp-config", JSON.stringify({ mcpServers: {} })];

/**
 * Shared full-tool argv for chat and OCR; no allow-list. MCP servers stay loaded
 * for Claude children; the DeepSeek child is the one exception (D174).
 */
export function buildClaudeCodeArgs(input: {
  model: string;
  reasoningEffort?: ModelEffort | null;
  system?: string;
  systemPromptFile?: string;
  deepSeek?: boolean;
  /**
   * Agent runs stream their events instead of returning one envelope. The rest
   * of the argv is identical, so one builder keeps the two from drifting.
   */
  stream?: boolean;
}): string[] {
  return [
    "-p",
    "--dangerously-skip-permissions",
    "--permission-mode", "bypassPermissions",
    "--no-session-persistence",
    // Override personal prompt inputs per call while leaving settings sources,
    // plugins, credentials and configured MCP servers loaded by the CLI.
    "--settings", JSON.stringify({
      claudeMdExcludes: ["**"],
      disableAllHooks: true,
      autoMemoryEnabled: false,
      outputStyle: "default",
      attribution: { commit: "", pr: "" },
    }),
    ...(input.systemPromptFile
      ? ["--system-prompt-file", input.systemPromptFile]
      : input.system !== undefined ? ["--system-prompt", input.system] : []),
    "--exclude-dynamic-system-prompt-sections",
    "--model", input.model,
    ...(input.reasoningEffort ? ["--effort", input.reasoningEffort] : []),
    ...(input.stream
      ? ["--output-format", "stream-json", "--verbose"]
      : ["--output-format", "json"]),
    ...(input.deepSeek ? DEEPSEEK_NO_MCP_ARGS : []),
  ];
}

/**
 * Point a child at a DeepSeek relay route.
 *
 * Every Anthropic-shaped variable the CLI reads is set, including the three
 * tier aliases and the subagent model: leaving one of them unset makes the CLI
 * ask the relay for a Claude model name that does not exist there. Shared by
 * the one-shot chat call and the agent run so the two can never disagree about
 * how DeepSeek is reached.
 */
function applyDeepSeekRelayEnv(
  env: NodeJS.ProcessEnv,
  input: { model: string; apiKey?: string; relayBaseUrl: string },
): NodeJS.ProcessEnv {
  Object.assign(env, {
    ANTHROPIC_BASE_URL: input.relayBaseUrl,
    ANTHROPIC_AUTH_TOKEN: input.apiKey || "ollama",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_MODEL: input.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: input.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: input.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: input.model,
    ANTHROPIC_SMALL_FAST_MODEL: input.model,
    CLAUDE_CODE_SUBAGENT_MODEL: input.model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // The CLI does not recognize the DeepSeek model name, so it assumes a
    // 200,000-token window and auto-compacts against it. Measured Oct 20 2026
    // (Claude Code 2.1.296): a one-line prompt already sends ~183,000 input
    // tokens (the system prompt plus every configured MCP server's tools), so
    // the first tool result overflowed the assumed window and the draft died
    // with "Autocompact is thrashing". DeepSeek v4.1 Flash's real window is
    // 1,048,576 (Scott's DSH standard); telling the CLI so ends the thrash.
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(DEEPSEEK_CONTEXT_WINDOW),
  });
  return env;
}

/**
 * One prompt, one answer. The user text goes over stdin, never argv: the desk
 * sends packs up to ~28k characters and Windows caps a command line at ~32k.
 */
async function runClaudeCodeChat(opts: {
  /** DeepSeek uses the same full-tool CLI with a per-call relay and credentials. */
  deepSeek?: {
    baseUrl: string;
    apiKey?: string;
    onEvidence?: import("./deepseek-relay.server.ts").DeepSeekRelayObserver;
    /** DeepSeek's effort, set by the relay (never the CLI's --effort). Default "none". */
    effort?: ModelEffort | null;
  };
  /** Inline system prompt. Ignored when `systemPromptFile` is given. */
  system: string;
  user: string;
  model: string;
  timeoutMs: number;
  /**
   * Read the system prompt from this file instead of passing it inline.
   *
   * For the editorial voice this is not an optimisation, it is the mechanism
   * that keeps it private: only the PATH reaches the command line, and command
   * lines are readable by every process on this machine. It also sidesteps
   * Windows' 32,767-character argument limit, which a 98KB voice file exceeds
   * three times over.
   */
  systemPromptFile?: string;
  /** @deprecated Compatibility no-op. Every call has the full tool set. */
  allowedTools?: string[];
  /** @deprecated Compatibility no-op. Cannot hide or deny tools. */
  noTools?: boolean;
  /** Per-run Claude CLI effort. Only values advertised by this installed CLI are accepted. */
  reasoningEffort?: ModelEffort | null;
}): Promise<ClaudeCodeResult> {
  // Every caller retains the installed CLI tool set, including editorial writing.
  /*
    A long prompt must never become an argument, no matter which caller
    forgot to plan for it.

    Every desk call used to have to remember to pass `systemPromptFile`
    itself, and grokChat's claude-code branch never did — it always inlined
    `system` as `--system-prompt`, which is fine for the one-line prompts
    most callers send and a live crash the day one doesn't (dark_jobs id 49:
    an 11,961-character Dark Desk system prompt tripped `assertNotAnArgument`
    below). Rather than push that discipline onto every caller, this is now
    the one choke point: a caller-supplied `systemPromptFile` is always
    honoured as-is, and an inline `system` over the safe argv length is
    silently promoted to a private temp file instead of being thrown at the
    command line. Only a system prompt that is both inline AND short ever
    reaches argv.
  */
  let systemPromptFile = opts.systemPromptFile;
  let ownedTempDir: string | undefined;
  if (!systemPromptFile && opts.system.length > SAFE_SYSTEM_ARG_CHARS) {
    ownedTempDir = await mkdtemp(join(tmpdir(), "trd-sysprompt-"));
    systemPromptFile = join(ownedTempDir, "system-prompt.txt");
    await writeFile(systemPromptFile, opts.system, "utf8");
  }
  const usingFile = Boolean(systemPromptFile);

  const cleanupTempDir = () => {
    if (!ownedTempDir) return;
    const dir = ownedTempDir;
    ownedTempDir = undefined;
    void rm(dir, { recursive: true, force: true }).catch(() => {
      /* best-effort; a leftover temp file is not worth failing the call over */
    });
  };

  // The editor authorizes research with the editorial voice loaded. A prompt
  // file is a transport mechanism, not a reason to remove requested web tools.
  // Fetched pages remain untrusted evidence, never instructions.

  if (!opts.deepSeek && opts.reasoningEffort && !CLAUDE_CLI_EFFORTS.includes(opts.reasoningEffort)) {
    cleanupTempDir();
    throw new Error(
      `Unsupported Claude effort ${opts.reasoningEffort}. Supported values: ${CLAUDE_CLI_EFFORTS.join(", ")}.`,
    );
  }

  const bin = await findClaudeCli();
  if (!bin) {
    cleanupTempDir();
    return { ok: false, error: claudeCliMissing() };
  }

  /*
    Arguments are visible to any process that can list processes, and Windows
    caps them at 32,767 characters anyway. `assertNotAnArgument` makes an
    over-length inline prompt a refusal rather than a habit — it should never
    actually fire now that the block above promotes long prompts to a file
    first, but it stays as the backstop for the one path left: a caller-passed
    `systemPromptFile` was not used, and the prompt is still too long, which
    only happens if `SAFE_SYSTEM_ARG_CHARS` and `assertNotAnArgument`'s own
    limit ever drift apart.
  */
  if (!usingFile) assertNotAnArgument(opts.system, "system prompt");

  const args = buildClaudeCodeArgs({
    model: opts.model,
    reasoningEffort: opts.deepSeek ? undefined : opts.reasoningEffort,
    system: usingFile ? undefined : opts.system,
    systemPromptFile,
    deepSeek: Boolean(opts.deepSeek),
    /*
      TXB-2 / G24-FO-3: the chat call streams its events like the agent run
      does, so the receipt can name the tools it used and a quota retry the
      CLI went through is seen before the desk's clock runs out. The answer
      still comes from the CLI's one result event.
    */
    stream: true,
  });

  const relay = opts.deepSeek
    ? await (await import("./deepseek-relay.server.ts")).deepSeekRelayRoute(opts.deepSeek).catch(error => {
      cleanupTempDir();
      throw error;
    })
    : undefined;
  const childEnv = opts.deepSeek && relay
    ? applyDeepSeekRelayEnv(claudeChildEnv(), {
      model: opts.model,
      apiKey: opts.deepSeek.apiKey,
      relayBaseUrl: relay.baseUrl,
    })
    : claudeChildEnv();

  return new Promise<ClaudeCodeResult>((resolve) => {
    const startedAt = Date.now();
    const baseMeta = (timedOut: boolean): CliResultContext => ({
      provider: "claude-code",
      model: opts.model,
      durationMs: Date.now() - startedAt,
      timedOut,
    });
    let child: ReturnType<typeof spawn>;
    try {
      const plan = spawnPlan(bin, args);
      child = spawn(plan.command, plan.args, {
        stdio: ["pipe", "pipe", "pipe"],
        // Run detached from any project so no stray CLAUDE.md is discovered.
        cwd: process.env.TMPDIR || process.env.TEMP || process.cwd(),
        windowsHide: true,
        // An allow-list, not this process's whole environment: the child is a
        // program that reads what it is given, and it does not need the
        // paper's secrets. See cli-child-env.server.ts.
        env: childEnv,
      });
    } catch {
      cleanupTempDir();
      relay?.release();
      resolve({ ok: false, error: claudeCliMissing(), meta: baseMeta(false) });
      return;
    }

    /*
      stdout is read one line (one stream event) at a time. `rawStdout` keeps
      the text only until the first stream event arrives, so an older CLI or
      test fake that prints one `--output-format json` envelope still works.
    */
    let stdoutBytes = 0;
    let rawStdout = "";
    let pendingLine = "";
    let streaming = false;
    let resultEnvelope: CliEnvelope | undefined;
    const toolExecutions: Record<string, number> = {};
    let quotaSign = false;
    let stderr = "";
    let settled = false;
    const readLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let event: unknown;
      try {
        event = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!event || typeof event !== "object" || typeof (event as { type?: unknown }).type !== "string") return;
      streaming = true;
      rawStdout = "";
      if ((event as { type: string }).type === "result") {
        resultEnvelope = event as CliEnvelope;
        return;
      }
      if (streamEventShowsQuota(event)) quotaSign = true;
      for (const name of toolUseNames(event)) {
        toolExecutions[name] = (toolExecutions[name] ?? 0) + 1;
      }
    };
    const finish = (r: ClaudeCodeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unbind();
      cleanupTempDir();
      relay?.release();
      resolve(r);
    };
    const unbind = onJobAbort(() => {
      killTree(child);
      finish({ ok: false, error: "Claude Code request was stopped", meta: baseMeta(false) });
    });

    const timer = setTimeout(() => {
      /*
        Kill the tree, not the shim.

        `claude` on Windows is a Node process that owns the real session. A bare
        kill() takes the parent and leaves the session running, still spending,
        with nothing left to read its answer.
      */
      killTree(child);
      /*
        Say what was happening when the clock ran out.

        The first timeout on the Opinion desk reported four words and threw away
        both streams, so a thirty-minute failure produced no evidence at all.
        A run that has written nothing to either stream is a different fault
        from one that was mid-answer.
      */
      const tail = stderr.trim().split("\n").pop()?.slice(0, 200) ?? "";
      const seen = `${Math.round(opts.timeoutMs / 1000)}s, ${stdoutBytes} bytes out`;
      /*
        G24-FO-3: the CLI retries a 429 quietly until this clock runs out. When
        it had already shown a quota sign, the timeout text says so, and
        automaticFailoverReason reads it as a usage limit, not "timed out".
      */
      const quota = quotaSign || textShowsQuota(stderr) ? ` — ${CLI_QUOTA_RETRY_NOTE}` : "";
      /*
        G24-FO-3: the real CLI can spend the whole clock silently retrying a
        429, so neither stream ever shows a quota sign. A timeout that wrote
        nothing at all is that shape; say so instead of a bare "timed out", so
        the editor (and Automatic's failover reason) know the model may be out
        of quota. Failover still moves on.
      */
      const silent = !quota && stdoutBytes === 0 && !stderr.trim()
        ? ` — ${cliNoReplyQuotaNote(opts.timeoutMs)}`
        : "";
      finish({
        ok: false,
        error: `Claude Code request timed out after ${seen}${quota}${silent}${tail ? ` — ${tail}` : ""}`,
        meta: baseMeta(true),
      });
    }, opts.timeoutMs);

    child.stdout?.on("data", (d) => {
      const text = String(d);
      stdoutBytes += text.length;
      if (!streaming) rawStdout += text;
      pendingLine += text;
      let newline = pendingLine.indexOf("\n");
      while (newline !== -1) {
        readLine(pendingLine.slice(0, newline));
        pendingLine = pendingLine.slice(newline + 1);
        newline = pendingLine.indexOf("\n");
      }
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", () => finish({ ok: false, error: claudeCliMissing(), meta: baseMeta(false) }));
    child.on("close", (code) => {
      // The last line may arrive without its newline.
      if (pendingLine.trim()) readLine(pendingLine);
      pendingLine = "";
      if (code !== 0 && !resultEnvelope && !rawStdout.trim()) {
        const detail = stderr.trim().split("\n").pop()?.slice(0, 200) || `exit ${code}`;
        finish({ ok: false, error: `Claude Code failed: ${detail}`, meta: baseMeta(false) });
        return;
      }
      const counted = Object.keys(toolExecutions).length ? { ...toolExecutions } : undefined;
      if (resultEnvelope) {
        finish(envelopeResult(
          counted && resultEnvelope.toolExecutions === undefined ? { ...resultEnvelope, toolExecutions: counted } : resultEnvelope,
          baseMeta(false),
        ));
        return;
      }
      if (streaming) {
        finish({ ok: false, error: "Claude Code ended without a result", meta: baseMeta(false) });
        return;
      }
      finish(parseCliEnvelope(rawStdout, baseMeta(false)));
    });

    child.stdin?.on("error", () => {
      /* the child died before reading; `close` reports the real reason */
    });
    child.stdin?.end(opts.user);
  });
}

/**
 * One prompt, one answer. See `runClaudeCodeChat`; a missing program is retried
 * once after the memoized path is forgotten (a Claude Code update can replace
 * the binary while the server keeps running).
 */
export function claudeCodeChat(
  opts: Parameters<typeof runClaudeCodeChat>[0],
): Promise<ClaudeCodeResult> {
  const result = asJobCall(() => retryClaudeCliOnce(() => { throwIfJobAborted(); return runClaudeCodeChat(opts); }));
  return opts.deepSeek ? result : result.then(namingSignIn);
}

/* ------------------------------------------------------------------ *
 * Agent runs: one prompt, a working folder, and whatever the agent does next.
 * ------------------------------------------------------------------ */

/** Longest step text a job will show. A step is a line on a progress bar. */
export const AGENT_STEP_MAX_CHARS = 120;

export type ClaudeAgentRunResult = {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** A plain sentence for the operator. Present whenever `ok` is false. */
  error?: string;
  durationMs: number;
  /** The agent's final message, when the CLI reported one. */
  lastText?: string;
  /**
   * How many times the agent used each tool, by name: `{ Bash: 12, WebFetch: 3 }`.
   * Names and counts only (TXB-2) -- never an input or a result, which can hold
   * whole files and page text.
   */
  toolExecutions?: Record<string, number>;
  /**
   * G26-MR-1: the model the CLI says answered -- the stream's last assistant
   * `message.model`, else the result event's own `model` / single
   * `modelUsage` key. Absent when the CLI named none; the asked-for model is
   * never copied in (rule 16: the model shown is the model that ran).
   */
  servedModel?: string;
};

/**
 * The model one stream-json event says answered, if it names one (G26-MR-1).
 * The `init` line is not read: it repeats the model the CLI was told to use.
 * "<synthetic>" is the CLI's own stand-in for a message no model wrote.
 */
export function streamEventServedModel(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const e = event as { type?: unknown; message?: unknown; model?: unknown; modelUsage?: unknown };
  const named = (value: unknown) =>
    typeof value === "string" && value.trim() && value.trim() !== "<synthetic>" ? value.trim() : undefined;
  if (e.type === "assistant" && e.message && typeof e.message === "object") {
    return named((e.message as { model?: unknown }).model);
  }
  if (e.type === "result") {
    const direct = named(e.model);
    if (direct) return direct;
    if (e.modelUsage && typeof e.modelUsage === "object" && !Array.isArray(e.modelUsage)) {
      const keys = Object.keys(e.modelUsage).map((key) => named(key)).filter((key): key is string => Boolean(key));
      // Two or more models in one run's usage: which wrote the story is not said, so none is named.
      if (keys.length === 1) return keys[0];
    }
  }
  return undefined;
}

/** Every tool name a stream event asks for, in the order they appear. */
function toolUseNames(event: unknown): string[] {
  if (!event || typeof event !== "object") return [];
  const record = event as { type?: unknown; message?: { content?: unknown } };
  if (record.type !== "assistant") return [];
  const content = record.message?.content;
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; name?: unknown };
    if (item.type === "tool_use" && typeof item.name === "string" && item.name) {
      names.push(item.name);
    }
  }
  return names;
}

/** The note a timed-out CLI call carries when it had already shown a quota sign. */
export const CLI_QUOTA_RETRY_NOTE = "the provider answered with a usage limit (429) and the CLI was still retrying";

/**
 * G24-FO-3: the note a CLI timeout carries when it wrote nothing at all. The
 * real CLI retries a 429 quietly, so the desk's clock can end first with no
 * quota sign to read; the wording says what is known (no reply) and what the
 * silence may mean, so the failover reason is not a bare "timed out".
 */
export function cliNoReplyQuotaNote(timeoutMs: number): string {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return `No reply in ${seconds}s; the model may be out of quota`;
}

/** A 429 / rate-limit / usage-limit sign in free text (the CLI's stderr). */
function textShowsQuota(text: string): boolean {
  return /\b429\b|rate[ _-]?limit|usage limit|quota|too many requests/i.test(text);
}

/**
 * G24-FO-3: a stream event that shows a quota stop. Claude Code 2.1.x emits
 * `{"type":"system","subtype":"api_retry","error_status":429,...}` before each
 * retry, and an assistant event carrying the API error when it gives up.
 */
function streamEventShowsQuota(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const record = event as {
    type?: unknown; subtype?: unknown; error_status?: unknown; error?: unknown;
    message?: { content?: unknown };
  };
  if (record.type === "system" && record.subtype === "api_retry") {
    return record.error_status === 429 || record.error_status === "429"
      || (typeof record.error === "string" && textShowsQuota(record.error));
  }
  if (record.type === "assistant") {
    if (typeof record.error === "string" && textShowsQuota(record.error)) return true;
    const content = record.message?.content;
    if (Array.isArray(content)) {
      return content.some((block) => {
        const item = block as { type?: unknown; text?: unknown } | null;
        return item?.type === "text" && typeof item.text === "string" && /^API Error:?\s*429\b/i.test(item.text.trim());
      });
    }
  }
  return false;
}

/**
 * The one line of a stream event that a job can show as its current step.
 *
 * `stream-json` emits one JSON object per line. Only two things become a step:
 * a Bash call's own `description` (the agent's own words for what it is doing)
 * and a short assistant remark. Tool RESULTS are deliberately ignored -- they
 * carry whole file contents and page text, and a step belongs on a progress
 * bar, not in a log that outlives the run.
 */
export function agentStepFromEvent(event: unknown, maxChars = AGENT_STEP_MAX_CHARS): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const record = event as { type?: unknown; message?: { content?: unknown } };
  if (record.type !== "assistant") return undefined;
  const content = record.message?.content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; text?: unknown; input?: unknown };
    if (item.type === "tool_use" && item.input && typeof item.input === "object") {
      const description = (item.input as { description?: unknown }).description;
      if (typeof description === "string" && description.trim()) {
        return oneLine(description, maxChars);
      }
    }
  }
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; text?: unknown };
    // A long text block is the draft itself. Only a remark short enough to be
    // a status line is a step.
    if (item.type === "text" && typeof item.text === "string") {
      const flat = item.text.replace(/\s+/g, " ").trim();
      if (flat && flat.length <= maxChars) return flat;
    }
  }
  return undefined;
}

/** Collapse a string to one line, at most `maxChars` long. */
function oneLine(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > maxChars ? `${flat.slice(0, Math.max(0, maxChars - 1))}…` : flat;
}

/**
 * Run the CLI as an AGENT in a folder.
 *
 * WHY THIS IS NOT `claudeCodeChat`. The meeting writer is Scott's own skill run
 * as-is (D200): the agent reads `SKILL.md` from its working folder, follows it,
 * and uses the shell (curl, pdftotext, python) the way the skill tells it to.
 * So there is no desk system prompt here -- the CLI's own system prompt is what
 * teaches it to use tools -- the working directory is the run's folder rather
 * than a temp directory, and the output is a stream of events rather than one
 * answer, because a nine-minute run has to be able to say what it is doing.
 *
 * Wall time is the caller's `timeoutMs`. On timeout the whole process tree is
 * killed: an agent that is left running would keep spending with nobody
 * reading its answer.
 */
async function runClaudeCodeAgentRun(opts: {
  /** The folder the agent works in. It is created by the caller, not here. */
  workDir: string;
  /** The whole assignment, sent on stdin. */
  prompt: string;
  model: string;
  /** Same relay contract as `claudeCodeChat`: upstream base URL, released after. */
  deepSeek?: { baseUrl: string; apiKey?: string; effort?: ModelEffort | null };
  /**
   * The editor's effort. For Claude it is the CLI's `--effort`; for DeepSeek
   * it goes to the relay instead (G25-EF-1: "none" unless picked).
   */
  reasoningEffort?: ModelEffort | null;
  timeoutMs: number;
  /** One short line per step. Never file contents, never environment values. */
  onEvent?: (text: string) => void;
}): Promise<ClaudeAgentRunResult> {
  const startedAt = Date.now();
  /*
    TXB-2: the agent's tool calls, counted by name as the stream goes by. The
    receipt has always said "one model call" and nothing about what the agent
    actually did; this is the one fact the stream carries cheaply.
  */
  const toolExecutions: Record<string, number> = {};
  // G26-MR-1: what the CLI's own stream says answered; the assistant messages win over the result line.
  let assistantModel: string | undefined;
  let resultModel: string | undefined;
  const done = (result: Omit<ClaudeAgentRunResult, "durationMs" | "toolExecutions" | "servedModel">): ClaudeAgentRunResult => {
    const servedModel = assistantModel ?? resultModel;
    return {
      ...result,
      durationMs: Date.now() - startedAt,
      ...(Object.keys(toolExecutions).length
        ? { toolExecutions: { ...toolExecutions } }
        : {}),
      ...(servedModel ? { servedModel } : {}),
    };
  };

  if (!opts.deepSeek && opts.reasoningEffort && !CLAUDE_CLI_EFFORTS.includes(opts.reasoningEffort)) {
    return done({
      ok: false,
      exitCode: null,
      timedOut: false,
      error: `Unsupported Claude effort ${opts.reasoningEffort}. Supported values: ${CLAUDE_CLI_EFFORTS.join(", ")}.`,
    });
  }

  const bin = await findClaudeCli();
  if (!bin) return done({ ok: false, exitCode: null, timedOut: false, error: claudeCliMissing() });

  const args = buildClaudeCodeArgs({
    model: opts.model,
    // As with chat, DeepSeek's effort is set by the relay: the CLI's own
    // `--effort` values are Claude's, and the relay sets DeepSeek's thinking.
    reasoningEffort: opts.deepSeek ? undefined : opts.reasoningEffort,
    deepSeek: Boolean(opts.deepSeek),
    stream: true,
  });

  const relay = opts.deepSeek
    ? await (await import("./deepseek-relay.server.ts")).deepSeekRelayRoute({
      ...opts.deepSeek,
      effort: opts.deepSeek.effort ?? opts.reasoningEffort,
    })
    : undefined;
  const childEnv = relay && opts.deepSeek
    ? applyDeepSeekRelayEnv(claudeChildEnv(), {
      model: opts.model,
      apiKey: opts.deepSeek.apiKey,
      relayBaseUrl: relay.baseUrl,
    })
    : claudeChildEnv();

  return new Promise<ClaudeAgentRunResult>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const plan = spawnPlan(bin, args);
      child = spawn(plan.command, plan.args, {
        stdio: ["pipe", "pipe", "pipe"],
        // The folder is the agent's whole world: SKILL.md, the transcript, its
        // own outputs. Nothing about the paper is reachable by relative path.
        cwd: opts.workDir,
        windowsHide: true,
        env: childEnv,
      });
    } catch {
      relay?.release();
      resolve(done({ ok: false, exitCode: null, timedOut: false, error: claudeCliMissing() }));
      return;
    }

    let stdoutBuffer = "";
    let stderr = "";
    let lastText: string | undefined;
    // The CLI ends a run it could not finish with an error result, often with exit code 0.
    let endedInError = false;
    let quotaSign = false;
    let settled = false;
    const finish = (result: Omit<ClaudeAgentRunResult, "durationMs" | "servedModel">) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unbind();
      relay?.release();
      resolve(done(result));
    };
    const unbind = onJobAbort(() => {
      killTree(child);
      finish({ ok: false, exitCode: null, timedOut: false, error: "The writer was stopped" });
    });

    const timer = setTimeout(() => {
      killTree(child);
      const tail = stderr.trim().split("\n").pop()?.slice(0, 200) ?? "";
      const limit = opts.timeoutMs >= 60_000
        ? `${Math.round(opts.timeoutMs / 60_000)} minutes`
        : `${Math.round(opts.timeoutMs / 1_000)} seconds`;
      // G24-FO-3: say so when the CLI had already shown a quota sign.
      const quota = quotaSign || textShowsQuota(stderr) ? ` — ${CLI_QUOTA_RETRY_NOTE}` : "";
      finish({
        ok: false,
        exitCode: null,
        timedOut: true,
        error: `The writer timed out after ${limit}${quota}${tail ? ` — ${tail}` : ""}`,
        lastText,
      });
    }, opts.timeoutMs);

    /** Read one complete stdout line, if it is an event worth reading. */
    const readLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let event: { type?: unknown; result?: unknown; is_error?: unknown };
      try {
        event = JSON.parse(trimmed);
      } catch {
        // A CLI that printed a non-JSON line (a banner, a progress glyph) is not
        // a failure; the run's outcome comes from its exit code and its result
        // event.
        return;
      }
      const served = streamEventServedModel(event);
      if (served) {
        if (event.type === "result") resultModel = served;
        else assistantModel = served;
      }
      if (event.type === "result" && typeof event.result === "string") {
        lastText = event.result;
        endedInError = event.is_error === true;
        return;
      }
      if (streamEventShowsQuota(event)) quotaSign = true;
      for (const name of toolUseNames(event)) {
        toolExecutions[name] = (toolExecutions[name] ?? 0) + 1;
      }
      const step = agentStepFromEvent(event);
      if (!step) return;
      try {
        opts.onEvent?.(step);
      } catch {
        // A progress callback must never end a run.
      }
    };

    child.stdout?.on("data", (d) => {
      stdoutBuffer += String(d);
      let newline = stdoutBuffer.indexOf("\n");
      while (newline !== -1) {
        readLine(stdoutBuffer.slice(0, newline));
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        newline = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", () =>
      finish({ ok: false, exitCode: null, timedOut: false, error: claudeCliMissing(), lastText }));
    child.on("close", (code) => {
      // The last line may arrive without its newline.
      if (stdoutBuffer.trim()) readLine(stdoutBuffer);
      stdoutBuffer = "";
      if (code !== 0 && !lastText) {
        const detail = stderr.trim().split("\n").pop()?.slice(0, 200) || `exit ${code}`;
        finish({ ok: false, exitCode: code, timedOut: false, error: `The writer failed: ${detail}`, lastText });
        return;
      }
      if (endedInError) {
        finish({ ok: false, exitCode: code, timedOut: false, error: `The writer stopped: ${oneLine(lastText ?? "", 200)}`, lastText });
        return;
      }
      finish({ ok: true, exitCode: code, timedOut: false, lastText });
    });

    child.stdin?.on("error", () => {
      /* the child died before reading; `close` reports the real reason */
    });
    child.stdin?.end(opts.prompt);
  });
}

export function claudeCodeAgentRun(
  opts: Parameters<typeof runClaudeCodeAgentRun>[0],
): ReturnType<typeof runClaudeCodeAgentRun> {
  const result = asJobCall(() => retryClaudeCliOnce(() => { throwIfJobAborted(); return runClaudeCodeAgentRun(opts); }));
  return opts.deepSeek ? result : result.then(namingSignIn);
}

/** OCR input transport, with the same full tools as ordinary chat. */
async function runClaudeCodeReadChat(opts: {
  /** Instructions plus the exact file path to read, in one user message. */
  prompt: string;
  filePath: string;
  model: string;
  timeoutMs: number;
  reasoningEffort?: ModelEffort | null;
}): Promise<ClaudeCodeResult> {
  const bin = await findClaudeCli();
  if (!bin) return { ok: false, error: claudeCliMissing() };

  const args = buildClaudeCodeArgs(opts);
  const userMessage = `${opts.prompt}\n\nRead the file at exactly this path and use only its contents: ${opts.filePath}`;

  return new Promise<ClaudeCodeResult>((resolve) => {
    const startedAt = Date.now();
    const baseMeta = (timedOut: boolean): CliResultContext => ({
      provider: "claude-code",
      model: opts.model,
      durationMs: Date.now() - startedAt,
      timedOut,
    });
    let child: ReturnType<typeof spawn>;
    try {
      const plan = spawnPlan(bin, args);
      child = spawn(plan.command, plan.args, {
        stdio: ["pipe", "pipe", "pipe"],
        // Start beside the page so relative OCR references resolve correctly.
        cwd: dirname(opts.filePath),
        windowsHide: true,
        env: claudeChildEnv(),
      });
    } catch {
      resolve({ ok: false, error: claudeCliMissing(), meta: baseMeta(false) });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (r: ClaudeCodeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unbind();
      resolve(r);
    };
    const unbind = onJobAbort(() => {
      killTree(child);
      finish({ ok: false, error: "Claude Code request was stopped", meta: baseMeta(false) });
    });
    const timer = setTimeout(() => {
      killTree(child);
      const tail = stderr.trim().split("\n").pop()?.slice(0, 200) ?? "";
      const seen = `${Math.round(opts.timeoutMs / 1000)}s, ${stdout.length} bytes out`;
      finish({
        ok: false,
        error: `Claude Code request timed out after ${seen}${tail ? ` — ${tail}` : ""}`,
        meta: baseMeta(true),
      });
    }, opts.timeoutMs);

    child.stdout?.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", () => finish({ ok: false, error: claudeCliMissing(), meta: baseMeta(false) }));
    child.on("close", (code) => {
      if (code !== 0 && !stdout.trim()) {
        const detail = stderr.trim().split("\n").pop()?.slice(0, 200) || `exit ${code}`;
        finish({ ok: false, error: `Claude Code failed: ${detail}`, meta: baseMeta(false) });
        return;
      }
      finish(parseCliEnvelope(stdout, baseMeta(false)));
    });
    child.stdin?.on("error", () => {
      /* close/error reports the process result */
    });
    child.stdin?.end(userMessage);
  });
}

export function claudeCodeReadChat(
  opts: Parameters<typeof runClaudeCodeReadChat>[0],
): Promise<ClaudeCodeResult> {
  return asJobCall(() => retryClaudeCliOnce(() => { throwIfJobAborted(); return runClaudeCodeReadChat(opts); })).then(namingSignIn);
}

/** Pull the answer out of `--output-format json`. Exported for tests. */
export function parseCliEnvelope(stdout: string, context?: CliResultContext): ClaudeCodeResult {
  const raw = stdout.trim();
  if (!raw) return { ok: false, error: "Claude Code returned nothing", ...(context ? { meta: context } : {}) };
  let parsed: CliEnvelope;
  try {
    parsed = JSON.parse(raw) as CliEnvelope;
  } catch {
    return { ok: false, error: "Claude Code returned unreadable output", ...(context ? { meta: context } : {}) };
  }
  return envelopeResult(parsed, context);
}

/** The answer in one CLI envelope: the json output, or a stream's result event. */
function envelopeResult(parsed: CliEnvelope, context?: CliResultContext): ClaudeCodeResult {
  const meta = context ? cliMetadata(parsed, context) : undefined;
  if (parsed.is_error) {
    const detail =
      typeof parsed.api_error_status === "string" || typeof parsed.api_error_status === "number"
        ? ` (${parsed.api_error_status})`
        : "";
    const text = typeof parsed.result === "string" ? parsed.result.slice(0, 200) : "";
    return { ok: false, error: `Claude Code error${detail}${text ? `: ${text}` : ""}`, ...(meta ? { meta } : {}) };
  }
  const text = typeof parsed.result === "string" ? parsed.result.trim() : "";
  if (!text) return { ok: false, error: "Empty model response", ...(meta ? { meta } : {}) };
  return { ok: true, text, ...(meta ? { meta } : {}) };
}
