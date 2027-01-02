/*
  One place that knows what a writing model IS.

  Before 0.6.2 the four choices lived in four files that had to agree with
  each other by hand: the picker list in ./model-choice.ts, the label/model/
  off-switch in `explicitProvider` and the timings in `providerBudget` in
  ./ai.ts, the Automatic order in `AUTOMATIC_LADDER`, and the scan's own floor
  in ./scan-model-run.ts. Adding a provider meant editing all of them, and
  Dark Desk -- which never got a picker at all -- proved how easy it is to
  leave one out.

  Two standing operator rules drive the shape of this file:

    1. "Anywhere an AI does something, the editor must be able to pick the
       model."  So every surface (story, scan, opinion, dark) is a flag on
       the entry, not a separate hand-maintained list.
    2. "Next we'll be adding local LLMs (llama.cpp / LM Studio) -- build the
       pickers so that is config, not code."  So a new provider is a new
       `ProviderEntry` in PROVIDER_REGISTRY plus, at most, environment
       variables. Nothing below this module hardcodes a provider id.

  And a third, about time: "timeouts are likely too short for local models --
  give the editor the option to make them longer or shorter in the
  interface." Hence `budget` on every entry, `KIND_BUDGETS` supplying a
  sensible default per kind (including a generous `local` one for the
  llama.cpp/LM Studio entry that does not exist yet), and `effectiveBudget()`
  merging a per-paper override on top.

  This module is deliberately PURE: no database, no `node:` imports, no Vite
  aliases. It is imported by client components, by `node --test` files, and
  by server code alike. The per-paper overrides it merges are LOADED by
  ./provider-settings.ts, which is the half that touches the database.
*/

import {
  FALLBACK_MODELS,
  GEMINI_ID,
  modelDisplayName,
  type ResolvedModels,
  type TrackedEntryId,
} from "./model-catalog.ts";

/**
 * How the desk actually talks to a provider.
 *
 * The first four match `Provider["kind"]` in ./ai.ts one-for-one. `local` has
 * no transport of its own yet -- it exists so the budget defaults for a
 * llama.cpp / LM Studio entry are already written down and reviewed before
 * the entry that uses them lands. A local entry will speak the OpenAI-
 * compatible protocol; what makes it different is that it is slow and free,
 * not that it is a different wire format.
 */
export type ProviderKind =
  "claude-code"
  | "codex"
  | "gemini-cli"
  | "openai"
  | "anthropic"
  | "local";

/** The four places this desk asks a model for something. */
export type ProviderSurface = "story" | "scan" | "follow-up" | "opinion" | "dark" | "ocr" | "forced";

/** Per-request reasoning depth. Entries declare this only when their actual
 * transport accepts a run-scoped setting. */
export const MODEL_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export type ModelEffort = (typeof MODEL_EFFORTS)[number];
export function isModelEffort(value: unknown): value is ModelEffort {
  return (MODEL_EFFORTS as readonly unknown[]).includes(value);
}
export const MODEL_EFFORT_LABELS: Readonly<Record<ModelEffort, string>> = {
  none: "None — fastest",
  low: "Low — faster",
  medium: "Medium — balanced",
  high: "High — deeper",
  xhigh: "Extra high — longest",
  max: "Maximum — hardest work",
  ultra: "Ultra — delegates on its own",
  persistent: "Persistent — keeps working",
};

export type ProviderBudget = {
  /** Wall clock for a whole multi-call pipeline, e.g. one draft. */
  wallMs: number;
  /** Ceiling for a single model call. */
  callMs: number;
  /** Time to hold back for the final write so it is never the pass that dies. */
  reserveMs: number;
};

/*
  The ids, spelled out as literals so TypeScript keeps them as a union.

  Three lists, not one, because they answer different questions. A
  PICKER_PROVIDER_ID is something an editor can select by name; an
  INTERNAL_PROVIDER_ID is a provider the desk resolves on its own and no menu
  offers (the configured gateway, and Automatic's own local rungs); a
  RETIRED_PROVIDER_ID is one a menu used to offer and a stored row may still
  hold.

  Adding a provider: add its id here, add its entry to PROVIDER_REGISTRY
  below, and set `offeredFor`. Nothing else in the codebase names providers.
  `provider-registry.test.ts` fails if these lists and the registry disagree.
*/
export const PICKER_PROVIDER_IDS = [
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
  /*
    `deepseek-flash` is also Automatic's first rung for everything but story
    drafts (unit U29, owner decision 2026-09-30; story order Jan 1 2027). It is a named choice on the shared Story, Scan,
    Follow-up, Opinion, Dark Desk and forced-runtime pickers. Its named forced
    snapshot preserves the DeepSeek transport. OCR excludes it because this
    model does not provide vision support.
  */
  "deepseek-flash",
] as const;

/*
  Ids a menu used to offer, which a stored row may still hold.

  `grok-oauth` is the whole list. It has been through two stages: 0.6.63
  (Unit Y item 4) took it out of every picker and out of Automatic at the
  owner's standing instruction, and GR-C removed Grok (xAI) as a provider
  entirely -- the SuperGrok connection, its transport and its registry entry
  are gone.

  What remains is deliberately only a NAME. A newsroom, a `desk_jobs` row, a
  draft batch, a page-watch row or a `model_assignments` row written by an
  older build can still hold this string, and such a row must keep loading
  without error. So the id stays in this list -- which is what keeps it
  admitted into `ProviderId` and therefore keeps every stored-value reader
  compiling and running -- while `providerEntry()` answers null for it,
  `providersFor()` can never offer it, and `isAutomaticChoiceId` refuses it,
  so it normalises to Automatic with a visible note (see ./model-choice.ts's
  `retiredModelChoiceNote`). There is no transport behind it any more: a job
  that stored it runs on Automatic's ladder, which is the honest outcome.
*/
export const RETIRED_PROVIDER_IDS = ["grok-oauth"] as const;
export type RetiredProviderId = (typeof RETIRED_PROVIDER_IDS)[number];

/*
  The ladder's own rungs, as literals, for the types below.

  These are the ids Automatic may pin on a job (0.6.63, Unit Y item 1: DeepSeek
  v4.1 Flash, then the local model on this computer, then Codex Terra). They are
  ladder ids; DeepSeek is also a named picker choice. A job must hold either
  one, because `planAutomaticFailover` returns `storyModelChoice(rung)` and a
  value this type rejected would silently degrade to "auto" and re-probe the
  ladder from the top. `automaticLadder()` is the runtime source of truth for
  the ORDER; `provider-registry.test.ts` asserts the two agree.
*/
export const AUTOMATIC_RUNG_IDS = ["deepseek-flash", "qwen-local"] as const;
export type AutomaticRungId = (typeof AUTOMATIC_RUNG_IDS)[number];

/*
  Ids the desk resolves on its own, plus the configured gateway.

  Unit U29 (owner decision 2026-09-30): an id can now be in this list AND in
  `PICKER_PROVIDER_IDS`. `deepseek-flash` is Automatic's first rung on every
  surface but story drafts, and is also a named runtime for ordinary and forced jobs. The
  internal list records which ids Automatic can resolve; it does not exclude
  a provider from named pickers. `configured` and `qwen-local`
  are still offered nowhere.
*/
export const INTERNAL_PROVIDER_IDS = ["configured", ...AUTOMATIC_RUNG_IDS] as const;

export type PickerProviderId = (typeof PICKER_PROVIDER_IDS)[number] | RetiredProviderId;
export type ProviderId = PickerProviderId | (typeof INTERNAL_PROVIDER_IDS)[number];
/** An id a job may store as its `model_choice`. */
export type AutomaticChoiceId = (typeof PICKER_PROVIDER_IDS)[number] | AutomaticRungId;

/** True for an id only Automatic can pin. */
export function isAutomaticRungId(id: unknown): id is AutomaticRungId {
  return typeof id === "string" && (AUTOMATIC_RUNG_IDS as readonly string[]).includes(id);
}

/**
 * Could a job hold this id?
 *
 * Every id a menu can produce, plus Automatic's own rungs -- but NOT
 * `configured` (resolved separately by `effectiveStoryModelChoice`) and NOT
 * `grok-oauth`, which is a retired name with no entry behind it. This is the
 * function a stored choice of Grok falls through: it returns false,
 * `storyModelChoice` answers "auto", and the run goes to the ladder.
 */
export function isAutomaticChoiceId(id: unknown): id is AutomaticChoiceId {
  return (
    typeof id === "string" &&
    ((PICKER_PROVIDER_IDS as readonly string[]).includes(id) || isAutomaticRungId(id))
  );
}

export type ProviderEntry = {
  /** Stable id. Also the value persisted in `desk_jobs.model_choice`. */
  id: ProviderId;
  /** What the picker shows. */
  label: string;
  /**
   * The same name with no version ("Claude Opus" for "Claude Opus 5.5"). The
   * story page's "Last draft" line prints it for a draft whose receipt recorded
   * no model id: a draft written before the desk recorded one never showed
   * which version ran, so the line does not claim one. Set only where `label`
   * carries a version; see `pastRunModelName` in ./model-choice.ts.
   */
  familyLabel?: string;
  /** The half-line under the label in the picker. */
  detail: string;
  /**
   * The half-line a native SELECT can actually show, when `detail` is a
   * clause rather than a phrase.
   *
   * Unit P item 7: a `<select>` clips the selected option's text at its own
   * content box and no CSS rule wraps or ellipsizes it, because the closed
   * control is drawn by the browser. So "Local model — llama.cpp, LM Studio,
   * or another OpenAI-compatible server" reached an editor as "Local model —
   * llama.cpp, LM Studio, or anot" (measured 464px of text in a 191px box).
   * Providers whose `detail` is a clause declare the short half-line here;
   * `detail` remains the full sentence, which is what the help line under
   * the picker and each option's `title` say. See `pickerOptionText` in
   * ./model-choice.ts for the two of them put back together.
   */
  optionDetail?: string;
  kind: ProviderKind;
  /** Default model identifier, before `envOverrides.model` is consulted. */
  model: string;
  /** Only meaningful for `openai`/`local`: the endpoint, when it is fixed. */
  baseUrl?: string;
  /**
   * Environment variables that override this entry's fields on a given
   * install. Config, not code -- the whole point of the registry.
   */
  envOverrides: { model?: string; baseUrl?: string; apiKey?: string };
  /** This entry's own timings. Defaults to KIND_BUDGETS[kind] when omitted. */
  budget: ProviderBudget;
  /**
   * The model this provider should PLAN with, when planning and judging are
   * different jobs (Dark Desk hops). Empty/undefined means "no opinion --
   * use the provider's own model". See `plannerModelFor` below.
   */
  plannerModel?: string;
  /** Is this entry usable on this machine right now? Reads the environment. */
  enabled: () => boolean;
  /**
   * True when the entry must not be called unless the local server reports
   * THIS model LOADED, not merely downloaded.
   *
   * LM Studio's `/v1/models` lists models that exist on disk, loaded or not,
   * so "the endpoint answered" is not the same question as "the model is
   * ready to answer" -- and the paper must never load or unload a model to
   * find out (owner rule, 0.6.63 Unit Y item 2: "never load or unload a model
   * from the paper"). The preflight consults local-models.ts's `loaded` flag
   * for an entry with this flag, records the rung as SKIPPED when it is not
   * loaded, and moves on.
   */
  requiresLoadedLocalModel?: boolean;
  /**
   * True when this entry does NOT name one model and instead picks whatever
   * the local server reports LOADED, at call time.
   *
   * 0.6.69 (Unit AL item 4). The owner runs LM Studio for other work too and
   * switches the loaded model; a rung pinned to one identifier would skip all
   * day while he had something else in memory. `model` is therefore EMPTY for
   * an entry with this flag -- an empty identifier is what makes it impossible
   * to call the rung without having resolved a model first (see `ai.ts`'s
   * `resolveRungLocalModel`, which is the only thing that fills it), so
   * "never request a model that is not loaded" holds by construction rather
   * than by everyone remembering.
   *
   * What is picked, deterministically, is `pickLoadedLocalModel`'s answer:
   * the lowest-id loaded non-embedding model on the rung's own server. The
   * model's name goes into the run's receipt and into the rung's label, so a
   * reader can always tell what actually wrote the draft.
   *
   * `TOWNREPORTER_QWEN_MODEL` still wins: an operator who names a model by
   * hand gets exactly that model, and the rung is skipped when it is not
   * loaded. An override is a pin; this flag is only the default behaviour.
   */
  picksLoadedLocalModel?: boolean;
  /** The variable an operator sets to `0` to take this entry out entirely. */
  offSwitchEnv?: string;
  /** Which pickers offer it. */
  offeredFor: Record<ProviderSurface, boolean>;
  /**
   * Position in the Automatic ladder, lowest first. Omitted means "never
   * chosen by Automatic" -- Codex Sol is a deliberate, expensive choice and
   * the configured gateway is handled before the ladder runs at all.
   *
   * This is separate from the array order below because the two orders are
   * genuinely different: the picker groups every named Codex model, then every
   * named Claude model, while the ladder uses the cheaper defaults chosen for
   * unattended work. The configured gateway is checked before that ladder.
   */
  ladderRank?: number;
  /**
   * Position in the STORY DRAFT ladder, lowest first (owner decision, Jan 1
   * 2027, after a blind check of six models on the same three stories). Scans,
   * Dark Desk and meeting stories keep `ladderRank`. Read by `storyLadder()`.
   */
  storyLadderRank?: number;
  /**
   * Position in OPINION's own Automatic ladder, lowest first. Omitted means
   * "Opinion's Automatic never chooses this on its own".
   *
   * Opinion's ladder is not the desk's (`ladderRank`): an editorial is the
   * paper's own voice, so from 0.6.52 it was written by a named subscription
   * model -- Codex Sol, with Claude Sonnet as its one fallback -- and Opinion
   * never reaches for the LM Studio rung.
   *
   * Unit U29 (owner decision 2026-09-30): "use deepseek ... deepseek is the
   * best model at the lowest price we have". DeepSeek v4.1 Flash is now
   * Opinion's FIRST rung, ahead of those two, and it is the ONE rung the two
   * ladders share -- so this field and `ladderRank` agree on its position.
   * The order lives here, in the registry, rather than in an
   * `if (opinion) return "deepseek"` somewhere down the line: the picker's
   * help sentence, the readiness copy, the failover ladder and the two-pass
   * writer all read it from `opinionAutomaticLadder()`.
   *
   * `opinionAutomaticLadder()` is the runtime source of truth for the ORDER;
   * `provider-registry.test.ts` asserts the two agree.
   */
  opinionLadderRank?: number;
  /** Values verified for this exact named model and transport. */
  efforts?: readonly ModelEffort[];
  defaultEffort?: ModelEffort;
};

function env(key: string): string | undefined {
  // The browser evaluates this module and has no environment.
  const value = typeof process === "undefined" ? undefined : process.env[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/*
  Whether local-models.ts's discovery has found a reachable local
  server on THIS machine, right now. A plain module-level flag, not a
  function that reaches into that module, so this file stays exactly as pure
  as its own doc comment claims -- no `node:` imports, nothing that only
  exists on the server. `local-models.ts` is the only writer (via
  `setLocalDiscoveryReachable`, called after every probe and by its lazy
  60s background refresh); `local-model.enabled()` below is the only reader.
  A browser bundle that evaluates this module simply keeps the `false` it
  starts with, which is fine -- the browser never calls `entry.enabled()`
  itself (see provider-availability.ts's doc comment).
*/
let localDiscoveryReachable = false;

/** Called by local-models.ts after each discovery probe. */
export function setLocalDiscoveryReachable(value: boolean): void {
  localDiscoveryReachable = value;
}

/** Test-only: put the flag back to its start state between test files. */
export function resetLocalDiscoveryReachableForTests(): void {
  localDiscoveryReachable = false;
}

/*
  The OpenAI-compatible face of the Ollama copy TownReporter started itself
  (DEF-2). Null means "the ordinary Ollama on 11434 is the one to use".

  Ollama's app listens on 11434. A copy TownReporter starts uses 11435 so the
  two never fight when the app comes up later. The supervisor
  (`ollama-supervision.server.ts`) owns that decision and writes it here after
  every check, because `providerEndpoint` is synchronous, pure and imported by
  the browser. This is the same shape as `localDiscoveryReachable` above: a
  plain flag, one writer on the server, one reader below.
*/
let supervisedOllamaBaseUrl: string | null = null;

export function setSupervisedOllamaBaseUrl(url: string | null): void {
  supervisedOllamaBaseUrl = url ? trimSlash(url) : null;
}

/** Test-only: put the override back to its start state between test files. */
export function resetSupervisedOllamaBaseUrlForTests(): void {
  supervisedOllamaBaseUrl = null;
}

/** `TOWNREPORTER_X=0` means "pretend this machine does not have it". */
function notSwitchedOff(key: string): boolean {
  return env(key) !== "0";
}

/**
 * The local model servers this desk looks for on its own, by address.
 *
 * THE one list, and it has two readers: `local-models.ts` probes exactly these
 * ports (its own doc comment says the same set), and
 * `providerEndpointWatched` below reads it to answer "did anything look at
 * that address?" for a rung that ships one. Two lists that drifted would mean
 * the Server page telling an owner that nothing answered at an address the
 * desk never visited -- a claim about a probe that never ran.
 *
 * DEF-2 added 11435: the copy TownReporter starts for itself when Ollama is
 * installed but stopped. Leaving it out would make discovery blind to the one
 * Ollama this app is responsible for.
 */
export const OLLAMA_DEFAULT_ENDPOINT = "http://127.0.0.1:11434/v1";
/** The port a copy TownReporter starts for itself uses (DEF-2, Scott Nov 4 2026). */
export const OLLAMA_OWN_ENDPOINT = "http://127.0.0.1:11435/v1";

export const DISCOVERED_LOCAL_ADDRESSES: readonly string[] = [
  "http://127.0.0.1:1234/v1",
  OLLAMA_DEFAULT_ENDPOINT,
  OLLAMA_OWN_ENDPOINT,
  "http://127.0.0.1:8080/v1",
];

/**
 * What each kind needs when its entry does not say otherwise.
 *
 * `claude-code` / `codex` spawn a process and reload a ~25k-token preamble on
 * every call; measured 2.5s at best and 8s for a real prompt, and a draft
 * makes three calls plus document fetches. `anthropic` / `openai` are plain
 * HTTP and answer in seconds.
 *
 * `local` is sized for a model running on the operator's own box: a 30B on a
 * Strix Halo answers a 20k-token prompt in minutes, not seconds, so one call
 * gets the whole wall budget and the reserve is small because there is no
 * per-call process spawn to pay for. These numbers exist BEFORE the entry
 * that uses them, on purpose -- a local entry should not have to invent its
 * own timings under pressure.
 */
export const KIND_BUDGETS: Record<ProviderKind, ProviderBudget> = {
  "claude-code": { wallMs: 900_000, callMs: 300_000, reserveMs: 170_000 },
  codex: { wallMs: 900_000, callMs: 300_000, reserveMs: 170_000 },
  "gemini-cli": { wallMs: 900_000, callMs: 300_000, reserveMs: 170_000 },
  anthropic: { wallMs: 38_000, callMs: 20_000, reserveMs: 12_000 },
  openai: { wallMs: 38_000, callMs: 20_000, reserveMs: 12_000 },
  // A measured four-hour council-meeting draft takes about 20 minutes across
  // nine local-model calls. Forty minutes is a bounded whole-pipeline guard;
  // the ceiling for any one answer remains ten minutes.
  local: { wallMs: 2_400_000, callMs: 600_000, reserveMs: 60_000 },
};

/**
 * What Automatic, and the configured gateway, run on.
 *
 * Deliberately the most generous of the lot: Automatic does not know which
 * rung it will land on until it probes, and a gateway may be pointing at
 * anything from GPT-4o-mini to a local 70B. Sizing it for the fast path is
 * how every CLI draft used to die at 38 seconds.
 */
export const PIPELINE_BUDGET: ProviderBudget = {
  wallMs: 660_000,
  callMs: 180_000,
  reserveMs: 180_000,
};

/* The newest model per family, as learned by ./model-catalog.server.ts (server)
   or sent to the desk (browser). On globalThis because the built server holds
   two copies of this module. */
const RESOLVED = Symbol.for("townreporter.resolved-models");
type Holder = { [RESOLVED]?: ResolvedModels };

export function setResolvedModels(models: ResolvedModels): void {
  const holder = globalThis as Holder;
  holder[RESOLVED] = { ...holder[RESOLVED], ...models };
}

export function resetResolvedModelsForTests(): void {
  delete (globalThis as Holder)[RESOLVED];
}

function currentModel(id: TrackedEntryId): string {
  return (globalThis as Holder)[RESOLVED]?.[id] || FALLBACK_MODELS[id];
}

/**
 * An entry whose model, and so whose name, follows what its tool offers.
 * `label` names the model that will actually run, environment override included.
 * `familyLabel` carries no version.
 */
function tracked(
  entry: Omit<ProviderEntry, "id" | "label" | "familyLabel" | "model"> & { id: TrackedEntryId },
  family: string,
  suffix = "",
): ProviderEntry {
  // Descriptors, not a spread: a spread would read the getters before the
  // registry they look into exists.
  const out = {} as ProviderEntry;
  return Object.defineProperties(out, {
    ...Object.getOwnPropertyDescriptors(entry),
    familyLabel: { enumerable: true, value: `${family}${suffix}` },
    model: { enumerable: true, get: () => currentModel(entry.id) },
    label: {
      enumerable: true,
      get: () => {
        const model = providerModel(out);
        return `${modelDisplayName(model) ?? `${family} (${model})`}${suffix}`;
      },
    },
  });
}

/** The Haiku half of the Dark Desk planner split. See `plannerModelFor`. */
const claudePlannerModel = () => currentModel("claude-haiku");

const EVERY_SURFACE: Record<ProviderSurface, boolean> = {
  story: true,
  scan: true,
  "follow-up": true,
  opinion: true,
  dark: true,
  ocr: true,
  forced: true,
};

/** No menu offers these; the desk resolves them on its own. */
const NO_SURFACE: Record<ProviderSurface, boolean> = {
  story: false,
  scan: false,
  "follow-up": false,
  opinion: false,
  dark: false,
  ocr: false,
  forced: false,
};

/** OCR keeps its established vision-capable order, separate from writing. */
export const OCR_AUTOMATIC_ORDER = ["codex-balanced", "claude-sonnet"] as const;

/*
  Measured on the exact Ollama model the DeepSeek rung names: off/low/high/max,
  and an OMITTED effort means the provider default rather than "thinking off".
  Declared here rather than beside the other effort lists at the foot of the
  file because the rung entry below carries it as `efforts`.
*/
const DEEPSEEK_V4_1_FLASH_EFFORTS: readonly ModelEffort[] = ["none", "low", "high", "max"];
/* The Gemini program takes the level as the model id's suffix. */
const GEMINI_EFFORTS: readonly ModelEffort[] = ["low", "medium", "high", "xhigh"];

/**
 * Every provider this desk can be pointed at, in picker order.
 *
 * "Automatic" is NOT here. It is not a provider -- it is the instruction
 * "probe the ladder and pin whichever answers", and the ladder itself is
 * derived from `ladderRank` below. Putting it in the registry would mean
 * every consumer had to special-case an entry with no model, no budget and
 * no transport.
 */
export const PROVIDER_REGISTRY: readonly ProviderEntry[] = [
  tracked({
    id: "codex-astra",
    get detail() { return `Runs ${currentModel("codex-astra")}`; },
    kind: "codex",
    envOverrides: {},
    budget: KIND_BUDGETS.codex,
    get plannerModel() { return resolvedCodexSolModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CODEX"),
    offSwitchEnv: "TOWNREPORTER_CODEX",
    offeredFor: EVERY_SURFACE,
  }, "Codex Astra"),
  tracked({
    id: "codex-luna",
    get detail() { return `Runs ${currentModel("codex-luna")}`; },
    kind: "codex",
    envOverrides: {},
    budget: KIND_BUDGETS.codex,
    get plannerModel() { return resolvedCodexSolModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CODEX"),
    offSwitchEnv: "TOWNREPORTER_CODEX",
    offeredFor: EVERY_SURFACE,
  }, "Codex Luna"),
  tracked({
    id: "codex-balanced",
    get detail() { return `Runs ${providerModel(providerEntry("codex-balanced")!)}`; },
    optionDetail: "",
    kind: "codex",
    envOverrides: { model: "TOWNREPORTER_CODEX_TERRA_MODEL" },
    budget: KIND_BUDGETS.codex,
    get plannerModel() { return resolvedCodexSolModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CODEX"),
    offSwitchEnv: "TOWNREPORTER_CODEX",
    // Earlier refusals remain delivery failures; they were not a reason to
    // erase an otherwise available native subscription provider.
    offeredFor: EVERY_SURFACE,
    /*
      0.6.63 (Unit Y item 1) put the DeepSeek entry below ahead of Terra.
      Terra was rank 1 before this; the measured blind research bake-off (2026-09-24) put DeepSeek
      v4.1 Flash at 30.9 against Terra's 15.3 with zero wrong facts, and the
      owner's decision that followed was "make deepseek first for research and
      drafting". Terra stays a named pick on every surface.
    */
    ladderRank: 2,
    storyLadderRank: 2,
  }, "Codex Sol", " (balanced)"),
  tracked({
    id: "gemini-flash",
    detail: "Uses the Gemini program signed in to your Google Pro plan",
    optionDetail: "",
    kind: "gemini-cli",
    envOverrides: {},
    budget: KIND_BUDGETS["gemini-cli"],
    get plannerModel() { return currentModel("gemini-flash"); },
    enabled: () => true,
    offeredFor: { ...EVERY_SURFACE, ocr: false },
    efforts: GEMINI_EFFORTS,
    defaultEffort: "medium",
    // Scott, Jan 1 2027: Gemini is back in the Automatic backup order, Neon
    // (`gemini-pro`) then Helium, after Codex Sol and before Claude Sonnet.
    // A machine without the Gemini program fails the probe and skips both.
    ladderRank: 4,
    storyLadderRank: 4,
  }, "Gemini", " (Pro plan)"),
  tracked({
    id: "gemini-pro",
    detail: "Uses the Gemini program signed in to your Google Pro plan",
    optionDetail: "",
    kind: "gemini-cli",
    envOverrides: {},
    // A complete Pro-High story response measured 152.9s with agy. Keep a
    // 300s call ceiling and reserve so normal research leaves room for it;
    // Helium retains the shorter shared Gemini CLI budget above.
    budget: { wallMs: 660_000, callMs: 300_000, reserveMs: 300_000 },
    get plannerModel() { return currentModel("gemini-pro"); },
    enabled: () => true,
    offeredFor: { ...EVERY_SURFACE, ocr: false },
    efforts: GEMINI_EFFORTS,
    defaultEffort: "medium",
    ladderRank: 3,
    storyLadderRank: 3,
  }, "Gemini", " (Pro plan)"),
  tracked({
    id: "claude-fable",
    detail: "Fast",
    kind: "claude-code",
    envOverrides: {},
    budget: KIND_BUDGETS["claude-code"],
    get plannerModel() { return claudePlannerModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CLAUDE_CODE"),
    offSwitchEnv: "TOWNREPORTER_CLAUDE_CODE",
    offeredFor: EVERY_SURFACE,
  }, "Claude Fable"),
  tracked({
    id: "claude-sonnet",
    detail: "Balanced",
    kind: "claude-code",
    envOverrides: {},
    budget: KIND_BUDGETS["claude-code"],
    get plannerModel() { return claudePlannerModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CLAUDE_CODE"),
    offSwitchEnv: "TOWNREPORTER_CLAUDE_CODE",
    offeredFor: EVERY_SURFACE,
    /*
      Automatic uses any model the user has a subscription to (Scott, Oct 18
      2026). Jan 1 2027: it is FIRST for story drafts (`storyLadderRank`), and
      after DeepSeek, Codex Sol and the two Gemini rungs for everything else.
      A rung that is not ready is skipped.

      It had been off the ladder since 0.6.63 (Unit Y item 1), when the bake-off
      scored it 13.1 against DeepSeek's 30.9. That result still stands: DeepSeek
      stays first, and Claude is reached only after the rungs above it.

      Opinion is a separate ladder and keeps its own place: an editorial is the
      paper's own voice, and Sonnet is the last thing Opinion tries before a
      piece fails (0.6.52; unit U29 put DeepSeek ahead of it).
    */
    ladderRank: 5,
    storyLadderRank: 1,
    opinionLadderRank: 3,
  }, "Claude Sonnet"),
  tracked({
    id: "claude-haiku",
    detail: "Fastest",
    kind: "claude-code",
    envOverrides: {},
    budget: KIND_BUDGETS["claude-code"],
    get plannerModel() { return claudePlannerModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CLAUDE_CODE"),
    offSwitchEnv: "TOWNREPORTER_CLAUDE_CODE",
    offeredFor: EVERY_SURFACE,
  }, "Claude Haiku"),
  tracked({
    id: "codex-frontier",
    get detail() { return `Runs ${providerModel(providerEntry("codex-frontier")!)}`; },
    kind: "codex",
    envOverrides: { model: "TOWNREPORTER_CODEX_SOL_MODEL" },
    budget: KIND_BUDGETS.codex,
    // All Codex choices plan on the resolved Sol model; see `plannerModelFor`.
    get plannerModel() { return resolvedCodexSolModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CODEX"),
    offSwitchEnv: "TOWNREPORTER_CODEX",
    offeredFor: EVERY_SURFACE,
    // No ladderRank: Automatic never reaches for the frontier model on its
    // own. Choosing Sol is a decision an editor makes deliberately.
    /*
      ...but Opinion's Automatic DOES reach for it, second, behind DeepSeek
      (unit U29). 0.6.52 made Codex Sol the model an editorial was written
      with; the owner's 2026-09-30 decision put DeepSeek v4.1 Flash ahead of
      it on price and on the measured research score, and Sol stays the rung
      Opinion falls to when DeepSeek cannot answer.
    */
    opinionLadderRank: 2,
  }, "Codex Sol"),
  tracked({
    id: "claude-frontier",
    detail: "Frontier",
    /*
      `claude-code` is the kind that actually runs on the operator's machine:
      this desk is run by someone who does not keep API keys, and the local
      Claude Code login is the default brain. An install that DOES set
      ANTHROPIC_API_KEY gets the `anthropic` transport instead -- ai.ts's
      `explicitProvider` prefers the key when one exists. The budgets are the
      only thing that differ, and `effectiveBudget` resolves that from the
      transport actually chosen, not from this field.
    */
    kind: "claude-code",
    /*
      No `model` override on purpose. This option is CALLED "Claude Opus" in
      the picker, and an install that sets ANTHROPIC_MODEL to Sonnet must not
      silently make that label a lie. ANTHROPIC_MODEL still steers the
      no-explicit-choice default path in `resolveProvider()`; it does not
      redefine a named menu entry.
    */
    envOverrides: { apiKey: "ANTHROPIC_API_KEY" },
    budget: KIND_BUDGETS["claude-code"],
    get plannerModel() { return claudePlannerModel(); },
    enabled: () => notSwitchedOff("TOWNREPORTER_CLAUDE_CODE"),
    offSwitchEnv: "TOWNREPORTER_CLAUDE_CODE",
    offeredFor: EVERY_SURFACE,
  }, "Claude Opus"),
  {
    id: "local-model",
    label: "Local model",
    detail: "llama.cpp, LM Studio, or another OpenAI-compatible server",
    // The select's own line: the clause above is 56 characters, which even a
    // full-width phone select cuts. "on this computer" is the one thing the
    // option has to say -- the servers it can mean are in the help line, on
    // the Server page, and in docs/local-models.md.
    optionDetail: "on this computer",
    kind: "local",
    /*
      Same env wiring as the `configured` gateway below, on purpose. The
      operator rule (docs/local-models.md) is already "point LLM_BASE_URL at
      llama.cpp / LM Studio"; inventing LOCAL_BASE_URL / LOCAL_MODEL here
      would split one local server's configuration across two variable
      names for no reason. This entry does not add a transport -- `kind:
      "local"` already routes through the same OpenAI-compatible path as
      `openai` in ai.ts's `explicitProvider` -- it adds a NAME an editor can
      pick, on top of config that may already exist on this machine.
    */
    model: "local-model",
    baseUrl: "http://127.0.0.1:1234/v1",
    envOverrides: { model: "LLM_MODEL", baseUrl: "LLM_BASE_URL", apiKey: "LLM_API_KEY" },
    budget: KIND_BUDGETS.local,
    // No plannerModel: a local server serves one model and has never heard of
    // anyone else's identifier. Audit finding TW-001 -- see `plannerModelFor`.
    /*
      LLM_BASE_URL specifically, not "or LLM_API_KEY + LLM_MODEL" -- an entry
      NAMED "Local model" must never be ready without an actual local
      endpoint to point at. Before this, LLM_API_KEY + LLM_MODEL alone made
      this entry report itself ready, and ai.ts's `explicitProvider` used to
      resolve that case by falling back to `https://api.openai.com/v1` --
      together, an editor's "Local model" pick could silently reach OpenAI's
      paid cloud instead of a local server (audit finding "a 'local' pick can
      hit the real paid OpenAI cloud"). `ai.ts`'s `localGateway()` now
      enforces the same requirement at resolution time; this is the readiness
      half so the picker does not even offer it as ready without one.
    */
    /*
      0.6.19: OR discovery. Before this, an entry NAMED "Local model" needed
      LLM_BASE_URL set by hand even when LM Studio or Ollama was already
      running on this box with no config at all -- the out-of-the-box "first
      run comes up alive" rule failed for the exact machine it was written
      for. `localDiscoveryReachable` is set by local-models.ts's
      probes of the two default local ports; LLM_BASE_URL still wins when
      set (an operator who typed it gets exactly that endpoint, discovered
      or not).
    */
    enabled: () =>
      notSwitchedOff("TOWNREPORTER_LOCAL") &&
      (Boolean(env("LLM_BASE_URL")) || localDiscoveryReachable),
    offSwitchEnv: "TOWNREPORTER_LOCAL",
    // "Anywhere an AI acts, the editor can pick the model" -- every surface.
    offeredFor: EVERY_SURFACE,
    // No ladderRank: Automatic must not reach for this on its own. When
    // LLM_BASE_URL is set, the `configured` entry below already makes
    // Automatic pin the same server -- this is the deliberate, named pick.
  },
  {
    id: "configured",
    label: "Configured gateway",
    detail: "LLM_BASE_URL",
    kind: "openai",
    // Both are placeholders until LLM_MODEL / LLM_BASE_URL are set; this
    // entry is not offered in any picker, so nothing renders them.
    model: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    envOverrides: { model: "LLM_MODEL", baseUrl: "LLM_BASE_URL", apiKey: "LLM_API_KEY" },
    /*
      Not KIND_BUDGETS.openai (38/20/12).

      A "configured gateway" is whatever the operator pointed LLM_BASE_URL at
      -- today usually LM Studio or Ollama on the same box, which is slow in
      exactly the way the fast-HTTP numbers assume it is not. It has run on
      the generous pipeline budget since Automatic learned to pin it, and
      shrinking it here would be a silent regression for the one provider a
      local model already arrives through.
    */
    budget: PIPELINE_BUDGET,
    // No plannerModel: a gateway serves one model and has never heard of
    // anyone else's identifier. Audit finding TW-001 -- see `plannerModelFor`.
    enabled: () => Boolean(env("LLM_BASE_URL") || (env("LLM_API_KEY") && env("LLM_MODEL"))),
    /*
      Never in a picker, and not in the ladder either.

      The gateway is not a thing an editor selects by name; it is what
      Automatic pins when the operator has configured one, resolved BEFORE
      the ladder runs (see `probeProvider`). It is in the registry so its
      label, budget and env overrides live with everyone else's.
    */
    offeredFor: NO_SURFACE,
  },
  /*
    Automatic's own local rungs (0.6.63, Unit Y item 1).

    `deepseek-flash` is DeepSeek v4.1 Flash on the Ollama endpoint the live paper
    already points its "Local model" pick at; `qwen-local` is whichever model LM
    Studio has LOADED (0.6.69, Unit AL item 4 -- it named a fixed Qwen 3.6 35B
    before that). Both are `kind: "local"`, which is the same OpenAI-compatible
    transport the "Local model" entry uses -- they add no third config
    system, no new table and no new wire format. What makes two local
    endpoints coexist is exactly what this registry is for: each rung carries
    its OWN `baseUrl`, `model` and env overrides, so neither one can read
    `LLM_BASE_URL` and end up talking to the other's server (see `./ai.ts`
    `rungGateway`, which never falls back to it the way `localGateway` does
    for the entry NAMED "Local model").

    Neither rung is in PICKER_PROVIDER_IDS: an editor picks "Automatic" and
    the desk resolves which of these answers. An install that wants to
    repoint one sets its own variable (`TOWNREPORTER_DEEPSEEK_BASE_URL`,
    `TOWNREPORTER_QWEN_MODEL`), and `automaticLadder()` is the one place
    their order lives.
  */
  {
    id: "deepseek-flash",
    // Scott, Oct 19 2026: the label names the pinned build (the tag's "1017").
    label: "DeepSeek v4.1 Flash 1214",
    detail: "Ollama · research and drafting",
    // The select's own line. "Ollama · research and drafting" is a clause and
    // the label alone is 24 characters, so the pair would be 57 in a box
    // measured for 34 -- the sentence moves to the option's title and the help
    // line (see `pickerOptionText`).
    optionDetail: "Ollama",
    kind: "local",
    // D160 (Scott, Oct 19 2026): pinned to the exact Ollama tag, not the floating ":cloud".
    model: "deepseek-v4.1-flash:1214-cloud",
    // Ollama's OpenAI-compatible face. The bake-off ran this model through
    // Ollama Cloud; the endpoint is the same one `localDiscoveryReachable`
    // probes for.
    baseUrl: "http://127.0.0.1:11434/v1",
    envOverrides: {
      model: "TOWNREPORTER_DEEPSEEK_MODEL",
      baseUrl: "TOWNREPORTER_DEEPSEEK_BASE_URL",
      apiKey: "TOWNREPORTER_DEEPSEEK_API_KEY",
    },
    budget: KIND_BUDGETS.local,
    // Same shape as "Local model": ready once discovery has found a local
    // server, or once an operator has named this rung's endpoint by hand.
    // Reachability at run time is the preflight's job, not this flag's -- a
    // rung that turns out to be down makes the ladder move on.
    enabled: () =>
      notSwitchedOff("TOWNREPORTER_DEEPSEEK") &&
      (Boolean(env("TOWNREPORTER_DEEPSEEK_BASE_URL")) || localDiscoveryReachable),
    offSwitchEnv: "TOWNREPORTER_DEEPSEEK",
    /*
      Named everywhere the shared chat-model picker runs this provider:
      Story, Scan, Follow-up, Opinion and Dark Desk. It remains an Automatic
      rung as well, so every ordinary work surface can show and run the same
      exact model by name. Forced jobs pin its own endpoint and model; OCR
      requires a vision-capable model and does not offer this text provider.
    */
    offeredFor: {
      ...NO_SURFACE,
      story: true,
      scan: true,
      "follow-up": true,
      opinion: true,
      dark: true,
      forced: true,
    },
    ladderRank: 1,
    storyLadderRank: 5,
    // The one rung both ladders share, and first on each: the desk researches
    // and drafts with it, and Opinion does too.
    opinionLadderRank: 1,
    // Same list `openAiCompatibleModelEfforts` returns for this model id.
    efforts: DEEPSEEK_V4_1_FLASH_EFFORTS,
    // No plannerModel: a local server serves one model and has never heard of
    // anyone else's identifier. Audit finding TW-001 -- see `plannerModelFor`.
  },
  {
    id: "qwen-local",
    /*
      Label "Local model" because that is what the rung IS now: not a named
      35B, but whichever model this machine has loaded in LM Studio. It read
      "Qwen 3.6 35B" until 0.6.69 (Unit AL item 4) and the rename is not
      cosmetic -- the old name would be a lie the moment the owner loaded
      something else, and the rung's own skip note ("Local model skipped:
      nothing loaded in LM Studio") is built out of this label.
    */
    label: "Local model",
    detail: "on this computer",
    kind: "local",
    // No model of its own: picked at call time from what is LOADED, and the
    // resolved name is what the label and the receipt carry. See
    // `picksLoadedLocalModel` above, and `resolveRungLocalModel` in ./ai.ts.
    model: "",
    baseUrl: "http://127.0.0.1:1234/v1",
    envOverrides: {
      // A pin, not a suggestion: with this set the rung asks for this exact
      // model and is skipped unless it is loaded.
      model: "TOWNREPORTER_QWEN_MODEL",
      baseUrl: "TOWNREPORTER_QWEN_BASE_URL",
      apiKey: "TOWNREPORTER_QWEN_API_KEY",
    },
    budget: KIND_BUDGETS.local,
    enabled: () =>
      notSwitchedOff("TOWNREPORTER_QWEN") &&
      (Boolean(env("TOWNREPORTER_QWEN_BASE_URL")) || localDiscoveryReachable),
    offSwitchEnv: "TOWNREPORTER_QWEN",
    offeredFor: NO_SURFACE,
    ladderRank: 6,
    storyLadderRank: 6,
    /*
      The one rung with a LOADED requirement: LM Studio lists downloaded
      models on `/v1/models` whether or not they are in memory, so a probe
      that only asks "did the endpoint answer" would pin a draft to a model
      that then has to be paged in from disk -- which can take minutes on a
      big model. The preflight reads local-models.ts's `loaded` flag instead
      and records "Local model skipped: nothing loaded in LM Studio" in the
      job's receipt (or, when TOWNREPORTER_QWEN_MODEL pins the rung, "Local
      model skipped: not loaded").
    */
    requiresLoadedLocalModel: true,
    picksLoadedLocalModel: true,
    // No `efforts`: this exact LM Studio model id has not been measured for a
    // run-scoped reasoning setting, and this file's rule is that an
    // unmeasured model gets the provider default rather than a made-up list.
    // No plannerModel, same reason as the DeepSeek rung.
  },
];

const BY_ID = new Map(PROVIDER_REGISTRY.map((entry) => [entry.id, entry]));

export function providerEntry(id: string | undefined | null): ProviderEntry | null {
  return (id && BY_ID.get(id as ProviderId)) || null;
}

/**
 * Can this provider run a tool-using RESEARCH pass?
 *
 * A property of the transport, so it is answered here rather than by naming
 * ids anywhere: the two command-line tools have a WebSearch/WebFetch loop, and
 * an OpenAI-compatible HTTP endpoint (Ollama, llama.cpp, LM Studio, a saved
 * connection) has no tool surface on the wire at all -- there is nothing to
 * authorize and nothing to hide.
 *
 * Opinion's two-pass flow is what reads it (unit U29): a candidate whose
 * provider has no tool loop has no gathering pass to run, so it writes in ONE
 * call from the material the editor supplied, and the run says so. The
 * picker's own help sentence reads the same answer, so the editor is told
 * before they start rather than after. Both callers ask this one question.
 */
export function providerRunsToolPass(entry: ProviderEntry | null | undefined): boolean {
  return entry?.kind === "claude-code" || entry?.kind === "codex";
}

/* Fallbacks for when Codex's own model list cannot be read; measured from it
   on Jan 1 2027. */
const CODEX_LUNA_EFFORTS: readonly ModelEffort[] = ["low", "medium", "high", "xhigh", "max"];
const CODEX_6_EFFORTS: readonly ModelEffort[] = [...CODEX_LUNA_EFFORTS, "ultra"];
const CODEX_56_EFFORTS: readonly ModelEffort[] = ["none", "low", "medium", "high", "xhigh", "max"];
export const CLAUDE_CLI_EFFORTS: readonly ModelEffort[] = ["low", "medium", "high", "xhigh", "max"];
const AUTOMATIC_EFFORTS: readonly ModelEffort[] = ["low", "medium", "high", "xhigh", "max"];
const QWEN_3_8_EFFORTS: readonly ModelEffort[] = ["none"];
const QWEN_3_5_CLOUD_EFFORTS: readonly ModelEffort[] = ["none"];

function defaultsToThinkingOff(model: string | undefined | null): boolean {
  const id = model?.trim() ?? "";
  return (
    /^(?:models\/)?deepseek-v4\.1-flash(?::(?:\d{4}-)?cloud)?$/i.test(id)
    || /^(?:[\w.-]+\/)?qwen3\.8(?:[-:/]|$)/i.test(id)
    || /^(?:models\/)?qwen3\.5:397b-cloud$/i.test(id)
  );
}

/**
 * Run-scoped effort is a model capability, not an OpenAI-compatible protocol
 * capability. Unknown/custom models therefore get provider default rather
 * than a made-up portable list. DeepSeek cloud declares off/low/high/max.
 * Qwen 3.8 is deliberately narrower: its installed LM Studio endpoint was
 * measured accepting `reasoning_effort: "none"` and returning answer content,
 * while omitting the field spent the whole output budget on reasoning. No
 * unmeasured Qwen effort levels are offered.
 * LM Studio names a model with its publisher folder in front
 * ("qwen/qwen3.8-27b", "halo/qwen3.8-27b-q6-fast"); that name is still Qwen 3.8
 * (Test walk 1, Oct 12: the folder broke the match, so the draft thought and ran out of room).
 */
export function openAiCompatibleModelEfforts(
  model: string | undefined | null,
): readonly ModelEffort[] {
  const id = model?.trim() ?? "";
  if (/^(?:models\/)?deepseek-v4\.1-flash(?::(?:\d{4}-)?cloud)?$/i.test(id)) {
    return DEEPSEEK_V4_1_FLASH_EFFORTS;
  }
  if (/^(?:[\w.-]+\/)?qwen3\.8(?:[-:/]|$)/i.test(id)) return QWEN_3_8_EFFORTS;
  if (/^(?:models\/)?qwen3\.5:397b-cloud$/i.test(id)) return QWEN_3_5_CLOUD_EFFORTS;
  // Gemini's OpenAI-compatible endpoint does not declare the same effort
  // vocabulary for the saved 2.5 preset. Use its provider default safely.
  if (/^(?:models\/)?gemini-/i.test(id)) return [];
  return [];
}

/** The one label source for an effort: every picker, Models, and receipts use it.
 * DeepSeek v4.1 Flash reads "None — fastest" whatever provider id reaches it;
 * the Off wording stays only for the Qwen models that default to thinking off. */
export function modelEffortLabel(
  effort: ModelEffort,
  model?: string | null): string {
  if (effort === "none" && defaultsToThinkingOff(model) && !isDeepSeekFlashModel(model)) {
    return "Off — no extra thinking";
  }
  return MODEL_EFFORT_LABELS[effort];
}

export function isDeepSeekFlashModel(model: string | undefined | null): boolean {
  return /^(?:models\/)?deepseek-v4\.1-flash(?::(?:\d{4}-)?cloud)?$/i.test(model?.trim() ?? "");
}

/** Effort values accepted by TownReporter's transport for this choice.
 * Automatic uses the Codex/Claude intersection and revalidates after pinning.
 * OpenAI-compatible choices need their exact resolved model id; unknown
 * models return no levels and use provider default. */
export function modelEffortsFor(
  id: string | undefined | null,
  exactModel?: string | null,
): readonly ModelEffort[] {
  if (id === "auto") return AUTOMATIC_EFFORTS;
  if (typeof id === "string" && /^custom:[0-9a-f-]+$/i.test(id)) {
    return openAiCompatibleModelEfforts(exactModel);
  }
  const entry = providerEntry(id);
  if (!entry) return [];
  if (entry.efforts) return entry.efforts;
  if (entry.kind === "codex") return modelEffortsForModel(providerModel(entry));
  if (entry.kind === "claude-code") return CLAUDE_CLI_EFFORTS;
  if (entry.kind === "local" || entry.kind === "openai") {
    return openAiCompatibleModelEfforts(exactModel);
  }
  return [];
}

export function modelEffortsForModel(model: string | undefined | null): readonly ModelEffort[] {
  if (!model) return [];
  // What Codex's own list says about this exact model wins.
  const listed = (globalThis as Holder)[RESOLVED]?.codexEfforts?.[model]?.filter(isModelEffort);
  if (listed?.length) return listed;
  const [, version, family] = /^gpt-(\d+(?:\.\d+)?)-(sol|terra|luna|astra)$/i.exec(model) ?? [];
  if (!version || Number(version) < 5.6) return [];
  if (family.toLowerCase() === "luna") return CODEX_LUNA_EFFORTS;
  if (Number(version) < 6) return CODEX_56_EFFORTS;
  return model.toLowerCase() === "gpt-6.3-astra" ? [...CODEX_6_EFFORTS, "persistent"] : CODEX_6_EFFORTS;
}

/*
  Scott, Oct 24 2026 (rule 24, G25-EF-1): "The paper's DeepSeek:
  deepseek-v4.1-flash:1214-cloud, effort NONE, run inside the Claude Code CLI."
  This replaces D168 (Oct 20, "Low EVERYWHERE"), which forced every DeepSeek
  run to low whatever the editor picked. Now DeepSeek v4.1 Flash is no longer
  forced: with no pick it runs at its DEFAULT, "none" (see defaultModelEffort),
  and an effort the editor picks by hand that DeepSeek offers (low, high, max)
  wins. The Qwen models that default to thinking off are still forced to
  "none" -- they offer nothing else.
*/
function isDeepSeekRung(id: string | undefined | null, exactModel?: string | null): boolean {
  return isDeepSeekFlashModel(exactModel) || providerEntry(id)?.efforts === DEEPSEEK_V4_1_FLASH_EFFORTS;
}

function forcedEffort(id: string | undefined | null, exactModel?: string | null): ModelEffort | null {
  if (isDeepSeekRung(id, exactModel)) return null;
  const choices = modelEffortsFor(id, exactModel);
  if (choices.includes("none") && defaultsToThinkingOff(exactModel)) return "none";
  return null;
}

/**
 * The effort DeepSeek v4.1 Flash actually runs with (G25-EF-1, rule 24): the
 * editor's pick when DeepSeek offers it (none, low, high, max), otherwise
 * "none". No pick, an empty pick, or a pick DeepSeek does not offer (an
 * Automatic "medium" or "xhigh") all run at none. The relay, the HTTP road and
 * the receipt all read this one function, so what is recorded is what ran.
 */
export function deepSeekRunEffort(requested: unknown): ModelEffort {
  return typeof requested === "string" && DEEPSEEK_V4_1_FLASH_EFFORTS.includes(requested as ModelEffort)
    ? (requested as ModelEffort)
    : "none";
}

export function defaultModelEffort(
  id: string | undefined | null,
  exactModel?: string | null,
): ModelEffort | null {
  const entry = providerEntry(id);
  const choices = modelEffortsFor(id, exactModel);
  if (!choices.length) return null;
  const forced = forcedEffort(id, exactModel);
  if (forced) return forced;
  // DeepSeek v4.1 Flash's own default is "none" (rule 24, G25-EF-1).
  if (isDeepSeekRung(id, exactModel) && choices.includes("none")) return "none";
  // Automatic has no single effort: each rung runs at its own default (DeepSeek:
  // none, Codex/Claude: their provider default). Saying "Medium" here was false,
  // so Automatic (no registry entry) returns null like any unknown choice.
  if (!entry || (entry.kind !== "codex" && entry.kind !== "claude-code" && entry.kind !== "gemini-cli")) {
    return null;
  }
  /* A tool's own list may leave a level out, so the default is taken from what
     this model offers. A Gemini model's name ends in the level the tool was
     found to list for it (`newestGeminiModels`). */
  const listed = entry.kind === "gemini-cli"
    ? (GEMINI_ID.exec(providerModel(entry))?.[4] as ModelEffort | undefined)
    : undefined;
  return [listed, entry.defaultEffort, "medium", "high", "low", "xhigh"]
    .find((level): level is ModelEffort => !!level && choices.includes(level as ModelEffort))
    ?? choices[0];
}

/** The effort a picker shows: the editor's pick when this model offers it,
 * otherwise the model's own default (DeepSeek: None). */
export function pickerShownEffort(
  id: string | undefined | null,
  exactModel: string | null | undefined,
  effort: ModelEffort | null | undefined,
  options: readonly ModelEffort[] = modelEffortsFor(id, exactModel),
): ModelEffort | null {
  // A forced model (the thinking-off Qwens) shows what it runs, not the pick.
  const forced = forcedEffort(id, exactModel);
  if (forced) return forced;
  return effort && options.includes(effort) ? effort : defaultModelEffort(id, exactModel);
}

/** What an Automatic run does with thinking, named per model. Automatic has no
 * single effort (see defaultModelEffort), so the control says what each model
 * does instead of printing one false "Medium". DeepSeek runs a pick it offers
 * (Low, High, Max) and otherwise runs with thinking off (G25-EF-1). */
export function automaticEffortNote(pick: ModelEffort | null | undefined): string {
  const rest = pick
    ? `${modelEffortLabel(pick, null)} where a model offers it`
    : "each model's own default";
  const deepSeek = pick && DEEPSEEK_V4_1_FLASH_EFFORTS.includes(pick)
    ? `DeepSeek v4.1 Flash runs with ${modelEffortLabel(pick, null)}`
    : "DeepSeek v4.1 Flash runs with thinking off";
  return `Thinking effort: ${rest} (${deepSeek})`;
}

/** An effort a saved snapshot may still carry. A DeepSeek snapshot holds the
 * pick it was saved with (D168-era snapshots hold "low"), which the model
 * still lists: that value is legal and runs as saved. */
export function storedEffortIsLegal(
  id: string | undefined | null,
  stored: unknown,
  exactModel?: string | null,
): boolean {
  return typeof stored === "string" && modelEffortsFor(id, exactModel).includes(stored as ModelEffort);
}

export function modelEffort(
  id: string | undefined | null,
  value: unknown,
  exactModel?: string | null,
): ModelEffort | null {
  // Forms validate before the server resolves a newsroom's saved local/custom
  // model. Preserve a syntactically valid explicit value at that boundary;
  // `validateForcedRuntime` and the transport revalidate it against the exact
  // resolved model before sending anything.
  if (
    exactModel === undefined &&
    (id === "local-model" || (typeof id === "string" && /^custom:[0-9a-f-]+$/i.test(id)))
  ) {
    return typeof value === "string" && value in MODEL_EFFORT_LABELS
      ? (value as ModelEffort)
      : null;
  }
  const forced = forcedEffort(id, exactModel);
  if (forced) return forced;
  const choices = modelEffortsFor(id, exactModel);
  return typeof value === "string" && choices.includes(value as ModelEffort)
    ? (value as ModelEffort)
    : defaultModelEffort(id, exactModel);
}

/** The effort a run records in its receipt. A local model whose exact id declares
 * its own levels resolves through them, so no pick means that model's default
 * (DeepSeek v4.1 Flash: none). Other choices keep `modelEffort` unchanged. */
export function recordedModelEffort(
  id: string | undefined | null,
  value: unknown,
  exactModel?: string | null,
): ModelEffort | null {
  if (id === "local-model" && exactModel && modelEffortsFor(id, exactModel).length) {
    return modelEffort(id, value, exactModel);
  }
  return modelEffort(id, value);
}

/** Every entry a given picker should offer, registry order, Automatic aside. */
export function providersFor(surface: ProviderSurface): readonly ProviderEntry[] {
  const pickerOrder = new Map<string, number>(PICKER_PROVIDER_IDS.map((id, index) => [id, index]));
  return PROVIDER_REGISTRY.filter((entry) => entry.offeredFor[surface])
    .slice()
    .sort((a, b) => pickerOrder.get(a.id)! - pickerOrder.get(b.id)!);
}

/**
 * The order Automatic tries providers in.
 *
 * Static, and NOT filtered by `enabled()`: it is read at module load by
 * `AUTOMATIC_LADDER` in ./ai.ts and by the mid-run failover, both of which
 * already handle a rung that turns out to be unavailable (the probe fails and
 * the loop moves on). Filtering here would make the exported constant depend
 * on when the module happened to be imported relative to a test's env setup.
 * Use `enabledAutomaticLadder()` when a live answer is wanted.
 */
export function automaticLadder(): readonly ProviderId[] {
  return PROVIDER_REGISTRY.filter((entry) => entry.ladderRank !== undefined)
    .slice()
    .sort((a, b) => a.ladderRank! - b.ladderRank!)
    .map((entry) => entry.id);
}

/** The ladder as it stands on THIS machine right now. */
export function enabledAutomaticLadder(): readonly ProviderId[] {
  return automaticLadder().filter((id) => providerEntry(id)?.enabled());
}

/**
 * Is the research writer part of the desk's drafting ladder?
 *
 * The news skill writer (the research writer) is what drafts an ordinary news
 * lead on DeepSeek v4.1 Flash 1214 (D234); the
 * four-pass writer is only that run's fallback. So the research writer is part
 * of the ladder exactly while that rung is on it and has not been switched off.
 *
 * Deliberately the STATIC ladder, like `automaticLadder()` itself: asking a
 * live rung whether its endpoint answers would make this depend on when local
 * discovery happened to run, and the Server page's one use (F02's red row for a
 * missing Claude Code CLI) must not flake on a page load that raced discovery.
 */
export function researchWriterInDraftingLadder(
  ladder: readonly ProviderId[] = automaticLadder(),
): boolean {
  return ladder.includes("deepseek-flash") && notSwitchedOff("TOWNREPORTER_DEEPSEEK");
}

/**
 * The order OPINION's Automatic tries providers in (unit U29).
 *
 * Derived from `opinionLadderRank`, exactly the way the desk's ladder is
 * derived from `ladderRank` -- so an id is added to, reordered in or taken
 * out of Opinion's ladder by editing ONE registry entry, and every reader of
 * it (the picker's help sentence, `checkOpinionReadiness`'s copy, the
 * orchestration's fall-through, the Models screen's Opinion row and the two
 * failover sites) follows without being touched.
 *
 * Static, and not filtered by `enabled()`, for the same reason
 * `automaticLadder()` is not: the callers already cope with a rung that
 * turns out to be unavailable -- the probe fails and the loop moves on --
 * and filtering here would make an exported constant depend on when the
 * module happened to be imported relative to a test's env setup.
 */
export function opinionAutomaticLadder(): readonly ProviderId[] {
  return PROVIDER_REGISTRY.filter((entry) => entry.opinionLadderRank !== undefined)
    .slice()
    .sort((a, b) => a.opinionLadderRank! - b.opinionLadderRank!)
    .map((entry) => entry.id);
}

/**
 * The ladder a run that must name ONE exact provider fails over along: a
 * draft batch, a hand-picked daily scan, a meeting redraft.
 *
 * Deliberately NOT `automaticLadder()`. Those surfaces cannot stand on a rung:
 * `deepseek-flash` and `qwen-local` are what Automatic resolved to on the day,
 * not something an editor picked, and `validateForcedRuntime` refuses them
 * ("The selected batch model is unavailable in this build"). A plan naming one
 * would kill the run instead of moving it. Unit Y (0.6.63) changed which
 * models Automatic tries; it did not change where an explicitly chosen batch
 * moves, so this stays the order those surfaces have used since 0.6.1 --
 * Balanced, then Sonnet -- and DeepSeek and the local rung reach a batch only
 * when an editor picks them by hand. The two Gemini entries sit between Sol
 * and Sonnet, as on the writing ladder (Scott, Jan 1 2027).
 *
 * NOT the scheduled daily scan any more (0.6.64, Unit AA): a scan left on
 * Automatic resolves its policy to a rung snapshot before the job is queued
 * and then walks `automaticLadder()` itself, one hop at a time
 * (scan-model-run.ts), so its failover starts DeepSeek, then Codex Sol. A scan whose runtime was picked by hand still starts here.
 */
export const FORCED_FAILOVER_LADDER = [
  "codex-balanced",
  "gemini-pro",
  "gemini-flash",
  "claude-sonnet",
] as const satisfies readonly PickerProviderId[];

/**
 * The operator's backup model: a named server AND a named model, both set in
 * the installation's environment (TOWNREPORTER_QWEN_BASE_URL and
 * TOWNREPORTER_QWEN_MODEL).
 *
 * With both set, the Automatic ladder's "Local model" rung IS that pair. It
 * does not need the server to report a load state (llama-swap and others report
 * none, and load on demand), and a desk's saved local-model pick does not
 * replace it -- on a desk whose saved pick is the first-choice model, the
 * "backup" would otherwise be the model that just failed. It is the LAST model
 * every run moves to, because a local server often does other work and runs one
 * job at a time; only a "Local model" pick moves straight to it. With either
 * unset this is null.
 *
 * `TOWNREPORTER_QWEN=0` still switches the rung off. Server-side answer only:
 * a browser bundle has no environment and reads null.
 */
export function operatorBackupModel(): { baseUrl: string; id: string } | null {
  if (typeof process === "undefined" || !notSwitchedOff("TOWNREPORTER_QWEN")) return null;
  const baseUrl = env("TOWNREPORTER_QWEN_BASE_URL");
  const id = env("TOWNREPORTER_QWEN_MODEL");
  return baseUrl && id ? { baseUrl: trimSlash(baseUrl), id } : null;
}

/**
 * The order Automatic tries models in for a STORY DRAFT.
 *
 * Its own order, from `storyLadderRank`. Scans, Opinion, Dark Desk and meeting
 * stories never read it. `TOWNREPORTER_STORY_FIRST=qwen-local` still puts the
 * operator's own server first; it needs `operatorBackupModel()`, and a browser
 * bundle has no environment, so it reads the built-in order.
 */
export function storyLadder(): readonly ProviderId[] {
  const ladder = PROVIDER_REGISTRY.filter((entry) => entry.storyLadderRank !== undefined)
    .slice()
    .sort((a, b) => a.storyLadderRank! - b.storyLadderRank!)
    .map((entry) => entry.id);
  if (!operatorBackupModel() || env("TOWNREPORTER_STORY_FIRST") !== "qwen-local") return ladder;
  return ["qwen-local", ...ladder.filter((id) => id !== "qwen-local")];
}

/**
 * One more place that serves the same DeepSeek model. `format` is the door the
 * research writer uses there: "messages" (Anthropic) or "chat" (OpenAI), which
 * deepseek-chat-format.server.ts turns into the first.
 */
export type DeepSeekHome = { baseUrl: string; model: string; token: string; format: "messages" | "chat" };

/**
 * Every place to ask after the first refuses or cannot be reached, in order
 * (Scott, Dec 28 2026: Ollama's monthly limit was spent and every DeepSeek call
 * failed; Jan 1 2027: the second's weekly limit was spent too, and the paper
 * had room for only two: "then we have a problem with the design").
 *
 * Source 2 is TOWNREPORTER_DEEPSEEK_SECOND_*; any number more are
 * TOWNREPORTER_DEEPSEEK_SOURCE_<n>_*, asked from the lowest number up. Each
 * needs its base URL and its model, or it is not used. Each key is that
 * source's own; no source is ever sent another one's credential.
 */
export function deepSeekBackupHomes(): DeepSeekHome[] {
  const names = typeof process === "undefined" ? [] : Object.keys(process.env);
  const numbers = names
    .map((name) => /^TOWNREPORTER_DEEPSEEK_SOURCE_(\d+)_BASE_URL$/.exec(name)?.[1])
    .filter((n) => n !== undefined)
    .sort((a, b) => Number(a) - Number(b));
  return ["SECOND", ...numbers.map((n) => `SOURCE_${n}`)].flatMap((name): DeepSeekHome[] => {
    const prefix = `TOWNREPORTER_DEEPSEEK_${name}`;
    const baseUrl = env(`${prefix}_BASE_URL`);
    const model = env(`${prefix}_MODEL`);
    if (!baseUrl || !model) return [];
    // "127.0.0.1:8095/v1" is what people type. Anything that is still no address is not used.
    const address = /^https?:\/\//i.test(baseUrl) ? baseUrl : `http://${baseUrl}`;
    if (!URL.canParse(address)) return [];
    return [{
      baseUrl: address.replace(/\/+$/, "").replace(/\/v1$/, ""),
      model,
      token: env(`${prefix}_API_KEY`) || "not-needed",
      format: env(`${prefix}_FORMAT`)?.toLowerCase() === "chat" ? "chat" : "messages",
    }];
  });
}

/** One source's answers that the next one may be able to better. */
export const DEEPSEEK_TRY_NEXT: ReadonlySet<number> = new Set([401, 402, 403, 404, 429, 500, 502, 503, 504, 529]);

/** The model the operator named for this entry in the environment, if any. */
export function pinnedModel(entry: ProviderEntry): string | undefined {
  return (entry.envOverrides.model && env(entry.envOverrides.model)) || undefined;
}

/** The model id an entry should actually use, after its env override. */
export function providerModel(entry: ProviderEntry): string {
  return pinnedModel(entry) ?? entry.model;
}

/**
 * `http://127.0.0.1:1234/v1/` -> `http://127.0.0.1:1234/v1`.
 *
 * An address is compared as a string all over this desk -- the local catalog
 * keys its servers by `baseUrl`, and the Server page matches a rung's endpoint
 * against one -- so the one trailing slash an operator may or may not have
 * typed has to come off in one place, here.
 */
function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * The ADDRESS a provider's calls go to, or null for one that has none.
 *
 * `ai.ts`'s private `rungBaseUrl` was the only reader of these two sources
 * until the Server page needed to print them: it now delegates here, so the
 * address a card names and the address a call is sent to cannot drift -- the
 * same reason `providerModel` exists for the model id. Null covers the two
 * command-line tools, which reach their service through a login rather than a
 * URL, and a misconfigured install with no address at all, which is the same
 * condition `rungGateway` refuses.
 */
export function providerEndpoint(entry: ProviderEntry): string | null {
  const override = entry.envOverrides.baseUrl ? env(entry.envOverrides.baseUrl) : undefined;
  const baseUrl = override || entry.baseUrl;
  if (!baseUrl) return null;
  const trimmed = trimSlash(baseUrl);
  /*
    DEF-2: while TownReporter's own Ollama copy (port 11435) is the one that
    answers, a rung whose endpoint is the ordinary Ollama address goes there
    instead. An installation setting that names an address always wins -- the
    operator pointed somewhere on purpose.
  */
  if (!override && trimmed === OLLAMA_DEFAULT_ENDPOINT && supervisedOllamaBaseUrl) {
    return supervisedOllamaBaseUrl;
  }
  return trimmed;
}

/**
 * Does this desk look at that address on its own?
 *
 * True only for an address the desk's local-model discovery visits
 * (`DISCOVERED_LOCAL_ADDRESSES`) with nothing named by hand and discovery left
 * on. False when an installation setting named the address -- discovery probes
 * three fixed ports and LLM_BASE_URL, never an address typed for one rung --
 * and false when discovery is switched off.
 *
 * The difference is a whole sentence, not a shading: "nothing answered there"
 * is a claim about a probe that ran, and may only be said where one did. The
 * Server page prints readiness per rung and asks this first.
 */
export function providerEndpointWatched(entry: ProviderEntry): boolean {
  if (entry.envOverrides.baseUrl && env(entry.envOverrides.baseUrl)) return false;
  if (!notSwitchedOff("TOWNREPORTER_LOCAL_DISCOVERY")) return false;
  const endpoint = providerEndpoint(entry);
  return endpoint !== null && DISCOVERED_LOCAL_ADDRESSES.includes(endpoint);
}

/**
 * `TOWNREPORTER_X=0` for this entry's own switch: this installation has it off.
 *
 * The same fact `provider-login.server.ts` reports as `disabledByOperator` for
 * the two logins, and the same words are printed for both. Distinct from
 * `enabled()`, which for a local rung also says whether anything was found to
 * answer -- "the operator turned this off" and "nothing is listening" are two
 * different sentences and the Server page prints each one only where it is
 * true.
 */
export function providerSwitchedOff(entry: ProviderEntry): boolean {
  return entry.offSwitchEnv ? !notSwitchedOff(entry.offSwitchEnv) : false;
}

/**
 * The model that PLANS a Dark Desk hop, for a given chosen provider.
 *
 * Planning and judging are different jobs. The planner writes the next
 * searches and extracts entities; the synthesis decides what the evidence
 * actually shows. Measured on one real pack from a live investigation, Haiku
 * produced the same search volume as Opus (15 vs 14) and more claims (9 vs
 * 6), with the same single overconfident claim -- which the confidence clamp
 * pulls to its ceiling either way -- at a quarter of the cost:
 *
 *   Opus  $0.2836 per hop   Haiku $0.0710 per hop
 *
 * Over a 25-hop round that is $7.09 against $1.77. Synthesis and the brief
 * stay on the chosen model, because that is where the judgment concentrates.
 *
 * THE RULE, stated once: choose a planner from the SAME provider,
 * never a different provider's identifier. Claude gets Haiku; all Codex
 * entries get the resolved Sol model; everything else -- a gateway, a future
 * local model -- gets an empty string, which means "no opinion, keep the provider's own
 * model". Returning "claude-haiku-..." unconditionally is exactly what
 * audit finding TW-001 was: point LLM_BASE_URL at LM Studio and every hop
 * asked it for a Claude model it had never heard of, the call failed, and
 * the planner fell back to keyword matching without a word.
 */
export function plannerModelFor(id: string | undefined | null): string {
  const entry = providerEntry(id);
  if (!entry?.plannerModel) return "";
  if (entry.kind === "codex") return resolvedCodexSolModel();
  return entry.plannerModel;
}

/** Shared Codex planner and sign-in model, including legacy install overrides. */
export function resolvedCodexSolModel(): string {
  return (
    env("TOWNREPORTER_CODEX_SOL_MODEL")
    || env("TOWNREPORTER_CODEX_TERRA_MODEL")
    || currentModel("codex-frontier")
  );
}

/** What every tracked entry will run here, for the desk's copy of the registry. */
export function effectiveModels(): ResolvedModels {
  const codexEfforts = (globalThis as Holder)[RESOLVED]?.codexEfforts;
  return {
    ...Object.fromEntries(
      Object.keys(FALLBACK_MODELS).map((id) => [id, providerModel(providerEntry(id)!)]),
    ),
    ...(codexEfforts ? { codexEfforts } : {}),
  };
}

/**
 * TOWNREPORTER_CLAUDE_AUTH=oauth: this installation reaches Claude only through
 * the Claude Code sign-in, whatever API key the environment happens to hold.
 */
export function claudeOauthOnly(): boolean {
  return env("TOWNREPORTER_CLAUDE_AUTH")?.toLowerCase() === "oauth";
}

/** The Anthropic API key the desk may use, if any. */
export function anthropicApiKey(): string | undefined {
  return claudeOauthOnly() ? undefined : env("ANTHROPIC_API_KEY");
}

/** A paper's stored deviation from an entry's shipped defaults. */
export type ProviderOverride = {
  /** Seconds in the UI, milliseconds here. */
  callMs?: number | null;
  wallMs?: number | null;
  enabled?: boolean | null;
  /**
   * The "Local model" entry's own per-newsroom pick -- which local server
   * and which model on it -- as opposed to `enabled`/`callMs`/`wallMs`,
   * which apply to any provider. Only ever set on the `local-model` id's
   * override; see ./provider-settings.ts's `resolveLocalModelChoice`.
   */
  localModel?: { baseUrl: string; id: string } | null;
};

export type ProviderOverrides = Record<string, ProviderOverride>;

/**
 * The narrowest and widest a per-call timeout may be set to.
 *
 * Ten seconds because below that nothing but a trivial gateway reply fits and
 * an editor would only be turning their own desk off. An hour because that is
 * long enough for a 70B running on CPU to finish a 20k-token read, and short
 * enough that a wedged provider still eventually reports rather than holding
 * a lane forever.
 */
export const MIN_BUDGET_MS = 10_000;
export const MAX_BUDGET_MS = 3_600_000;

/** The same two numbers in the unit the interface uses. */
export const MIN_BUDGET_SECONDS = MIN_BUDGET_MS / 1_000;
export const MAX_BUDGET_SECONDS = MAX_BUDGET_MS / 1_000;

/**
 * Why a typed number is not acceptable, in the words the editor will read --
 * or null when it is fine.
 *
 * Refused, not silently clamped: an editor who types 5 and is shown 10 has
 * been told nothing, while an editor who types 5 and reads "between 10
 * seconds and 60 minutes" knows what the field accepts. Pure, and shared by
 * the server function and the panel, so the two can never disagree about
 * what is allowed.
 */
export function validateProviderSeconds(seconds: number): string | null {
  if (!Number.isFinite(seconds)) return "Give it a number of seconds.";
  if (seconds < MIN_BUDGET_SECONDS || seconds > MAX_BUDGET_SECONDS) {
    return `Give it between ${MIN_BUDGET_SECONDS} seconds and ${MAX_BUDGET_SECONDS} seconds (${MAX_BUDGET_SECONDS / 60} minutes).`;
  }
  return null;
}

export function clampBudgetMs(value: number): number {
  return Math.min(MAX_BUDGET_MS, Math.max(MIN_BUDGET_MS, Math.round(value)));
}

/**
 * An entry's shipped budget with the paper's override merged on top.
 *
 * A missing, null, or non-finite override is ignored -- not treated as zero.
 * `wallMs` is additionally never allowed below `callMs`: a pipeline that is
 * given less wall clock than one of its own calls cannot make that call at
 * all, and an editor raising only the per-call number should not thereby
 * break the pipeline around it.
 */
export function effectiveBudget(
  id: string | undefined | null,
  overrides?: ProviderOverrides | ProviderOverride | null,
): ProviderBudget {
  const entry = providerEntry(id);
  const base = entry ? entry.budget : PIPELINE_BUDGET;
  const override = pickOverride(id, overrides);
  if (!override) return { ...base };
  const callMs = usable(override.callMs) ? clampBudgetMs(override.callMs!) : base.callMs;
  const wallMs = usable(override.wallMs) ? clampBudgetMs(override.wallMs!) : base.wallMs;
  return { wallMs: Math.max(wallMs, callMs), callMs, reserveMs: base.reserveMs };
}

function usable(value: number | null | undefined): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function pickOverride(
  id: string | undefined | null,
  overrides?: ProviderOverrides | ProviderOverride | null,
): ProviderOverride | null {
  if (!overrides) return null;
  const asSingle = overrides as ProviderOverride;
  if ("callMs" in asSingle || "wallMs" in asSingle || "enabled" in asSingle) return asSingle;
  return (id && (overrides as ProviderOverrides)[id]) || null;
}

/**
 * Is this provider switched on for this paper?
 *
 * Two independent switches, and BOTH have to be on. The environment one is
 * the operator's ("this machine does not have Codex"); the override one is
 * the editor's ("do not offer this on our desk"). Neither can turn on what
 * the other turned off, because they are answering different questions.
 */
export function providerEnabled(
  id: string | undefined | null,
  overrides?: ProviderOverrides | null,
): boolean {
  const entry = providerEntry(id);
  if (!entry) return false;
  if (!entry.enabled()) return false;
  const override = pickOverride(id, overrides);
  return override?.enabled !== false;
}
