/*
  Ask each signed-in tool which models it offers, and hand the newest of each
  family to the registry. Codex keeps a list on disk; the Gemini program lists
  its models; Claude Code has no list, so the desk asks what its family aliases
  resolve to. Nothing here throws: an unanswered question keeps the last answer,
  or the built-in name.

  TOWNREPORTER_MODEL_DISCOVERY=0 turns it off.
*/
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexChildEnv } from "./cli-child-env.server.ts";
import {
  CLAUDE_ALIASES,
  codexEffortLevels,
  newestCodexModels,
  newestGeminiModels,
  type ResolvedModels,
  type TrackedEntryId,
} from "./model-catalog.ts";
import { setResolvedModels } from "./provider-registry.ts";

const GEMINI_TTL_MS = 60 * 60_000;
const CLAUDE_TTL_MS = 12 * 60 * 60_000;

export type ModelSources = {
  codexCache?: () => string;
  geminiList?: () => Promise<string | null>;
  claudeAlias?: (alias: string) => Promise<string | null>;
  now?: () => number;
};

/* On globalThis because the built server holds two copies of each module. */
const STATE = Symbol.for("townreporter.model-discovery");
type State = { geminiAt?: number; claudeAt?: number; running?: Promise<void> };
function state(): State {
  const holder = globalThis as { [STATE]?: State };
  return (holder[STATE] ??= {});
}

export function resetModelDiscoveryForTests(): void {
  delete (globalThis as { [STATE]?: State })[STATE];
}

const switchedOff = (name: string) => process.env[name]?.trim() === "0";

function readCodexCache(): string {
  const home = codexChildEnv().CODEX_HOME || join(homedir(), ".codex");
  return readFileSync(join(home, "models_cache.json"), "utf8");
}

async function askClaude(ask: (alias: string) => Promise<string | null>): Promise<void> {
  const found: ResolvedModels = {};
  for (const [id, alias] of Object.entries(CLAUDE_ALIASES)) {
    const model = await ask(alias);
    if (model) found[id as TrackedEntryId] = model;
  }
  setResolvedModels(found);
}

/**
 * The Codex list is applied before this returns; the two program calls finish
 * with the returned promise, which a request handler need not await.
 */
export function refreshResolvedModels(sources: ModelSources = {}): Promise<void> {
  if (switchedOff("TOWNREPORTER_MODEL_DISCOVERY")) return Promise.resolve();
  if (!switchedOff("TOWNREPORTER_CODEX")) {
    try {
      const cache = (sources.codexCache ?? readCodexCache)();
      setResolvedModels({ ...newestCodexModels(cache), codexEfforts: codexEffortLevels(cache) });
    } catch {
      /* No Codex on this machine, or no list yet. */
    }
  }
  const held = state();
  if (held.running) return held.running;
  const now = (sources.now ?? Date.now)();
  const stale = (at: number | undefined, ttl: number) => at === undefined || now - at >= ttl;
  const jobs: Promise<void>[] = [];
  if (stale(held.geminiAt, GEMINI_TTL_MS)) {
    held.geminiAt = now;
    jobs.push(
      (async () => {
        const list = await (sources.geminiList
          ?? (await import("./ai-gemini-cli.server.ts")).listGeminiModels)();
        if (list) setResolvedModels(newestGeminiModels(list));
      })(),
    );
  }
  if (!switchedOff("TOWNREPORTER_CLAUDE_CODE") && stale(held.claudeAt, CLAUDE_TTL_MS)) {
    held.claudeAt = now;
    jobs.push(
      (async () => {
        await askClaude(sources.claudeAlias
          ?? (await import("./ai-claude-code.server.ts")).resolveClaudeAlias);
      })(),
    );
  }
  held.running = Promise.allSettled(jobs).then(() => {
    held.running = undefined;
  });
  return held.running;
}
