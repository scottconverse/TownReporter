/*
  The picker lists, derived -- not typed out.

  Every option below comes from PROVIDER_REGISTRY (./provider-registry.ts).
  This module's job is now the small amount of picker-specific vocabulary the
  registry does not own: "Automatic" (which is a ladder, not a provider), the
  normalising functions that turn an untrusted stored string back into a valid
  choice, and the sentences the desk shows under each selection.
*/

import {
  PROVIDER_REGISTRY,
  RETIRED_PROVIDER_IDS,
  automaticLadder,
  isAutomaticChoiceId,
  isAutomaticRungId,
  opinionAutomaticLadder,
  operatorBackupModel,
  providerRunsToolPass,
  providersFor,
  providerEntry,
  providerModel,
  storyLadder,
  OCR_AUTOMATIC_ORDER,
  type AutomaticChoiceId,
  type AutomaticRungId,
  type PickerProviderId,
  type ProviderSurface,
} from "./provider-registry.ts";
import { GEMINI_ID } from "./model-catalog.ts";
import { LOCAL_MODEL_UNCONFIGURED, localServerName } from "./preflight.ts";

export type ModelChoiceOption = {
  value: StoryModelChoice;
  label: string;
  detail: string;
  /** The short half-line a select can show, when `detail` is a clause. */
  optionDetail?: string;
};

/**
 * The longest option text a picker select is known to show without clipping.
 *
 * Measured, not guessed (Unit P item 7): in the 375px walk the narrowest
 * select that carries a model choice had a 260px text box, and there the
 * 30-character "Automatic — Recommended ladder" measured 222px. 34 keeps
 * that 38px of headroom and still leaves room for a wider glyph mix. The
 * shipped options are asserted against this in
 * scripts/model-picker-render.test.mjs, so a new provider with a sentence
 * for a detail fails there instead of reaching a screenshot.
 */
export const PICKER_OPTION_TEXT_MAX = 34;

/**
 * The arrow between hops in a Story job's failover trail ("<reason> → <model>").
 * Written by appendStoryFailoverNote; read by the writer bar. Older rows use
 * " -> ", which the reader still accepts.
 */
export const FAILOVER_TRAIL_SEPARATOR = " → ";

/**
 * The text a picker option shows.
 *
 * A native `<select>` clips the selected option's text at its content box;
 * no CSS wraps or ellipsizes it, because the browser draws the closed
 * control. An owner screenshot of "Automatic — Recommende" on the Scan page
 * is that clip (0.6.63, Unit P item 7): the compact select's text box was
 * 191px and the line needed 222px. The box is wider now (styles.css) and a
 * provider whose `detail` is a whole clause declares `optionDetail`, the
 * short half-line, instead of pushing the sentence into the control.
 */
export function pickerOptionText(option: ModelChoiceOption): string {
  const detail = option.optionDetail ?? option.detail;
  const text = detail ? `${option.label} — ${detail}` : option.label;
  // Model names come from the tools, so their length is not ours to set. A
  // line that would clip keeps the name; the title carries the rest.
  return text.length > PICKER_OPTION_TEXT_MAX ? option.label : text;
}

/**
 * The same line in full, for the option's `title`.
 *
 * Shortening the visible text must not lose the sentence: an editor who
 * hovers the option (or the select, which wears the selected option's full
 * line) reads exactly what the long detail said.
 */
export function pickerOptionTitle(option: ModelChoiceOption): string {
  return option.detail ? `${option.label} — ${option.detail}` : option.label;
}

/**
 * Not a provider: an instruction to probe the ladder and pin whatever
 * answers. It is prepended to every picker rather than living in the
 * registry, because it has no model, no budget and no transport of its own.
 *
 * The select line stays the measured 30-character "Automatic — Recommended
 * ladder" (Unit P item 7: a longer line is clipped on the control that decides
 * what a run spends), and `detail` names the ladder it means, read from the
 * registry, so hovering the option says what Automatic will try.
 */
const AUTOMATIC: ModelChoiceOption = {
  value: "auto",
  label: "Automatic",
  get detail() { return `Recommended ladder for stories: ${ladderSentence(storyLadder())}. Other work starts with ${ladderSentence(automaticLadder().slice(0, 1))}`; },
  optionDetail: "Recommended ladder",
};

/**
 * The row a stored value is shown on (D273).
 *
 * The desk used to offer two rows for one model -- "Codex Sol 6.1 (balanced)"
 * and "Codex Sol 6.1" -- both running gpt-6.1-sol. Two labels for one model
 * made the picker ask a question the desk cannot answer ("which Sol?"), so
 * the menu now carries the single "Codex Sol 6.1" row. A job, newsroom or
 * assignment row written before that still holds `codex-balanced`, and a
 * native `<select>` whose value is in no option renders EMPTY -- which reads
 * as "no model chosen". This alias shows such a stored value on the one Sol
 * row. It is a DISPLAY alias: it never calls `onChange`, so the stored value
 * changes only when the editor picks.
 */
export function pickerRowValue(value: string): string {
  return value === "codex-balanced" ? "codex-frontier" : value;
}

export function modelChoicesFor(surface: ProviderSurface): readonly ModelChoiceOption[] {
  return [
    AUTOMATIC,
    ...providersFor(surface)
      /*
        D273: one row per model. `codex-balanced` and `codex-frontier` are the
        same model at the same effort under two labels, so only the frontier
        row is offered; a stored `codex-balanced` is drawn on it by
        `pickerRowValue` above. The registry entry stays (Automatic's ladder
        and every stored row still resolve it), and so does
        `PICKER_PROVIDER_IDS`, which server-side membership checks read.
      */
      .filter((entry) => entry.id !== "codex-balanced")
      // Read through, never copied: the name follows the model that runs.
      .map((entry) => ({
        value: entry.id as StoryModelChoice,
        get label() { return entry.label; },
        get detail() { return entry.detail; },
        optionDetail: entry.optionDetail,
      })),
  ];
}

export const STORY_MODEL_CHOICES: readonly ModelChoiceOption[] = modelChoicesFor("story");

/**
 * One complete model list for every rendered ModelPicker. A provider that
 * cannot run a particular kind of job remains visible in the same position;
 * ModelPicker disables it with the surface-specific readiness explanation.
 * The order follows the existing surface lists, with newly named providers
 * appended when their first offering appears.
 */
const SHARED_PICKER_SURFACES: readonly ProviderSurface[] = [
  "story",
  "scan",
  "follow-up",
  "opinion",
  "dark",
  "ocr",
  "forced",
];

export const SHARED_MODEL_CHOICES: readonly ModelChoiceOption[] = Array.from(
  new Map(
    SHARED_PICKER_SURFACES
      .flatMap((surface) => modelChoicesFor(surface))
      .map((option) => [option.value, option] as const),
  ).values(),
);

export type CustomModelChoice = `custom:${string}`;
/**
 * Every value a job may store. Automatic's own rungs are in the union even
 * though no menu shows them: a job Automatic pinned to the DeepSeek or Qwen
 * rung has to be able to hold that id, and the mid-run failover answers with
 * one (`planAutomaticFailover` returns `storyModelChoice(rung)`).
 */
export type StoryModelChoice = "auto" | PickerProviderId | AutomaticRungId | CustomModelChoice;
/** Preserve explicit custom intent, including stale IDs. Server resolution validates
 * ownership and availability; invalid custom picks must never become Automatic. */
export function isCustomModelChoice(value: unknown): value is CustomModelChoice {
  return typeof value === "string" && value.startsWith("custom:");
}
export type EffectiveStoryModelChoice = StoryModelChoice | "configured";

/*
  Opinion's own ladder, derived from the registry -- not typed out here.

  It reads: DeepSeek v4.1 Flash, then Codex Sol, then Claude Sonnet. The
  owner's decision of 2026-09-30 replaced the earlier written product
  decision that Opinion's Automatic was Codex Sol then Claude Sonnet only
  ("use deepseek ... deepseek is the best model at the lowest price we have");
  the ORDER lives on the registry entries (`opinionLadderRank`), beside the
  desk's own `ladderRank`, so this constant -- and every sentence and failover
  list that reads it -- cannot drift from what Automatic actually walks.

  DeepSeek is the one rung the two ladders share, and it is first on each: the
  desk researches and drafts with it, and so does Opinion. Codex Sol and
  Claude Sonnet stay Opinion's own; the LM Studio rung and the configured
  gateway are never on this ladder, because an editorial is the paper's voice
  and is written by a named subscription (or Ollama Cloud) model.
*/
export const OPINION_AUTOMATIC_LADDER: readonly Exclude<OpinionModelChoice, "auto">[] =
  opinionAutomaticLadder().filter((id): id is AutomaticChoiceId => isAutomaticChoiceId(id));

/** The order an Opinion run really walks on this server: the list above, with
 * the operator's backup model at the end when one is configured.
 * Read at run time, so server code calls this and the browser's copy does not. */
export function opinionRunLadder(): typeof OPINION_AUTOMATIC_LADDER {
  if (!operatorBackupModel()) return OPINION_AUTOMATIC_LADDER;
  return [...OPINION_AUTOMATIC_LADDER, "qwen-local"];
}

/**
 * What Opinion's picker opens on, and what an omitted or unreadable choice
 * becomes: Automatic.
 *
 * Unit U29 (owner decision 2026-09-30) made DeepSeek v4.1 Flash Opinion's
 * first rung; U29b then made it the DEFAULT, which is the other half of the
 * same decision ("use deepseek ... keep the picker regardless"). It used to
 * be a pinned Codex Sol, and that quietly made the owner's choice reach only
 * the editors who opened the picker: an editor who pressed Write without
 * touching it ran Sol, and on a desk whose Ollama answered but whose Codex
 * was signed out, the page said "this desk cannot write yet" while a model
 * that worked sat one menu item away.
 *
 * Automatic is the default on the other two surfaces that offer it -- Story
 * (`desk.index.tsx`) and Scan (`desk.scan.tsx`) both open on "auto" -- so this
 * is also the desk saying the same thing in the same way. The picker is
 * unchanged and an editor's saved pick is honoured as it always was: this is
 * only what a run does when nobody has said otherwise.
 *
 * It is read in three places, all of them "nobody has chosen": the Opinion
 * page's initial state (`desk.opinion.tsx`), `opinionModelChoice`'s fallback
 * for an id this build no longer offers, and the readiness/start server
 * functions' validator when the client sends no choice at all
 * (`opinion.ts`).
 */
export const DEFAULT_OPINION_MODEL = "auto" as const;
/**
 * Dark Desk's Automatic ladder, which is Automatic's ladder (0.6.63, Unit Y
 * item 1).
 *
 * It used to be a typed-out Terra -> Sonnet tuple. That made Dark Desk the one
 * Automatic surface the owner's decision did not reach -- and Dark Desk is the
 * surface that researches most, so "DeepSeek first for research and drafting"
 * was exactly the order it was not walking. Derived now, so the two lists
 * cannot drift: `probeDarkProvider` spreads this one, and the mid-round
 * failover passes it to `planAutomaticFailover`.
 *
 * Terra is still on it, in the registry's position, right after DeepSeek; the
 * local rung is last. Opus and Astra remain explicit choices for an editor who wants
 * them.
 */
export const DARK_AUTOMATIC_LADDER: readonly string[] = automaticLadder();
/**
 * Opinion uses the same complete list as every other ModelPicker. Its
 * Automatic ladder and assignment defaults remain Opinion-specific.
 *
 * DeepSeek remains the first rung on Opinion's and the general (not story
 * draft) Automatic ladders. Naming it directly on Story, Scan, Follow-up and Dark Desk gives
 * those screens the same choice path Opinion already had. OCR and forced
 * single-runtime work keep it visible but disabled because that rung is not
 * offered for those jobs.
 */
export const OPINION_MODEL_CHOICES: readonly ModelChoiceOption[] = modelChoicesFor("opinion");

/**
 * Dark Desk's picker. 0.6.2: before this, Dark Desk called the model with no
 * choice at all -- `grokChat` with no `choice` option, which silently used
 * whatever `resolveProvider()` happened to return. It is the same list Story
 * gets, because every provider that can draft can also dig.
 */
export const DARK_MODEL_CHOICES: readonly ModelChoiceOption[] = modelChoicesFor("dark");
export const OCR_MODEL_CHOICES: readonly ModelChoiceOption[] = modelChoicesFor("ocr");

/**
 * Whether a picker choice names a reader OCR can actually try.
 *
 * The shared picker deliberately keeps every model visible, including text
 * providers such as DeepSeek. The Dark Desk's PDF reader used to hand that
 * visible file choice to OCR anyway, where the server refused it, or printed
 * "Automatic" although the file picker showed a named model. This is the one
 * pure answer both the reader's initial choice and its warning use.
 */
export function ocrModelCanReadImages(value: unknown): boolean {
  if (value === "auto") return true;
  if (isCustomModelChoice(value)) return true;
  const row = pickerRowValue(String(value ?? ""));
  return providersFor("ocr").some((entry) => entry.id === row);
}

export type OcrReaderModelChoice = {
  /** The choice the reader will actually send. */
  choice: StoryModelChoice;
  /** The unsupported pick that caused the Automatic fallback, if any. */
  fallbackFrom: StoryModelChoice | null;
  /** A full sentence for the screen, or null when the choice can read pages. */
  note: string | null;
};

/**
 * The Dark Desk PDF reader's default: use the file's picker model when it can
 * read page images. A text-only file model remains clearly named, but the
 * reader sends Automatic instead and names OCR's own fallback order on screen.
 */
export function ocrReaderModelChoice(value: unknown): OcrReaderModelChoice {
  const requested = storyModelChoice(value);
  if (ocrModelCanReadImages(requested)) {
    return { choice: requested, fallbackFrom: null, note: null };
  }
  return {
    choice: "auto",
    fallbackFrom: requested,
    note: `${modelChoiceLabel(requested, "ocr")} cannot read page images. This PDF reader will use Automatic instead: ${ladderSentence(OCR_AUTOMATIC_ORDER)}, then a local vision model if one is available.`,
  };
}
/**
 * Automatic is offered for every model work surface, including batch and OCR.
 * The run records the ladder rung it actually reaches.
 * The SCHEDULED daily scan is no longer one of these as of 0.6.64 (Unit AA):
 * it has its own list -- the story/scan list, Automatic included, which is what
 * `scope="scan"` renders -- and the server resolves Automatic to a rung before
 * the job is queued.
 */
export const FORCED_MODEL_CHOICES: readonly ModelChoiceOption[] = modelChoicesFor("forced");

export type OpinionModelChoice = StoryModelChoice;
export type DarkModelChoice = StoryModelChoice;
/**
 * Server-side choices for forced jobs. The shared UI still shows the same
 * full list, with providers outside this set disabled; Automatic resolves and
 * records its exact provider/model before work begins.
 *
 * OCR uses this list so the server accepts Automatic or a named provider that
 * can read a scanned page. It is deliberately narrower than the shared UI.
 */
export type ForcedModelChoice = Exclude<StoryModelChoice, AutomaticRungId>;

/**
 * Turn an untrusted stored string back into a choice a job may hold.
 *
 * `isAutomaticChoiceId` rather than the STORY list, because Automatic's own
 * rungs are not options in any menu: a job Automatic pinned to
 * `deepseek-flash` has to keep that id when it is read back, or the mid-run
 * failover re-probes the ladder from the top and can land on the very rung
 * that just failed. A retired id is not in either list, so a stored Grok
 * choice still normalises to Automatic.
 */
export function storyModelChoice(value: unknown): StoryModelChoice {
  if (isCustomModelChoice(value)) return value;
  return isAutomaticChoiceId(value) ? value : "auto";
}

/** The provider Automatic actually selected, persisted for the whole queued run. */
export function effectiveStoryModelChoice(value: unknown): EffectiveStoryModelChoice {
  return value === "configured" ? "configured" : storyModelChoice(value);
}

/**
 * Turn an untrusted stored string back into a choice Opinion may hold.
 *
 * A value Opinion's menu offers -- including the DeepSeek rung, which is the
 * one entry that is both a name and a rung (unit U29) -- is kept exactly as
 * stored. Anything else becomes `DEFAULT_OPINION_MODEL`, which since U29b is
 * Automatic: the same answer Story and Dark give an unreadable choice, and
 * the honest one, because Automatic is what the desk would have run had the
 * editor never picked. It used to fall to a pinned Codex Sol, which meant a
 * stored value nobody could read quietly spent on the frontier model.
 */
export function opinionModelChoice(value: unknown): OpinionModelChoice {
  if (isCustomModelChoice(value)) return value;
  // A stored `codex-balanced` (D273) loads on the one Codex Sol row, exactly
  // as the picker shows it; it is the same model and effort either way.
  const row = typeof value === "string" ? pickerRowValue(value) : value;
  // A run that moved to the operator's backup has to read back as that.
  if (row === "qwen-local" && operatorBackupModel()) return row;
  return OPINION_MODEL_CHOICES.some((choice) => choice.value === row)
    ? (row as OpinionModelChoice)
    : DEFAULT_OPINION_MODEL;
}

/** Same narrowing as Opinion's, against the Dark list. */
export function darkModelChoice(value: unknown): DarkModelChoice {
  if (isCustomModelChoice(value)) return value;
  const row = typeof value === "string" ? pickerRowValue(value) : value;
  return DARK_MODEL_CHOICES.some((choice) => choice.value === row)
    ? (row as DarkModelChoice)
    : "auto";
}

export function shouldHydrateDarkModel(
  selectedInvestigationId: number,
  detailInvestigationId: number,
  lastModelChoice: unknown,
  status: unknown,
): boolean {
  return (
    selectedInvestigationId === detailInvestigationId &&
    (lastModelChoice != null || status !== "investigating")
  );
}

export function modelChoiceLabel(value: unknown, scope: ProviderSurface = "story", connection?: { name: string; modelId: string | null } | null): string {
  if (isCustomModelChoice(value)) return connection ? `${connection.name} (${connection.modelId ?? "no model"})` : "Custom API connection";
  if (value === "configured") return providerEntry("configured")?.label ?? "Configured gateway";
  // D273: a stored `codex-balanced` now shows on the one Codex Sol row, so it
  // is named the way that row is named wherever a choice is printed.
  const row = typeof value === "string" ? pickerRowValue(value) : value;
  for (const surface of [scope, "story", "scan", "follow-up", "opinion", "dark", "ocr", "forced"] as const) {
    const match = modelChoicesFor(surface).find((choice) => choice.value === row);
    if (match) return match.label;
  }
  // A rung is in no menu, so the loop above cannot label one -- and "Automatic"
  // would be a lie on the line the editor reads to find out which model wrote
  // the draft. Read it from the registry instead.
  if (isAutomaticRungId(value)) return providerEntry(value)?.label ?? value;
  return "Automatic";
}

/**
 * Does a model id a run recorded name the registry model `registryModel`? The
 * recorded id may carry a ":tag" the registry does not ("deepseek-v4.1-flash"
 * ran as "deepseek-v4.1-flash:cloud"), or a date snapshot after the model
 * ("claude-opus-5-5-20261001"); either side's tag is dropped before comparing.
 */
function servesRecordedModel(registryModel: string, recordedId: string): boolean {
  // A Gemini effort suffix is how hard the same model thought, not another model.
  const bare = (id: string) => id.replace(/:[^:]*$/, "").replace(GEMINI_ID, "$1");
  const model = bare(registryModel);
  const recorded = bare(recordedId);
  if (recorded === model) return true;
  return recorded.startsWith(`${model}-`) && /^\d+$/.test(recorded.slice(model.length + 1));
}

/**
 * The model a PAST run's screen names: the Last draft line, the evidence line,
 * the job cards, the scan's last run. A run that recorded the model that served
 * it names that model: the label of the choice that ran when that choice serves
 * the model ("claude-opus-5-5-20261001" -> "Claude Opus 5.5"); else the label of
 * the only registry entry that serves it ("deepseek-v4.1-flash" ->
 * "DeepSeek v4.1 Flash"); else the raw id ("claude-opus-5", or "gpt-6.1-sol"
 * when two choices share it, because the id alone cannot say which one ran).
 * A run that recorded none -- every run before the desk recorded one, and every
 * reconcile or scan run -- names the choice without a version ("Claude Opus"),
 * because the desk never saw which version ran. A local model or a custom
 * connection already names its own model in `choiceLabel`, so it keeps that.
 */
export function pastRunModelName(input: {
  choice: unknown;
  actualModelId?: string | null;
  choiceLabel: string;
}): string {
  const { choice, choiceLabel } = input;
  if (isCustomModelChoice(choice) || choice === "local-model") return choiceLabel;
  const actualModelId = input.actualModelId?.trim();
  if (!actualModelId) {
    return (typeof choice === "string" ? providerEntry(choice)?.familyLabel : undefined) ?? choiceLabel;
  }
  // Two choices can serve one model id (codex-balanced and codex-frontier both
  // run gpt-6.1-sol), so the choice that ran names it before the registry does.
  const choiceEntry = typeof choice === "string" ? providerEntry(choice) : null;
  if (choiceEntry && servesRecordedModel(providerModel(choiceEntry), actualModelId)) return choiceLabel;
  const owners = PROVIDER_REGISTRY.filter((entry) => servesRecordedModel(providerModel(entry), actualModelId));
  return owners.length === 1 ? owners[0].label : actualModelId;
}

/**
 * The note an existing newsroom or job gets when it holds a choice this build
 * no longer offers, or null when it holds anything else.
 *
 * 0.6.63 (Unit Y item 4) retired SuperGrok from every model picker and from
 * Automatic; GR-C then removed Grok (xAI) as a provider entirely -- the
 * connection, the transport and the registry entry are gone. A stored retired
 * id therefore normalises to Automatic -- see `storyModelChoice` -- and this is
 * the sentence that says so out loud, so an editor who chose it does not read
 * the change as the desk forgetting.
 *
 * The list is `RETIRED_PROVIDER_IDS` rather than one hardcoded string, so a
 * provider retired in future gets the same treatment by being added there. The
 * wording names Grok because that is the only id on it and the editor needs to
 * know WHICH choice went away and what to do next.
 */
export function retiredModelChoiceNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!(RETIRED_PROVIDER_IDS as readonly string[]).includes(value)) return null;
  return "Grok (SuperGrok) has been removed from TownReporter, so this falls back to Automatic. Choose another model on the Models screen.";
}

/**
 * The Automatic ladder, in words: "DeepSeek v4.1 Flash, Local model, Codex Sol
 * 6.1 (balanced), then Claude Sonnet 5.5".
 *
 * Read from the registry rather than typed out, so a reordered or retired
 * rung cannot leave this sentence describing a ladder that no longer exists
 * -- which is exactly what happened when Zen and Local Qwen were removed
 * from the ladder in 0.6.1 and three help strings still named them.
 */
function ladderSentence(ladder: readonly string[] = automaticLadder()): string {
  const labels = ladder.map((id) => providerEntry(id)?.label ?? id);
  if (labels.length === 0) return "nothing (no model is set up)";
  if (labels.length === 1) return labels[0];
  return `${labels.slice(0, -1).join(", ")}, then ${labels[labels.length - 1]}`;
}

/**
 * The extra sentence a ladder containing a local rung needs, or "".
 *
 * LM Studio lists a downloaded model on `/v1/models` whether or not it is in
 * memory, and paging a 35B in from disk can take minutes, so Automatic only
 * uses such a rung when it is ALREADY loaded (the preflight skips it
 * otherwise -- see `requiresLoadedLocalModel`). The picker has to say that
 * out loud, or "tries the local model second" reads as a promise the desk
 * will load one. Read from the registry, so neither the sentence nor this rule
 * can drift from which rungs actually carry the requirement.
 *
 * 0.6.69 (Unit AL item 4): the second sentence was added because the rung no
 * longer names a model. It writes with whatever is loaded, and an operator who
 * switched models for other work needs to read that off the page rather than
 * guess which one a scheduled draft just used.
 */
function loadedRungNote(ladder: readonly string[] = automaticLadder()): string {
  return ladder.some((id) => providerEntry(id)?.requiresLoadedLocalModel)
    ? " A model on this computer is used only when it is already loaded. The desk writes with whichever one is loaded."
    : "";
}

/**
 * A rung's name in plain words on the Server page.
 *
 * A rung that has to be LOADED is named by location, not by the picker's model
 * id: "the model on this computer if it is loaded" is the thing the operator
 * can go and check, where naming one exact model invites reading the sentence
 * as a promise that the desk will page that model in.
 *
 * 0.6.69 (Unit AL item 4): this used to take the first word of the label and
 * glue the detail onto it ("Qwen" + "on this computer"), which only worked
 * while the label led with a family name. The rung's label is "Local model"
 * now -- it names no model of its own -- so the first-word trick would have
 * produced "Local on this computer if it is loaded".
 */
function plainRungName(id: string): string {
  const entry = providerEntry(id);
  if (!entry) return id;
  if (entry.picksLoadedLocalModel) return `the model ${entry.detail} if it is loaded`;
  if (!entry.requiresLoadedLocalModel) return entry.label;
  return `${entry.label.split(" ")[0]} ${entry.detail} if it is loaded`;
}

/**
 * The Automatic order in plain words, for the Server page's Writing models
 * panel (0.6.63, Unit Y item 5): "Automatic uses DeepSeek v4.1 Flash first,
 * then the model on this computer if it is loaded, then Codex Terra." The
 * middle rung reads that way since 0.6.69 (Unit AL item 4): it names no model
 * of its own, because it runs whatever LM Studio has loaded.
 *
 * Read from `automaticLadder`, like every other sentence the desk shows about
 * Automatic, so a reordered or retired rung cannot leave the Server page
 * describing a ladder the desk no longer walks. The Server page prints the
 * story order (`storyLadder`) beside it; the two differ since Jan 1 2027.
 */
export function automaticOrderSentence(ladder: readonly string[] = automaticLadder()): string {
  const names = ladder.map(plainRungName);
  if (names.length === 0) return "Automatic has no writing model set up on this machine.";
  const [first, ...rest] = names;
  return rest.length === 0
    ? `Automatic uses ${first}.`
    : `Automatic uses ${first} first, then ${rest.join(", then ")}.`;
}

/**
 * The sentence under the picker.
 *
 * Automatic's story/scan/dark wording names the ladder in the order it is
 * actually tried, read from the registry, so removing or reordering a rung
 * cannot leave the help text describing a ladder that no longer exists.
 */
export function modelChoiceHelp(value: unknown, scope: ProviderSurface = "story"): string {
  if (isCustomModelChoice(value))
    return "Prefers this custom API connection. If it has a technical failure, the unfinished call can move to the next ready writing model; a content refusal stops the run. Your provider's usage charges may apply.";
  const options = modelChoicesFor(scope);
  // D273: a stored `codex-balanced` reads the one Codex Sol row's help.
  const row = typeof value === "string" ? pickerRowValue(value) : value;
  const normalized = options.some((choice) => choice.value === row)
    ? (row as StoryModelChoice)
    : scope === "forced"
      ? options[0]?.value
      : "auto";
  const selected = options.find((choice) => choice.value === normalized) ?? options[0];
  if (!selected) return "No model is available for this surface.";
  /*
    OCR is a page-image job, not a writing job. Its named choices need their
    own words; otherwise the picker described a reader as a writer and said a
    technical failure could move an unfinished call to another writing model.
  */
  if (scope === "ocr") {
    if (selected.value === "auto") {
      return `Uses ${ladderSentence(OCR_AUTOMATIC_ORDER)} first, then the selected local vision model if one is available. If a provider cannot read the page, OCR moves to the next ready reader.`;
    }
    if (selected.value === "local-model") {
      return `Uses the selected Ollama or on-device model to read page images when it is marked vision. If it cannot read the page, this reader falls back to Automatic: ${ladderSentence(OCR_AUTOMATIC_ORDER)}, then another local vision model if one is available.`;
    }
    return `Uses ${selected.label} to read page images. If it cannot read a page, OCR moves to the next ready reader.`;
  }
  if (selected.value === "local-model") {
    return "Uses the selected Ollama or on-device model for this run. If it is unavailable, the run stops instead of silently switching providers.";
  }
  if (selected.value !== "auto") {
    /*
      Unit U29 said a model with no web tools writes in ONE call from the
      material the editor supplied, and the picker said so before the run.
      Unit U30 kept the one writing call and took the "unresearched" half away:
      the desk runs its own bounded research pass first (searching, opening and
      capturing pages through the Dark Desk's machinery) and the same no-tool
      provider plans its queries and reads its captures back. So the sentence
      the editor reads now describes research that happens, rather than its
      absence. Read from the same registry answer the pair dispatch turns on
      (`providerRunsToolPass`), so sentence and behaviour cannot drift. "Local
      model" has already returned above with its own wording; this is the
      DeepSeek rung and anything like it.
    */
    if (scope === "opinion" && !providerRunsToolPass(providerEntry(selected.value))) {
      return `Prefers ${selected.label} for this run. It has no web search of its own, so the desk searches and reads the sources for it before the editorial is written. If it has a technical failure, the unfinished call can move to the next ready writing model; a content refusal stops the run.`;
    }
    return `Prefers ${selected.label} for this run. If it has a technical failure, the unfinished call can move to the next ready writing model; a content refusal stops the run.`;
  }
  if (scope === "opinion") {
    /*
      "ready provider" rather than "signed-in provider" since unit U29: the
      first rung on this ladder is DeepSeek v4.1 Flash on an Ollama endpoint,
      which is reached over HTTP and is never signed in to. The sentence is
      read from the registry ladder, so reordering a rung cannot leave it
      describing an order the desk no longer walks.
    */
    return `Tries ${ladderSentence(OPINION_AUTOMATIC_LADDER)}. If one reaches a usage limit or has a technical failure, the editorial moves to the next ready provider. A provider refusal stops the run.`;
  }
  if (scope === "dark") {
    return `Uses your configured gateway when set; otherwise tries ${ladderSentence(DARK_AUTOMATIC_LADDER)}.${loadedRungNote(DARK_AUTOMATIC_LADDER)} Planning uses the selected provider's faster planning model. If the first provider's login has lapsed or synthesis does not respond in time, only the unfinished stage moves to the next provider.`;
  }
  /*
    0.6.64 (Unit AA) item 2: the Scan picker offers Automatic now, and a
    scheduled run cannot mean what Story's sentence means. A story resolves
    Automatic at call time, so "your configured gateway when set" is a promise
    the transport can keep; the daily scan stores the model it WILL run on in
    its reservation and run record before the job is queued, so Automatic is
    resolved up front and pinned to one rung (`resolveAutomaticForcedRuntime`,
    src/lib/news/forced-runtime.server.ts) -- the run record then names which
    one ran. Saying "configured gateway" here would promise a model the run
    record never mentions.
  */
  if (scope === "scan") {
    return `Uses ${ladderSentence()} for each scheduled run and records which one ran.${loadedRungNote()} If the first provider reaches a usage limit, becomes unavailable, loses its login, or does not respond in time, the unfinished call moves to the next. A content refusal stops the run.`;
  }
  return `Uses your configured gateway when set; otherwise a story draft tries ${ladderSentence(storyLadder())}. Meeting stories and evidence checks start with ${ladderSentence(automaticLadder().slice(0, 1))}.${loadedRungNote()} If the first provider reaches a usage limit, becomes unavailable, loses its login, or does not respond in time, the unfinished call moves to the next. A content refusal stops the run.`;
}

/**
 * Recreate the choice the editor made for the latest Story run.
 *
 * Automatic is resolved to a concrete provider before it is stored on the
 * job, so reading only `model_choice` makes a reopened Story page pretend the
 * editor explicitly chose that provider. `model_choice_source` preserves the
 * distinction. This keeps Redraft on the visible choice that produced the
 * current draft while still showing Automatic when the ladder made the pick.
 */
export function rememberedStoryModelChoice(value: unknown, source: unknown): StoryModelChoice {
  return source === "auto" ? "auto" : storyModelChoice(value);
}

/**
 * Rewrites the generic "no model configured at all" message into Opinion's
 * own guidance. `candidate` says WHICH rung was being probed when that
 * happened -- defaulting to "claude-frontier" keeps existing call sites that
 * omit the candidate compatible.
 *
 * Before `candidate` existed, this rewrote to "Open Claude Code ... and sign
 * in" unconditionally, so a "local-model" pick with no LLM_BASE_URL set at
 * all reported an unrelated Claude sign-in instruction instead of naming the
 * setting that would actually fix it (audit finding "Opinion 'Local model'
 * pick silently uses Claude" also named this exact symptom). A local-model
 * failure that is specifically "nothing is configured" now gets the SAME
 * `LOCAL_MODEL_UNCONFIGURED` sentence Story and Scan's preflight show (see
 * ./preflight.ts) -- one wording for "you picked Local model and nothing is
 * there," everywhere the desk says it. Any other local-model failure
 * (unreachable server, rejected credentials) is already specific and passes
 * through untouched.
 *
 * Unit U29 added the DeepSeek rung's own sentence. It is an Ollama endpoint
 * rather than a sign-in, so the fix is a server on this machine (or naming
 * that rung's own address) and the sentence says exactly that: the generic
 * copy names Claude Code and Codex logins, and neither is what is missing.
 */
export function opinionProviderProblem(
  error: string,
  candidate: OpinionModelChoice = "claude-frontier",
): string {
  if (!/AI is not available/i.test(error)) return error;
  if (candidate === "local-model") return LOCAL_MODEL_UNCONFIGURED;
  /*
    UNIT U24 -- THE MESSAGE NAMES OPINION'S OWN MODELS.

    It used to hand the generic "AI is not available. No model is set up yet:
    open Claude Code or Codex on this machine and log in, or set LLM_BASE_URL"
    straight through for the rungs Opinion actually walks. On the stand-in
    editorial day that appeared on /desk/opinion minutes after the desk had
    written a draft with DeepSeek, so the desk looked as though it could not
    see its own writer. Nothing was broken -- Opinion's Automatic walked a
    ladder of its own and the message never said WHOSE models it meant.

    So each rung names itself and the one step that fixes it, and
    `checkOpinionReadiness` adds the sentence that says which models Opinion
    has at all (see `opinionModelUniverse`). Every other failure -- an
    unreachable server, a rejected login -- is already specific and passes
    through untouched.
  */
  if (candidate === "deepseek-flash") {
    return "Opinion can write with DeepSeek v4.1 Flash, and its Ollama server is not answering on this machine: start Ollama (or set TOWNREPORTER_DEEPSEEK_BASE_URL to its address), then try again.";
  }
  if (candidate === "codex-frontier") {
    return `Opinion can write with ${modelChoiceLabel(candidate, "opinion")}, and Codex is not set up on this machine: open Codex and log in.`;
  }
  if (candidate === "claude-frontier" || candidate === "claude-sonnet") {
    return "Opinion can write with Claude, and Claude Code is not signed in on this machine: open Claude Code and sign in.";
  }
  return error;
}

/**
 * The option label a local model gets in the picker: its id, plus "loaded" /
 * "thinking off" / "vision" whichever apply — e.g. "gemma4:12b · loaded ·
 * vision". A pure function (no JSX), kept in this module rather than
 * model-picker.tsx so it can be unit-tested directly: this repo has no
 * component-rendering test harness (no jsdom/testing-library dependency,
 * and `node --test`'s type-stripping cannot parse JSX), so the picker's
 * render behavior is pinned here instead of through a DOM assertion.
 */
export function localModelOptionLabel(model: {
  id: string;
  loaded: boolean | null;
  thinking: boolean;
  vision: boolean;
  cloud?: boolean;
  contextLength?: number | null;
}): string {
  const contextMillions = model.contextLength ? model.contextLength / 1_000_000 : 0;
  const context = contextMillions >= 1 ? `${Number(contextMillions.toFixed(1))}M context` : null;
  const suffix = [
    model.cloud ? "Ollama Cloud" : null,
    context,
    model.loaded ? "loaded" : null,
    model.thinking ? "thinking off" : null,
    model.vision ? "vision" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return suffix ? `${model.id} · ${suffix}` : model.id;
}

/*
  ---------------------------------------------------------------------------
  Unit BB: showing what is loaded, and never loading a model
  ---------------------------------------------------------------------------
*/

/**
 * The stored value behind the picker's first local option, "Use whatever is
 * loaded".
 *
 * It is a sentinel -- `*` in both halves of the pick, the same shape every
 * other pick has -- rather than a new column or a new table: `base_url` and
 * `model_id` in `newsroom_local_model_choices` are plain `text not null` with
 * no value constraint, and `cleanLocalModelInput` (request-input.ts) stores
 * any two non-empty strings. So no migration, and `readProviderOverrides` /
 * `resolveLocalModelChoice` recognize it here and resolve it to a real model
 * before it can reach a call. Nothing that talks to a server ever sees `*`.
 *
 * `*` also survives the picker's own `split(" ")` round trip as the option
 * value `"* *"`, and cannot collide with a stored pick: a real one always has
 * a server address in `baseUrl`.
 */
export const USE_LOADED_LOCAL_MODEL = "*";

/** What the option says. Deliberately a sentence, not a model id. */
export const USE_LOADED_LOCAL_MODEL_LABEL = "Use whatever is loaded";

export function isUseLoadedLocalModelPick(
  pick: { baseUrl?: string | null; id?: string | null } | null | undefined,
): boolean {
  return Boolean(pick && pick.baseUrl === USE_LOADED_LOCAL_MODEL && pick.id === USE_LOADED_LOCAL_MODEL);
}

/**
 * Whether an id names an Ollama model that runs on Ollama's HOSTED service
 * rather than on this computer. The marker is a trailing `cloud` word after
 * `:`, `.` or `-` -- the `name:cloud` tag Ollama documents, plus the hosted
 * catalog's `model-1.2-cloud` / `model.1.2.cloud` shapes. Same test
 * `local-models.ts` sets its catalog `cloud` flag with.
 */
function isHostedCloudModelId(id: string): boolean {
  return /[:.-]cloud$/i.test(id);
}

/**
 * Item 1: the local option text leads with the id and says which models are
 * loaded and which are HOSTED cloud models -- those spend credits, so the
 * option has to say so before it is picked. `loaded === null` (a server
 * reporting no load state) says nothing; unknown is not unloaded. The cloud
 * marker is the model's own `cloud` flag OR the id alone, since this module is
 * client-safe and cannot import the catalog's flag.
 */
export function localModelOptionText(model: {
  id: string;
  loaded: boolean | null;
  cloud?: boolean;
}): string {
  const cloud = model.cloud === true || isHostedCloudModelId(model.id);
  const qualifiers = [
    cloud ? "cloud · spends credits" : null,
    model.loaded === true ? "loaded" : null,
  ].filter(Boolean);
  return qualifiers.length ? `${model.id} · ${qualifiers.join(" · ")}` : model.id;
}

/**
 * Item 1: loaded models first inside each server group, then the rest, by id
 * within each group. Stable and non-mutating -- the catalog array belongs to
 * `local-models.ts` and the next refresh re-reads it.
 */
export function sortLocalModelsForPicker<T extends { id: string; loaded: boolean | null }>(models: T[]): T[] {
  const byId = (a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return models
    .slice()
    .sort((a, b) => (a.loaded === true) === (b.loaded === true) ? byId(a, b) : a.loaded === true ? -1 : 1);
}

/** How the shown pick was arrived at. `resolveLocalModelChoice` owns this. */
export type LocalModelSource = "stored" | "loaded" | "default";

/**
 * Item 1's help line, in words: is the shown model loaded now, not loaded, or
 * a cloud model -- and for the other two sources, which model will actually
 * run and why.
 *
 * The picker renders the selected model's own metadata, so this takes the
 * catalog entry rather than reaching into `local-models.ts` (which is
 * `.server.ts` and cannot be imported by a component).
 */
export function localModelSelectionHelp(input: {
  model: { id: string; loaded: boolean | null; cloud: boolean } | null;
  /** The catalog's kind for the server that model is on, e.g. "lmstudio". */
  serverKind: string | null;
  source: LocalModelSource;
}): string {
  const server = input.serverKind ? localServerName(input.serverKind) : "the local server";

  if (input.source === "loaded") {
    return input.model
      ? `Uses whichever model is loaded when the run starts — currently ${input.model.id}. The desk never loads a model for you.`
      : "Nothing is loaded in LM Studio or Ollama right now, so a run picked now will stop and say so. The desk never loads a model for you.";
  }

  if (input.source === "default") {
    return `Nothing is loaded in LM Studio or Ollama right now, so this run will use ${input.model?.id ?? "the shipped default"} instead. Load a model and pick Use whatever is loaded to run it here.`;
  }

  const model = input.model;
  if (!model) return "";
  if (model.cloud) {
    return `This model runs on Ollama's hosted service, not on this computer, so nothing needs loading. It needs an internet connection.`;
  }
  if (model.loaded === true) {
    return `This model is loaded in ${server} now, so it answers right away.`;
  }
  if (model.loaded === false) {
    // Same tail as the refusal a run gives (preflight.ts), so the picker and
    // the error say the same thing about the same situation.
    return `This model is not loaded in ${server} now, so a run that picks it stops before the call. Load it there, or pick Use whatever is loaded.`;
  }
  return `${server} does not report which models are loaded, so TownReporter cannot tell whether this model is in memory. The first call can take a minute or more.`;
}
