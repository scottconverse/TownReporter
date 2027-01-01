/*
  Which model each cloud picker entry runs, and what that model is called.

  The entry ids (codex-astra, claude-sonnet, gemini-flash, ...) are stable and
  stored in settings and job rows. The MODEL behind each one is the newest of
  its family that the signed-in tool offers; ./model-catalog.server.ts asks the
  tools. The names below are the fallbacks for a tool that cannot be asked.

  Pure: imported by the browser through ./provider-registry.ts.
*/

/** Newest of each family on Jan 1 2027, keyed by picker entry id. */
export const FALLBACK_MODELS = {
  "codex-astra": "gpt-6.3-astra",
  "codex-frontier": "gpt-6.2-sol",
  "codex-balanced": "gpt-6.2-sol",
  "codex-luna": "gpt-6-luna",
  "gemini-flash": "gemini-helium-medium",
  "gemini-pro": "gemini-4-neon-medium",
  "claude-fable": "claude-fable-5-2",
  "claude-frontier": "claude-opus-5-6",
  "claude-sonnet": "claude-sonnet-5-6",
  "claude-haiku": "claude-haiku-5-5",
} as const;

export type TrackedEntryId = keyof typeof FALLBACK_MODELS;
export type ResolvedModels = Partial<Record<TrackedEntryId, string>> & {
  /** Effort levels Codex lists per model slug. */
  codexEfforts?: Record<string, string[]>;
};

/** The alias `claude --model` resolves to the newest model of a family. */
export const CLAUDE_ALIASES = {
  "claude-fable": "fable",
  "claude-frontier": "opus",
  "claude-sonnet": "sonnet",
  "claude-haiku": "haiku",
} as const;

const CODEX_FAMILIES: ReadonlyArray<[TrackedEntryId, string]> = [
  ["codex-astra", "astra"],
  ["codex-frontier", "sol"],
  ["codex-balanced", "sol"],
  ["codex-luna", "luna"],
];

/* Google's code names. The desk offers Helium (fast) and Neon only; the entry
   ids are the old Flash and Pro ones, which saved settings and jobs hold. */
const GEMINI_FAMILIES: ReadonlyArray<[TrackedEntryId, string]> = [
  ["gemini-flash", "helium"],
  ["gemini-pro", "neon"],
];

const CODEX_ID = /^gpt-(\d+(?:\.\d+)?)-(astra|sol|luna|terra)$/i;
const CLAUDE_ID = /^claude-(fable|opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/i;
export const GEMINI_ID = /^(gemini(?:-(\d+(?:\.\d+)?))?-([a-z]+))-(low|medium|high|xhigh)$/i;

const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** "claude-opus-5-6" -> "Claude Opus 5.6"; null for an id of no known shape. */
export function modelDisplayName(id: string): string | null {
  const codex = CODEX_ID.exec(id);
  if (codex) return `Codex ${title(codex[2])} ${codex[1]}`;
  const claude = CLAUDE_ID.exec(id);
  if (claude) return `Claude ${title(claude[1])} ${claude[3] ? `${claude[2]}.${claude[3]}` : claude[2]}`;
  const gemini = GEMINI_ID.exec(id);
  if (gemini) {
    // The Gemini program names its code-named families without the number.
    const [, , version, family] = gemini;
    const numbered = version && /^(flash|pro)$/i.test(family);
    return `Gemini ${numbered ? `${version} ` : ""}${title(family)}`;
  }
  return null;
}

/** Is `id` a model of the Claude family an alias names? */
export function isClaudeFamilyModel(id: string, alias: string): boolean {
  return CLAUDE_ID.exec(id)?.[1].toLowerCase() === alias;
}

/** Family and version of a cloud model id, and a Gemini id's effort suffix. */
function parts(id: string): { family: string; version: string; effort?: string } | null {
  const codex = CODEX_ID.exec(id);
  if (codex) return { family: `codex ${codex[2].toLowerCase()}`, version: codex[1] };
  const claude = CLAUDE_ID.exec(id);
  if (claude) return { family: `claude ${claude[1].toLowerCase()}`, version: `${claude[2]}.${claude[3] ?? 0}` };
  const gemini = GEMINI_ID.exec(id);
  if (gemini) return { family: `gemini ${gemini[3].toLowerCase()}`, version: gemini[2] ?? "0", effort: gemini[4].toLowerCase() };
  return null;
}

/**
 * The model a saved run should use now. A run that named an older model, or one
 * of a family the desk no longer offers, moves to `current`. A saved model of no
 * known shape, or one at least as new as `current` (a tool not asked yet since
 * the last restart), stays. A Gemini run keeps the effort it saved.
 */
export function currentSavedModel(saved: string, current: string, effort?: string | null): string {
  const was = parts(saved);
  if (!was) return saved;
  const now = parts(current);
  if (now && now.family === was.family && newer(was.version, now.version) >= 0) return saved;
  const level = effort === "none" ? "low" : (effort ?? was.effort);
  return now?.effort && level && /^(low|medium|high|xhigh)$/.test(level)
    ? current.replace(GEMINI_ID, `$1-${level}`)
    : current;
}

function newer(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0);
}

/** The newest listed Codex model per family, from ~/.codex/models_cache.json. */
export function newestCodexModels(cacheText: string): ResolvedModels {
  let rows: unknown;
  try {
    rows = (JSON.parse(cacheText) as { models?: unknown }).models;
  } catch {
    return {};
  }
  if (!Array.isArray(rows)) return {};
  const listed = rows.flatMap((row: { slug?: unknown; visibility?: unknown } | null) => {
    const match = typeof row?.slug === "string" && row.visibility === "list" ? CODEX_ID.exec(row.slug) : null;
    return match ? [{ slug: match[0], version: match[1], family: match[2].toLowerCase() }] : [];
  });
  const out: ResolvedModels = {};
  for (const [id, family] of CODEX_FAMILIES) {
    const best = listed.filter((row) => row.family === family).sort((a, b) => newer(b.version, a.version))[0];
    if (best) out[id] = best.slug;
  }
  return out;
}

/** The effort levels each Codex model takes, as its list states them. */
export function codexEffortLevels(cacheText: string): Record<string, string[]> {
  let rows: unknown;
  try {
    rows = (JSON.parse(cacheText) as { models?: unknown }).models;
  } catch {
    return {};
  }
  if (!Array.isArray(rows)) return {};
  return Object.fromEntries(
    rows.flatMap((row: { slug?: unknown; supported_reasoning_levels?: unknown } | null) => {
      if (typeof row?.slug !== "string" || !Array.isArray(row.supported_reasoning_levels)) return [];
      const levels = row.supported_reasoning_levels.flatMap((level: { effort?: unknown } | null) =>
        typeof level?.effort === "string" ? [level.effort] : [],
      );
      return levels.length ? [[row.slug, levels]] : [];
    }),
  );
}

/** The newest Gemini model per family, from `agy models` ("slug<TAB>Name" lines). */
export function newestGeminiModels(listing: string): ResolvedModels {
  const rows = listing.split("\n").flatMap((line) => {
    const match = GEMINI_ID.exec(line.split("\t")[0].trim());
    return match
      ? [{ slug: match[0], version: match[2] ?? "0", family: match[3].toLowerCase(), effort: match[4].toLowerCase() }]
      : [];
  });
  const out: ResolvedModels = {};
  for (const [id, family] of GEMINI_FAMILIES) {
    const of = rows.filter((row) => row.family === family);
    const version = of.map((row) => row.version).sort((a, b) => newer(b, a))[0];
    const newest = of.filter((row) => row.version === version);
    // The picker's default effort, when this family has it.
    const best = newest.find((row) => row.effort === "medium") ?? newest.find((row) => row.effort === "high") ?? newest[0];
    if (best) out[id] = best.slug;
  }
  return out;
}
