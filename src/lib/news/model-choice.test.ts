import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DARK_AUTOMATIC_LADDER,
  DEFAULT_OPINION_MODEL,
  effectiveStoryModelChoice,
  darkModelChoice,
  pastRunModelName,
  localModelOptionLabel,
  modelChoiceLabel,
  modelChoiceHelp,
  modelChoicesFor,
  OPINION_MODEL_CHOICES,
  FORCED_MODEL_CHOICES,
  opinionModelChoice,
  opinionProviderProblem,
  PICKER_OPTION_TEXT_MAX,
  pickerOptionText,
  pickerOptionTitle,
  pickerRowValue,
  rememberedStoryModelChoice,
  retiredModelChoiceNote,
  STORY_MODEL_CHOICES,
  storyModelChoice,
  shouldHydrateDarkModel,
} from "./model-choice.ts";
import { LOCAL_MODEL_UNCONFIGURED } from "./preflight.ts";
import { isOfferedForJob, jobModelOptions } from "./model-assignments.ts";
import { RETIRED_PROVIDER_IDS, automaticLadder, storyLadder, providersFor } from "./provider-registry.ts";

const STORY_VALUES = [
  "auto",
  "codex-astra",
  "codex-frontier",
  "codex-luna",
  "gemini-flash",
  "gemini-pro",
  "claude-fable",
  "claude-frontier",
  "claude-sonnet",
  "claude-haiku",
  "local-model",
  "deepseek-flash",
] as const;

/**
 * Automatic's own rungs: not options in any menu, but valid on a job row
 * (0.6.63, Unit Y item 1). A job Automatic pinned to one has to keep it.
 */
const RUNG_VALUES = ["deepseek-flash", "qwen-local"] as const;

/*
  D273: `codex-balanced` and `codex-frontier` are the same model under two
  labels. The menu now offers one row; a stored job, newsroom or assignment row
  written before that still holds `codex-balanced` and must keep loading.
*/
const STORED_BALANCED = "codex-balanced" as const;

describe("model choice contract", () => {
  it("offers every named subscription model in the shared Story picker", () => {
    assert.deepEqual(
      STORY_MODEL_CHOICES.map((choice) => choice.label),
      [
        "Automatic",
        "Codex Astra 6.3",
        "Codex Sol 6.2",
        "Codex Luna 6",
        "Gemini Helium (Pro plan)",
        "Gemini Neon (Pro plan)",
        "Claude Fable 5.2",
        "Claude Opus 5.6",
        "Claude Sonnet 5.6",
        "Claude Haiku 5.5",
        "Local model",
        "DeepSeek v4.1 Flash 1214",
      ],
    );
  });
  it("runs Automatic on DeepSeek, then balanced Codex, Gemini Neon, Gemini Helium, Claude Sonnet, then Local model", () => {
    assert.deepEqual([...automaticLadder()], [
      "deepseek-flash",
      "codex-balanced",
      "gemini-pro",
      "gemini-flash",
      "claude-sonnet",
      "qwen-local",
    ]);
    // Claude Sonnet is on it (Scott, Oct 18 2026: Automatic uses any model the
    // user has a subscription to). The local model is last (Jan 1 2027). The
    // frontier Codex stays off it.
    assert.ok(!automaticLadder().includes("codex-frontier"));
  });
  it("writes story drafts in their own order: Claude Sonnet first, then the local model last", () => {
    assert.deepEqual([...storyLadder()], [
      "claude-sonnet",
      "codex-balanced",
      "gemini-pro",
      "gemini-flash",
      "deepseek-flash",
      "qwen-local",
    ]);
  });
  it("never converts a missing or malformed custom connection into Automatic", () => {
    for (const value of ["custom:", "custom:deleted", "custom:untrusted/input"]) {
      for (const normalize of [storyModelChoice, opinionModelChoice, darkModelChoice]) {
        assert.equal(normalize(value), value);
      }
    }
  });
  it("preserves an explicit saved API connection in every workflow without changing built-in choices", () => {
    const choice = "custom:2ff67746-9c53-465d-9d63-fb96a7ec1175";
    for (const normalize of [
      storyModelChoice,
      opinionModelChoice,
      darkModelChoice,
      effectiveStoryModelChoice,
    ]) {
      assert.equal(normalize(choice), choice);
    }
    assert.match(modelChoiceLabel(choice), /custom api/i);
    assert.match(modelChoiceHelp(choice), /technical failure/i);
    assert.doesNotMatch(modelChoiceHelp(choice), /tries Claude/);
    assert.deepEqual(
      STORY_MODEL_CHOICES.map((option) => option.value),
      STORY_VALUES,
    );
  });
  it("ignores stale Dark Desk detail, then hydrates when the selected file's detail arrives", () => {
    assert.equal(shouldHydrateDarkModel(8, 7, "codex-balanced", "briefed"), false);
    assert.equal(shouldHydrateDarkModel(8, 8, null, "investigating"), false);
    assert.equal(shouldHydrateDarkModel(8, 8, "codex-balanced", "investigating"), true);
    assert.equal(shouldHydrateDarkModel(8, 8, null, "briefed"), true);
  });

  it("keeps unique Story values in the intended order with Automatic first", () => {
    const values = STORY_MODEL_CHOICES.map((choice) => choice.value);
    assert.deepEqual(values, STORY_VALUES);
    assert.equal(new Set(values).size, values.length);
    assert.equal(STORY_MODEL_CHOICES[0].label, "Automatic");
    assert.match(STORY_MODEL_CHOICES[0].detail, /recommended/i);
  });

  /* The shared picker names the same models on every work surface. */
  it("offers the same named choices on every picker surface", () => {
    const opinionValues = OPINION_MODEL_CHOICES.map((choice) => choice.value);
    assert.deepEqual(opinionValues, STORY_MODEL_CHOICES.map((choice) => choice.value));
    assert.deepEqual(opinionValues, STORY_VALUES);
    for (const surface of ["scan", "follow-up", "dark"] as const) {
      assert.ok(
        providersFor(surface).some((entry) => entry.id === "deepseek-flash"),
        `${surface} must offer the shared DeepSeek choice`,
      );
    }
    assert.ok(STORY_MODEL_CHOICES.some((choice) => choice.value === "deepseek-flash"));
    assert.ok(providersFor("forced").some((entry) => entry.id === "deepseek-flash"));
    assert.ok(!providersFor("ocr").some((entry) => entry.id === "deepseek-flash"));

    const deepseek = OPINION_MODEL_CHOICES.find((choice) => choice.value === "deepseek-flash")!;
    assert.equal(deepseek.label, "DeepSeek v4.1 Flash 1214");
    assert.equal(pickerOptionText(deepseek), "DeepSeek v4.1 Flash 1214 — Ollama");
    assert.ok(
      pickerOptionText(deepseek).length <= PICKER_OPTION_TEXT_MAX,
      "the option must fit the measured select box",
    );
    assert.match(pickerOptionTitle(deepseek), /research and drafting/);
    // A pick that says DeepSeek says DeepSeek back: not Automatic, and not the
    // page default Codex Sol 6.2.
    assert.equal(opinionModelChoice("deepseek-flash"), "deepseek-flash");
    assert.equal(modelChoiceLabel("deepseek-flash", "opinion"), "DeepSeek v4.1 Flash 1214");
    assert.match(modelChoiceHelp("deepseek-flash", "opinion"), /Prefers DeepSeek v4.1 Flash 1214/);
  });

  /*
    Unit U29: the editor is told BEFORE the run that a DeepSeek editorial is
    written in one call from the material they supplied. Unit U30 kept the
    "no web search of its own" half and replaced the "no gathering pass ran"
    half: the desk now researches for it, and the sentence says so. The
    sentence is read from the same registry answer the pair dispatch turns on
    (`providerRunsToolPass`), so it cannot describe a flow the desk does not
    run.
  */
  it("says a no-web-tools pick is researched by the desk, and says it only where that is true", () => {
    const help = modelChoiceHelp("deepseek-flash", "opinion");
    assert.match(help, /no web search of its own/);
    assert.match(help, /the desk searches and reads the sources for it/);
    assert.doesNotMatch(help, /no gathering pass runs/, "the desk researches for this writer now");

    // The two CLIs DO run their own gathering pass, so their help says nothing
    // of the sort -- read from their registry kind, not from a list of ids.
    for (const choice of ["claude-frontier", "codex-frontier"] as const) {
      const cliHelp = modelChoiceHelp(choice, "opinion");
      assert.match(cliHelp, /Prefers/);
      assert.doesNotMatch(cliHelp, /the desk searches and reads the sources for it/, choice);
    }
  });

  /*
    The Models screen's "Assign models to jobs" row for Opinion draws its menu
    from this same list (`jobModelOptions("opinion")` in ./model-assignments.ts),
    so DeepSeek being here is what makes it selectable there.
  */
  it("is selectable as Opinion's assignment in the Models screen", () => {
    assert.ok(jobModelOptions("opinion").some((option) => option.value === "deepseek-flash"));
    assert.ok(isOfferedForJob("opinion", "deepseek-flash"));
    // Ordinary story writing may name the shared rung; forced OCR still may not.
    assert.ok(isOfferedForJob("story-draft", "deepseek-flash"));
    assert.ok(!isOfferedForJob("ocr", "deepseek-flash"));
  });

  /*
    UNIT U29b -- OPINION OPENS ON AUTOMATIC.

    The owner's decision D18d was "use deepseek ... keep the picker
    regardless". Unit U29 made DeepSeek the ladder's first rung; U29b makes
    Automatic the page's default, so the decision reaches the editor who never
    touches the picker instead of only the one who opens it.

    The other half of the same test is the half that must NOT change: an
    editor's own saved choice is honoured exactly as it was.
  */
  it("defaults Opinion to Automatic, and still honours an editor's own pick", () => {
    assert.equal(DEFAULT_OPINION_MODEL, "auto");
    // "Nobody has chosen" -- an omitted field from the client, or a stored id
    // this build cannot read -- means Automatic, not a pinned model.
    assert.equal(opinionModelChoice(undefined), "auto");
    assert.equal(opinionModelChoice(null), "auto");
    assert.equal(opinionModelChoice(""), "auto");
    assert.equal(opinionModelChoice("not-a-model"), "auto");
    assert.equal(opinionModelChoice("qwen-local"), "auto", "the LM Studio rung is not an Opinion pick");
    // ...and every real pick survives, including the rung Opinion names.
    for (const choice of OPINION_MODEL_CHOICES) {
      assert.equal(opinionModelChoice(choice.value), choice.value, `${choice.value} must load as itself`);
    }
    assert.equal(opinionModelChoice("codex-frontier"), "codex-frontier");
    assert.equal(
      modelChoiceLabel(opinionModelChoice("codex-frontier"), "opinion"),
      "Codex Sol 6.2",
      "a saved explicit Codex choice still loads as Codex",
    );
    // Story and Scan already default this way; Opinion agreeing is the point.
    assert.equal(STORY_MODEL_CHOICES[0]?.value, "auto");
    assert.equal(OPINION_MODEL_CHOICES[0]?.value, "auto");
  });

  it("derives the forced list from its registry and offers Automatic first", () => {
    /*
      D273: the one Codex Sol row is `codex-frontier`; `codex-balanced` is still
      a registry entry (Automatic's rung and the stored value old rows hold)
      but no menu draws it, so it is the one provider the menu list leaves out.
    */
    assert.deepEqual(
      FORCED_MODEL_CHOICES.slice(1).map((choice) => choice.value),
      providersFor("forced")
        .map((entry) => entry.id)
        .filter((id) => id !== STORED_BALANCED),
    );
    assert.equal(FORCED_MODEL_CHOICES[0]?.value, "auto");
    assert.equal(modelChoiceLabel(STORED_BALANCED, "forced"), "Codex Sol 6.2");
  });

  /*
    D273: ONE row per model. Two labels for gpt-6.2-sol asked the editor a
    question the desk cannot answer, so the "story" menu carries exactly one
    "Codex Sol 6.2" option and no `(balanced)` second row. The registry entry
    and `PICKER_PROVIDER_IDS` are unchanged, and a stored `codex-balanced` is
    shown on that one row by `pickerRowValue` (tested just below).
  */
  it("offers one Codex Sol row and no codex-balanced option on the story surface", () => {
    const sol = modelChoicesFor("story").filter((option) => option.label.startsWith("Codex Sol 6.2"));
    assert.equal(sol.length, 1, "one Sol row");
    assert.equal(sol[0].value, "codex-frontier");
    assert.doesNotMatch(sol[0].label, /\(balanced\)/);
    assert.ok(
      !modelChoicesFor("story").some((option) => option.value === STORED_BALANCED),
      "no menu option carries the old balanced value",
    );
  });

  it("shows a stored codex-balanced on the one Codex Sol row without changing other values", () => {
    assert.equal(pickerRowValue(STORED_BALANCED), "codex-frontier");
    assert.equal(pickerRowValue("codex-frontier"), "codex-frontier");
    assert.equal(pickerRowValue("deepseek-flash"), "deepseek-flash");
    assert.equal(pickerRowValue("auto"), "auto");
    // The stored value itself still resolves, so an old job keeps running Sol.
    assert.equal(storyModelChoice(STORED_BALANCED), STORED_BALANCED);
    assert.equal(opinionModelChoice(STORED_BALANCED), "codex-frontier");
    assert.equal(modelChoiceLabel(STORED_BALANCED), "Codex Sol 6.2");
    // A saved Models-page assignment written before D273 stays usable.
    assert.equal(isOfferedForJob("story-draft", STORED_BALANCED), true);
  });

  it("round-trips every valid Story choice and defaults invalid input safely", () => {
    for (const value of [...STORY_VALUES, ...RUNG_VALUES]) {
      assert.equal(storyModelChoice(value), value);
    }
    for (const invalid of [undefined, null, "", "codex", "local; rm", 0, {}, []]) {
      assert.equal(storyModelChoice(invalid), "auto");
    }
  });

  it("labels a pinned rung by the registry name the editor reads", () => {
    // "Automatic" would be a lie on the line the editor reads to find out.
    assert.equal(modelChoiceLabel("deepseek-flash"), "DeepSeek v4.1 Flash 1214");
    /*
      0.6.69 (Unit AL item 4): the LM Studio rung names no model of its own --
      it runs whatever is loaded -- so its label is the bare "Local model".
      The model that actually wrote the draft reaches the page from the probe
      and the job receipt instead, as "Local model (<name>)".
    */
    assert.equal(modelChoiceLabel("qwen-local"), "Local model");
  });

  it("falls a stored Grok choice back to Automatic and says the provider was removed", () => {
    /*
      GR-C removed Grok (xAI) as a provider. A row stored by an older build
      still holds the id, and it must keep LOADING -- as Automatic, with the
      note that says why. The note no longer mentions a sign-in, because there
      is no sign-in: the connection and its transport are gone.
    */
    assert.equal(modelChoiceLabel("grok-oauth"), "Automatic");
    assert.equal(storyModelChoice("grok-oauth"), "auto");
    /*
      Unit U29b: all three normalisers now answer the same thing for a value
      nobody can read. Opinion used to fall to a pinned Codex Sol 6.2, so a stored
      id from an older build spent on the frontier model without anyone
      choosing it; Automatic is what the desk would have run anyway.
    */
    assert.equal(opinionModelChoice("grok-oauth"), "auto");
    assert.equal(darkModelChoice("grok-oauth"), "auto");
    assert.equal(
      retiredModelChoiceNote("grok-oauth"),
      "Grok (SuperGrok) has been removed from TownReporter, so this falls back to Automatic. Choose another model on the Models screen.",
    );
    // Every id on the retired list gets the same note, so a future retirement
    // does not need this function edited again.
    for (const value of RETIRED_PROVIDER_IDS) assert.ok(retiredModelChoiceNote(value));
    for (const value of [...STORY_VALUES, ...RUNG_VALUES, undefined, null, "custom:x"]) {
      assert.equal(retiredModelChoiceNote(value), null);
    }
    // Retired means retired: no menu offers it on any surface.
    for (const surface of ["story", "scan", "follow-up", "opinion", "dark", "ocr", "forced"] as const) {
      assert.ok(!providersFor(surface).some((entry) => entry.id === "grok-oauth"));
    }
  });

  it("normalises stored 'local' and 'zen' choices (from old jobs) to Automatic", () => {
    // Zen and Local Qwen were removed from the picker 2026-09-02. A job queued
    // before the removal can still have "local" or "zen" persisted for it; that
    // must fall back to Automatic exactly like any other unrecognized value.
    assert.equal(storyModelChoice("local"), "auto");
    assert.equal(storyModelChoice("zen"), "auto");
  });

  it("preserves Automatic's configured-gateway selection for the whole queued run", () => {
    assert.equal(effectiveStoryModelChoice("configured"), "configured");
    assert.equal(effectiveStoryModelChoice("codex-balanced"), "codex-balanced");
    assert.equal(effectiveStoryModelChoice("not-a-provider"), "auto");
    assert.equal(modelChoiceLabel("configured"), "Configured gateway");
  });

  it("restores the editor's visible Story choice from the latest job", () => {
    assert.equal(rememberedStoryModelChoice("claude-frontier", "auto"), "auto");
    assert.equal(rememberedStoryModelChoice("codex-frontier", "editor"), "codex-frontier");
    assert.equal(rememberedStoryModelChoice("local-model", "editor"), "local-model");
  });

  it("round-trips Opinion choices and defaults missing or invalid input to Automatic", () => {
    for (const value of [
      "auto",
      "claude-frontier",
      "codex-frontier",
      "local-model",
      "deepseek-flash",
    ] as const) {
      assert.equal(opinionModelChoice(value), value);
    }
    // D273: a stored `codex-balanced` loads on the one Codex Sol row.
    assert.equal(opinionModelChoice(STORED_BALANCED), "codex-frontier");
    for (const invalid of ["local", "zen", "codex", "grok-oauth", undefined, null, {}]) {
      assert.equal(opinionModelChoice(invalid), "auto");
    }
  });

  it("maps every valid value to its visible label and invalid input to Automatic", () => {
    for (const choice of STORY_MODEL_CHOICES) {
      assert.equal(modelChoiceLabel(choice.value), choice.label);
    }
    assert.equal(modelChoiceLabel("not-a-model"), "Automatic");
    assert.equal(modelChoiceLabel(undefined), "Automatic");
  });

  it("explains each automatic order and technical fallback for explicit choices", () => {
    assert.equal(
      modelChoiceHelp("auto"),
      "Uses your configured gateway when set; otherwise a story draft tries Claude Sonnet 5.6, Codex Sol 6.2 (balanced), Gemini Neon (Pro plan), Gemini Helium (Pro plan), DeepSeek v4.1 Flash 1214, then Local model. Meeting stories and evidence checks start with DeepSeek v4.1 Flash 1214. A model on this computer is used only when it is already loaded. The desk writes with whichever one is loaded. If the first provider reaches a usage limit, becomes unavailable, loses its login, or does not respond in time, the unfinished call moves to the next. A content refusal stops the run.",
    );
    assert.equal(
      modelChoiceHelp("auto", "opinion"),
      "Tries DeepSeek v4.1 Flash 1214, Codex Sol 6.2, then Claude Sonnet 5.6. If one reaches a usage limit or has a technical failure, the editorial moves to the next ready provider. A provider refusal stops the run.",
    );
    /*
      0.6.63 (Unit Y item 1). Dark Desk's Automatic ladder used to be a typed
      out Terra -> Sonnet tuple, so the owner's "DeepSeek first for research"
      decision did not reach the surface that does the most research. It is the
      registry ladder now, and this sentence is read from it -- including the
      half-line that says a rung on this computer is used only when it is
      already loaded.
    */
    assert.equal(
      modelChoiceHelp("auto", "dark"),
      "Uses your configured gateway when set; otherwise tries DeepSeek v4.1 Flash 1214, Codex Sol 6.2 (balanced), Gemini Neon (Pro plan), Gemini Helium (Pro plan), Claude Sonnet 5.6, then Local model. A model on this computer is used only when it is already loaded. The desk writes with whichever one is loaded. Planning uses the selected provider's faster planning model. If the first provider's login has lapsed or synthesis does not respond in time, only the unfinished stage moves to the next provider.",
    );
    assert.equal(
      modelChoiceHelp("codex-frontier"),
      "Prefers Codex Sol 6.2 for this run. If it has a technical failure, the unfinished call can move to the next ready writing model; a content refusal stops the run.",
    );
  });

  it("tells the daily-scan picker what Automatic does for a scheduled run", () => {
    /*
      0.6.64 (Unit AA) item 2. The Scan picker now OFFERS Automatic, so the
      sentence under it has to describe what a scheduled run actually does.
      It cannot be Story's: a scheduled run stores the model it will run on in
      its reservation and run record BEFORE the job is queued, so it pins one
      rung instead of leaving "your configured gateway" to be read at call
      time. Read from the same ladder sentence every other surface uses, so a
      reordered or retired rung cannot leave this wording behind.
    */
    const help = modelChoiceHelp("auto", "scan");
    assert.match(help, /DeepSeek v4.1 Flash 1214, Codex Sol 6\.2 \(balanced\), Gemini Neon \(Pro plan\), Gemini Helium \(Pro plan\), Claude Sonnet 5\.6, then Local model/);
    assert.match(help, /records which one ran/i);
    assert.doesNotMatch(help, /configured gateway/i);
    /*
      The select's own line is unchanged: it is the measured 30-character
      "Automatic — Recommended ladder" (Unit P item 7 -- a longer line is
      clipped on the control that decides what a run spends), and the ladder
      it means stays reachable as the option's title.
    */
    const automatic = STORY_MODEL_CHOICES.find((choice) => choice.value === "auto");
    assert.ok(automatic, "the story/scan list must offer Automatic");
    assert.ok(pickerOptionText(automatic!).length <= PICKER_OPTION_TEXT_MAX);
    assert.match(
      pickerOptionTitle(automatic!),
      /stories: Claude Sonnet 5\.6, Codex Sol 6\.2 \(balanced\), Gemini Neon \(Pro plan\), Gemini Helium \(Pro plan\), DeepSeek v4\.1 Flash 1214, then Local model\. For other work: DeepSeek v4\.1 Flash 1214, Codex Sol 6\.2 \(balanced\), Gemini Neon \(Pro plan\), Gemini Helium \(Pro plan\), Claude Sonnet 5\.6, then Local model/,
    );
  });

  it("walks Dark Desk's Automatic down the same ladder as Story and Scan", () => {
    /*
      0.6.63, Unit Y item 1: "Ladder for every Automatic surface that drafts or
      researches ... Dark Desk". Dark's ladder is derived, not typed out, so a
      rung added, removed or reordered for Story cannot leave Dark Desk -- or
      `probeDarkProvider`'s loop, which spreads this list -- describing a
      different order.
    */
    assert.deepEqual(
      [...DARK_AUTOMATIC_LADDER],
      [...automaticLadder()],
      "Dark Desk's Automatic ladder must be the registry's, in order",
    );
    assert.equal(DARK_AUTOMATIC_LADDER[0], "deepseek-flash");
  });

  it("names the local model in every picker and says an unavailable selection stops", () => {
    assert.equal(modelChoiceLabel("local-model"), "Local model");
    assert.equal(
      modelChoiceHelp("local-model"),
      "Uses the selected Ollama or on-device model for this run. If it is unavailable, the run stops instead of silently switching providers.",
    );
    assert.equal(
      modelChoiceHelp("local-model", "opinion"),
      "Uses the selected Ollama or on-device model for this run. If it is unavailable, the run stops instead of silently switching providers.",
    );
    assert.equal(
      modelChoiceHelp("local-model", "dark"),
      "Uses the selected Ollama or on-device model for this run. If it is unavailable, the run stops instead of silently switching providers.",
    );
  });

  it("no longer names SuperGrok as a writing model in any picker", () => {
    // Retired 0.6.63, Unit Y item 4. A stored choice reads as Automatic and
    // the help says why, rather than describing a provider the menu dropped.
    for (const surface of [undefined, "opinion", "dark"] as const) {
      const help = modelChoiceHelp("grok-oauth", surface);
      assert.doesNotMatch(help, /Prefers Grok/);
    }
    assert.match(modelChoiceHelp("grok-oauth"), /^Uses your configured gateway/);
  });

  it("gives Opinion setup steps for its one provider, and does not send anyone to Codex", () => {
    const guidance = opinionProviderProblem(
      "AI is not available. Set ANTHROPIC_API_KEY, XAI_API_KEY, or LLM_BASE_URL.",
    );
    assert.doesNotMatch(guidance, /Codex/);
    assert.match(guidance, /Claude Code/);
    assert.doesNotMatch(guidance, /ANTHROPIC_API_KEY/);
    assert.doesNotMatch(guidance, /set .*XAI_API_KEY|set .*LLM_BASE_URL/i);
  });

  it("gives an unconfigured Local model pick the same single local-specific message preflight uses", () => {
    const guidance = opinionProviderProblem(
      "AI is not available. Set ANTHROPIC_API_KEY, XAI_API_KEY, or LLM_BASE_URL.",
      "local-model",
    );
    assert.equal(guidance, LOCAL_MODEL_UNCONFIGURED);
    assert.match(guidance, /Start LM Studio's local server or Ollama/);
    assert.match(guidance, /click Refresh/);
    assert.doesNotMatch(guidance, /set LLM_MODEL/);
    assert.doesNotMatch(guidance, /Claude Code/);
  });
});

describe("localModelOptionLabel", () => {
  it("appends ' · vision' for a vision-capable model, alongside loaded/thinking", () => {
    assert.equal(
      localModelOptionLabel({ id: "qwen2.5vl-7b", loaded: true, thinking: false, vision: true }),
      "qwen2.5vl-7b · loaded · vision",
    );
  });

  it("shows the bare id when nothing else applies", () => {
    assert.equal(
      localModelOptionLabel({ id: "gemma4:12b", loaded: null, thinking: false, vision: false }),
      "gemma4:12b",
    );
  });

  it("never claims vision for a plain chat model", () => {
    const label = localModelOptionLabel({
      id: "gemma4:12b",
      loaded: true,
      thinking: true,
      vision: false,
    });
    assert.doesNotMatch(label, /vision/);
    assert.equal(label, "gemma4:12b · loaded · thinking off");
  });

  it("labels hosted Ollama models and their large context window", () => {
    assert.equal(
      localModelOptionLabel({
        id: "deepseek-v4.1-flash:cloud",
        loaded: null,
        thinking: true,
        vision: true,
        cloud: true,
        contextLength: 1_048_576,
      }),
      "deepseek-v4.1-flash:cloud · Ollama Cloud · 1M context · thinking off · vision",
    );
  });
});

/*
  0.6.63 (Unit Y item 5). The Server page's Writing models panel has to say
  the order in plain words, and it reads the sentence from here so the panel
  cannot describe a ladder the desk no longer has. The word "Qwen" is the
  owner's -- plain rather than the picker's full model id -- because what the
  operator has to check is that a Qwen is LOADED on this machine, not which
  version number the label carries.

  Imported through a variable on purpose: the test runner loads this file
  whole, so a name that does not exist yet would fail every test in it rather
  than the one that is actually red.
*/
const ORDER_MODULE = "./model-choice.ts";

async function orderSentenceFn(): Promise<(ladder?: readonly string[]) => string> {
  const module = (await import(ORDER_MODULE)) as unknown as Record<string, unknown>;
  const fn = module.automaticOrderSentence;
  assert.equal(typeof fn, "function", "model-choice.ts must export automaticOrderSentence");
  return fn as (ladder?: readonly string[]) => string;
}

describe("the Writing models panel's ladder sentence", () => {
  it("says the order in plain words, first to last", async () => {
    const sentence = await orderSentenceFn();
    assert.equal(
      sentence(),
      "Automatic uses DeepSeek v4.1 Flash 1214 first, then Codex Sol 6.2 (balanced), then Gemini Neon (Pro plan), then Gemini Helium (Pro plan), then Claude Sonnet 5.6, then the model on this computer if it is loaded.",
    );
  });

  it("follows the ladder it is given, and says so when there is none", async () => {
    const sentence = await orderSentenceFn();
    assert.equal(sentence(["codex-balanced"]), "Automatic uses Codex Sol 6.2 (balanced).");
    assert.equal(
      sentence(["codex-balanced", "deepseek-flash"]),
      "Automatic uses Codex Sol 6.2 (balanced) first, then DeepSeek v4.1 Flash 1214.",
    );
    assert.equal(sentence([]), "Automatic has no writing model set up on this machine.");
  });
});

describe("pastRunModelName: the Last draft line names the model that ran", () => {
  it("names a draft that recorded no model id without a version, because the desk never saw which version ran", () => {
    assert.equal(
      pastRunModelName({ choice: "claude-frontier", choiceLabel: "Claude Opus 5.6" }),
      "Claude Opus",
    );
    assert.equal(
      pastRunModelName({ choice: "claude-sonnet", actualModelId: null, choiceLabel: "Claude Sonnet 5.6" }),
      "Claude Sonnet",
    );
  });

  it("names the recorded model by its versioned picker label when the registry knows the id", () => {
    assert.equal(
      pastRunModelName({ choice: "claude-frontier", actualModelId: "claude-opus-5-6", choiceLabel: "Claude Opus 5.6" }),
      "Claude Opus 5.6",
    );
  });

  it("names an unknown recorded model id as the raw id", () => {
    assert.equal(
      pastRunModelName({ choice: "claude-frontier", actualModelId: "claude-opus-5", choiceLabel: "Claude Opus 5.6" }),
      "claude-opus-5",
    );
  });

  it("keeps the label of a choice whose name no version change touched", () => {
    assert.equal(
      pastRunModelName({ choice: "deepseek-flash", choiceLabel: "DeepSeek v4.1 Flash 1214" }),
      "DeepSeek v4.1 Flash 1214",
    );
  });

  it("keeps a local or custom run's own label, which already names its model", () => {
    assert.equal(
      pastRunModelName({ choice: "local-model", actualModelId: "qwen-local", choiceLabel: "Local model (qwen2.5:7b)" }),
      "Local model (qwen2.5:7b)",
    );
    assert.equal(
      pastRunModelName({ choice: "custom:abc", choiceLabel: "Lab gateway (gpt-x)" }),
      "Lab gateway (gpt-x)",
    );
  });

  it("names the choice that ran when two choices share one model id", () => {
    assert.equal(
      pastRunModelName({ choice: "codex-frontier", actualModelId: "gpt-6.2-sol", choiceLabel: "Codex Sol 6.2" }),
      "Codex Sol 6.2",
    );
    assert.equal(
      pastRunModelName({ choice: "codex-balanced", actualModelId: "gpt-6.2-sol", choiceLabel: "Codex Sol 6.2 (balanced)" }),
      "Codex Sol 6.2 (balanced)",
    );
  });

  it("names a failover-like model by the one registry entry that serves it, not by the choice that asked", () => {
    assert.equal(
      pastRunModelName({ choice: "claude-frontier", actualModelId: "claude-sonnet-5-6", choiceLabel: "Claude Opus 5.6" }),
      "Claude Sonnet 5.6",
    );
  });

  it("names a model two choices share by its raw id when the choice that ran does not serve it", () => {
    assert.equal(
      pastRunModelName({ choice: "deepseek-flash", actualModelId: "gpt-6.2-sol", choiceLabel: "DeepSeek v4.1 Flash 1214" }),
      "gpt-6.2-sol",
    );
  });

  it("names a recorded id that lacks the registry tag (:cloud) by the choice that ran", () => {
    assert.equal(
      pastRunModelName({ choice: "deepseek-flash", actualModelId: "deepseek-v4.1-flash", choiceLabel: "DeepSeek v4.1 Flash 1214" }),
      "DeepSeek v4.1 Flash 1214",
    );
  });

  it("names a recorded date snapshot of the choice's model by the choice that ran", () => {
    assert.equal(
      pastRunModelName({ choice: "claude-frontier", actualModelId: "claude-opus-5-6-20261001", choiceLabel: "Claude Opus 5.6" }),
      "Claude Opus 5.6",
    );
  });

  it("does not read a version digit run that is not a date snapshot as one", () => {
    assert.equal(
      pastRunModelName({ choice: "claude-frontier", actualModelId: "claude-opus-5-6-beta", choiceLabel: "Claude Opus 5.6" }),
      "claude-opus-5-6-beta",
    );
  });
});
