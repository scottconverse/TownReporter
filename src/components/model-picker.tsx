import {
  SHARED_MODEL_CHOICES,
  localModelOptionLabel,
  localModelOptionText,
  localModelSelectionHelp,
  sortLocalModelsForPicker,
  isCustomModelChoice,
  modelChoiceHelp,
  pickerOptionText,
  pickerOptionTitle,
  pickerRowValue,
  retiredModelChoiceNote,
  type DarkModelChoice,
  type ModelChoiceOption,
  type OpinionModelChoice,
  type StoryModelChoice,
} from "@/lib/news/model-choice";
import {
  automaticEffortNote,
  defaultModelEffort,
  modelEffortLabel,
  modelEffortsFor,
  pickerShownEffort,
  providerEntry,
  type ModelEffort,
} from "@/lib/news/provider-registry";
import {
  providerAvailability,
  localModelCatalog,
  refreshLocalModelCatalog,
} from "@/lib/news/provider-availability";
import { PROVIDER_AVAILABILITY_QUERY_KEY } from "@/lib/news/provider-availability-key";
import { USE_LOADED_RECOMMENDED_LABEL } from "@/lib/news/desk-local-model";
import { USE_LOADED_LOCAL_MODEL, isUseLoadedLocalModelPick } from "@/lib/news/model-choice";
import { getLocalModelChoice, saveLocalModelFn } from "@/lib/news/provider-settings";
import { getCustomAiConnectionsFn } from "@/lib/news/custom-ai-settings";
import { myDesk } from "@/lib/news/claim";
import { geminiReadinessWord, writerIsReady, writerReadinessWarning, writerUnavailableReason } from "@/lib/news/writer-bar";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId } from "react";
import { announceToDesk } from "@/components/desk-chrome-utils";

/*
  FB5: this file used to carry its own copy of `announceToDesk`, writing
  `#desk-announcer` itself. That copy is exactly what the unit could not leave
  behind: a second helper with the same name that would have gone on being
  invisible after the shared one learned to draw a toast. It now imports the
  one in `desk-chrome-utils.ts`, so the local-model picks below say what they
  did on screen as well as to a screen reader.
*/

const LOCAL_SERVER_LABELS: Record<string, string> = {
  lmstudio: "LM Studio",
  ollama: "Ollama",
  llamacpp: "llama.cpp",
  "openai-compatible": "Configured server",
};

/* Several slots can render the same scoped local picker. Materialize the
   discovered default only once while those controls are mounted. */
const attemptedDiscoveredDefaultSaveFor = new Set<string>();

function localServerLabel(kind: string, baseUrl: string): string {
  const host = baseUrl.replace(/^https?:\/\//, "").replace(/\/v1\/?$/, "");
  return `${LOCAL_SERVER_LABELS[kind] ?? "Server"} · ${host}`;
}

type PickerControls<T extends StoryModelChoice> = {
  label?: string;
  value: T | "none";
  onChange: (value: T) => void;
  noneOption?: boolean;
  onClear?: () => void;
  disabled?: boolean;
  compact?: boolean;
  /** FB23 (Oct 11 walk): repeat the full chosen name under a select a narrow sidebar clips. */
  showSelectedValue?: boolean;
  layout?: "stacked" | "inline";
  effort?: ModelEffort | null;
  onEffortChange?: (value: ModelEffort | null) => void;
  /**
   * MS-WIRE W4: this lead is drafted by the meeting writer, which needs a
   * tool-using agent. Draws one line naming the tested model; the run itself
   * warns (and, on "Run anyway", redirects) in the Draft press.
   */
  meetingWriter?: boolean;
};

type Props =
  | (PickerControls<StoryModelChoice> & { scope?: "story" | "scan" | "follow-up" })
  | (PickerControls<OpinionModelChoice> & { scope: "opinion" })
  | (PickerControls<DarkModelChoice> & { scope: "dark" })
  | (PickerControls<StoryModelChoice> & { scope: "forced" })
  | (PickerControls<StoryModelChoice> & { scope: "ocr" });

/**
 * The second, model-level select that appears under the picker only when
 * "Local model" is the chosen provider. Its own component so its two
 * queries (the live catalog, the newsroom's stored pick) only ever run when
 * they are needed.
 */
export function LocalModelSelect({
  scope,
}: {
  scope: "story" | "scan" | "follow-up" | "opinion" | "dark" | "ocr" | "forced";
}) {
  const qc = useQueryClient();
  const selectId = useId();
  /*
    Who is looking. The stored pick decides where every local-model prompt and
    the operator's key go, so the SAVE is owner-only on the server
    (`saveLocalModel`, provider-settings.ts) -- an editor pressing this select
    would be refused, and a control that can only be refused should not be
    drawn. Undefined (the read has not answered yet) is deliberately treated as
    "not known yet, draw the real control": the owner's own screen must not
    flash read-only, and the refusal is the server's either way.
  */
  const me = useQuery({ queryKey: ["my-desk"], queryFn: () => myDesk() });
  const readOnly = me.data !== undefined && me.data.role !== "owner";
  const ownerKnown = me.data?.role === "owner";
  const catalog = useQuery({
    queryKey: ["local-model-catalog"],
    queryFn: () => localModelCatalog(),
    staleTime: 15_000,
  });
  const choice = useQuery({
    queryKey: ["local-model-choice", scope],
    queryFn: () => getLocalModelChoice({ data: { scope } }),
    staleTime: 15_000,
  });
  const save = useMutation({
    mutationFn: (picked: { baseUrl: string; id: string }) =>
      saveLocalModelFn({ data: { ...picked, scope } }),
    onSuccess: (result, picked) => {
      if (!result.ok) {
        announceToDesk(result.error);
        return;
      }
      qc.invalidateQueries({ queryKey: ["local-model-choice"] });
      announceToDesk(`Local model set to ${picked.id}.`);
    },
  });
  const refresh = useMutation({
    mutationFn: () => refreshLocalModelCatalog(),
    onSuccess: (data) => {
      qc.setQueryData(["local-model-catalog"], data);
      announceToDesk(
        data.servers.some((s) => s.reachable)
          ? "Local server list refreshed."
          : "No local server found on this machine.",
      );
    },
  });

  const servers = catalog.data?.servers ?? [];
  const reachable = servers.filter((s) => s.reachable);
  const selected = choice.data
    ? choice.data.source === "default" && !choice.data.storedPick
      ? null
      : choice.data.override
    : (catalog.data?.defaultModel ?? null);
  const source = choice.data?.source ?? "stored";
  /* Store and display the exact endpoint/model pair that a run will use. */
  const selectedServer = selected
    ? (reachable.find((server) => server.baseUrl === selected.baseUrl) ?? null)
    : null;
  const selectedModel = selectedServer?.models.find((model) => model.id === selected?.id) ?? null;
  const notice = choice.data?.notice;

  useEffect(() => {
    if (
      !ownerKnown ||
      !choice.data ||
      !selected ||
      source === "stored" ||
      choice.data.storedPick ||
      attemptedDiscoveredDefaultSaveFor.has(scope)
    )
      return;
    attemptedDiscoveredDefaultSaveFor.add(scope);
    /*
      THT-1/THT-2: with nothing stored, the first owner view used to save the
      discovered model as an exact pick. That model was whatever the resolver
      returned at that moment: the loaded one, or -- when nothing was loaded --
      the preferred CLOUD model (deepseek-v4.1-flash:cloud), which then became
      "Local model" for good and put DeepSeek's effort list under it. What the
      editor has chosen is the use-loaded choice, so that is what is stored.
    */
    save.mutate({ baseUrl: USE_LOADED_LOCAL_MODEL, id: USE_LOADED_LOCAL_MODEL });
  }, [choice.data, ownerKnown, save, scope, selected, source]);

  /*
    H06: while the catalog is still loading the block stays on screen, with
    the use-loaded option (it needs no catalog) and a "looking" line. It used
    to return null here, so a fresh dialog or the first paint showed Local
    model with no local select at all.
  */
  if (readOnly) {
    /*
      Read-only, with the choice still named: an editor whose story will run on
      a local model should be able to see WHICH one. The sentence is the same
      one the server refuses with (`ONLY_OWNER_CHANGES_MODEL_CONNECTIONS`,
      src/lib/news/membership.ts); client components cannot import that module,
      so it is written out here.
    */
    return (
      <div className="model-picker local-model-picker" style={{ gridColumn: "1 / -1" }}>
        <span className="model-picker-label">
          {selectedModel?.cloud ? "Ollama Cloud model — hosted, spends credits" : "On-device model"}
        </span>
        <span className="model-picker-help">
          {selected
            ? `${selected.id}${selectedServer ? ` · ${localServerLabel(selectedServer.kind, selectedServer.baseUrl)}` : ""}`
            : "No local model is chosen for this desk."}
        </span>
        <span className="model-picker-help">Only the owner can change model connections.</span>
      </div>
    );
  }

  return (
    <div className="model-picker local-model-picker" style={{ gridColumn: "1 / -1" }}>
      <label htmlFor={selectId} className="model-picker-label">
        {selectedModel?.cloud ? "Ollama Cloud model — hosted, spends credits" : "On-device model"}
      </label>
      {catalog.isLoading ? (
        <span className="model-picker-help">Looking for local models on this computer…</span>
      ) : reachable.length === 0 ? (
        <span className="model-picker-help">
          No local server found on this machine. Start LM Studio&apos;s server or Ollama, or set
          LLM_BASE_URL. See docs/local-models.md.
        </span>
      ) : null}
      <>
        {/*
            B6. An Ollama Cloud tag is listed beside the on-device models but
            it does not run here: picking one spends Ollama credits. The option
            text now carries "cloud · spends credits" (localModelOptionText),
            and this is the same warning on the help line the moment the
            selection IS one -- an editor who picks a cloud model should not
            have to reopen the closed select to find out it was hosted.
          */}
        {reachable.some((server) => server.models.some((model) => model.cloud)) ? (
          <span className="model-picker-help">
            Models marked “cloud · spends credits” run on Ollama&apos;s hosted service, not on this
            computer. Picking one uses your Ollama allowance rather than your machine.
          </span>
        ) : null}
        <select
          id={selectId}
          disabled={save.isPending}
          value={
            !choice.data?.storedPick || isUseLoadedLocalModelPick(choice.data.storedPick)
              ? `${USE_LOADED_LOCAL_MODEL} ${USE_LOADED_LOCAL_MODEL}`
              : selected
                ? `${selected.baseUrl} ${selected.id}`
                : ""
          }
          onChange={(event) => {
            const [baseUrl, id] = event.target.value.split(" ");
            if (baseUrl && id) save.mutate({ baseUrl, id });
          }}
        >
          <option value={`${USE_LOADED_LOCAL_MODEL} ${USE_LOADED_LOCAL_MODEL}`}>
            {USE_LOADED_RECOMMENDED_LABEL}
          </option>
          {!selected ? <option value="">Choose a model…</option> : null}
          {selected && !selectedModel ? (
            <option value={`${selected.baseUrl} ${selected.id}`}>
              {selected.id} (currently unavailable)
            </option>
          ) : null}
          {reachable.map((server) => (
            <optgroup key={server.baseUrl} label={localServerLabel(server.kind, server.baseUrl)}>
              {sortLocalModelsForPicker(server.models).map((model) => (
                /*
                    The id plus " · loaded" when it is: the id is the part an
                    editor is choosing between, and whether it is in memory is
                    the thing this picker previously hid in a hover title that
                    a touch screen never shows (Scott, 2026-09-26). The other
                    facts a catalog label carries ("1M context · thinking off
                    · vision" measured 465px) stay in the title and, for the
                    model actually selected, in the help line below.
                  */
                <option
                  key={model.id}
                  value={`${server.baseUrl} ${model.id}`}
                  title={localModelOptionLabel(model)}
                >
                  {localModelOptionText(model)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <span className="model-picker-help">
          {localModelSelectionHelp({
            model: selectedModel,
            serverKind: selectedServer?.kind ?? null,
            source,
          }) ||
            `This model runs on the computer hosting TownReporter. Loaded models answer faster; the first call can take a minute or more.`}
          {selectedModel?.cloud
            ? ` It may use your Ollama allowance${selectedModel.contextLength ? ` · ${selectedModel.contextLength.toLocaleString()}-token context` : ""}. ${defaultModelEffort("local-model", selectedModel.id) === "low" ? "TownReporter runs this model with low thinking." : modelEffortsFor("local-model", selectedModel.id).includes("none") ? "TownReporter requests thinking off by default for this model." : "This model's thinking behavior is set by the provider; check its output before using it."}`
            : ""}
          {selectedModel?.vision
            ? " Vision means it can read attached images and scanned pages; ordinary web search and extracted text do not need it."
            : ""}
        </span>
        {notice ? <span className="model-picker-help">{notice}</span> : null}
        {save.isError ? (
          <span className="model-picker-help" role="alert">
            Could not save this local model. Choose it again to retry.
          </span>
        ) : null}
      </>
      <button
        type="button"
        className="model-picker-refresh"
        style={{ minHeight: 44, minWidth: 44 }}
        disabled={refresh.isPending}
        onClick={() => refresh.mutate()}
      >
        {refresh.isPending ? "Checking…" : "Refresh"}
      </button>
    </div>
  );
}

/*
  THV-4: a saved API connection is the KEY route -- a provider the newsroom set
  up with its own API key -- but as an option it read just "Gemini — gemini-3.5-flash",
  so an editor could not tell it apart from the Gemini models the desk reaches
  through the signed-in Gemini program. The label names the route.

  What the label must never do is say it twice. A connection an operator already
  called "Gemini (key)" (the name `readinessFailureMessage` teaches, see
  writer-bar.ts) would otherwise render "Gemini (key) (key)" in the option, the
  select's title, and the readiness sentence. The word is added only when the
  name does not already carry it; the one sentence an editor reads names the
  connection exactly once.
*/
function customConnectionLabel(name: string): string {
  return name.toLowerCase().includes("(key)") ? name : `${name} (key)`;
}

export function ModelPicker(props: Props) {
  // The desk gate reads which models the names below stand for (routes/desk.tsx);
  // watching its key redraws this menu when that answer arrives.
  useQuery({ queryKey: ["resolved-models"], enabled: false });
  const connections = useQuery({
    queryKey: ["custom-ai-connections"],
    queryFn: () => getCustomAiConnectionsFn(),
    staleTime: 15_000,
  });
  const localScope = props.scope ?? "story";
  const selectedLocalChoice = useQuery({
    queryKey: ["local-model-choice", localScope],
    queryFn: () => getLocalModelChoice({ data: { scope: localScope } }),
    staleTime: 15_000,
  });
  const selectedLocalCatalog = useQuery({
    queryKey: ["local-model-catalog"],
    queryFn: () => localModelCatalog(),
    staleTime: 15_000,
  });
  const builtInOptions = SHARED_MODEL_CHOICES;
  const customOptions: ModelChoiceOption[] = (connections.data ?? []).map((connection) => ({
    value: `custom:${connection.id}`,
    /*
      THV-4: this option is the KEY route -- a connection the newsroom set up
      with its own API key -- but it read just "Gemini — gemini-3.5-flash", so
      an editor could not tell it apart from the Gemini models the desk reaches
      through the signed-in Gemini program. Name the route in the label. The
      option VALUE is unchanged (`custom:<id>`), so nothing about which model a
      run uses moves; only the words in the one shared picker do.
    */
    label: customConnectionLabel(connection.name),
    /*
      A connection with no model yet has nothing to say in a half-line: the
      option already reads "— not set up" (isAvailable() is false without a
      model), and the help line under the picker spells out what to do. The
      old fallback detail said "Choose a model in Server settings", which
      turned the option into 56 characters of text in a 260px box -- clipped
      on a phone, and a duplicate of the sentence beside it.
    */
    detail: connection.modelId ?? "",
  }));
  const noneOptions: ModelChoiceOption[] = props.noneOption
    ? [{ value: "none" as StoryModelChoice, label: "None", detail: "" }]
    : [];
  const options = [...noneOptions, ...builtInOptions, ...customOptions];
  if (isCustomModelChoice(props.value) && !options.some((option) => option.value === props.value)) {
    options.push({
      value: props.value,
      label: "Custom API connection",
      detail: connections.isPending ? "Loading…" : "Unavailable — choose another model",
    });
  }
  /*
    0.6.63 (Unit Y item 4): a stored choice this build retired normalises to
    Automatic when it runs (`storyModelChoice`, src/lib/news/model-choice.ts),
    so the control has to show Automatic too -- a `<select value>` left on an
    id no option carries renders EMPTY, which reads as "no model chosen" --
    and the help line has to say why, in the one sentence model-choice.ts
    owns. A retired id is in no option list, so the only way it arrives here
    is a row read straight out of the database (a newsroom, a `desk_jobs`
    row, or a page-watch row from a build that still offered it); a menu that
    offered it again would be the bug this is the fallback for.
  */
  const noFallback = Boolean(props.noneOption && props.value === "none");
  const retiredNote = noFallback ? null : retiredModelChoiceNote(props.value);
  const shownValue = noFallback
    ? "none"
    : retiredNote
      ? options.some((option) => option.value === "auto")
        ? "auto"
        : (options[0]?.value ?? "auto")
      : /*
          D273: `codex-balanced` and `codex-frontier` are one model under two
          labels, and the menu now offers only the frontier row. A stored
          `codex-balanced` would otherwise leave the select EMPTY. This is a
          display alias only -- it never calls `onChange`, so the stored value
          changes when the editor picks, not when the row is drawn.
        */
        (pickerRowValue(props.value) as typeof props.value);
  const selected = options.find((option) => option.value === shownValue) ?? options[0];
  const helpId = useId();
  const effortId = useId();
  const selectId = useId();
  const pickerScope = props.scope ?? "story";
  /*
    Which providers are actually usable ON THIS SERVER, not just offered for
    this surface. `providersFor()` (provider-registry.ts) only filters by
    `offeredFor[surface]` -- it never asked `entry.enabled()` -- so before
    this query existed the picker rendered "Local model" as a plain
    selectable option even with LLM_BASE_URL unset, and a draft picked that
    way could only fail after spending nothing but the editor's time (owner
    report 2026-09-05). `enabled()` reads `process.env`, which does not exist
    in the browser bundle this component ships in, so the answer has to come
    from the server -- this is the one query every picker instance shares.
  */
  const availability = useQuery({
    queryKey: PROVIDER_AVAILABILITY_QUERY_KEY,
    queryFn: () => providerAvailability(),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  /*
    The rule itself lives in `lib/news/writer-bar.ts` (unit CW), because the
    drawer's own "● Ready" line asks the same question this menu asks about
    each option -- "can this writer run?" -- and the two must not be able to
    answer it differently. It is called here with this component's own queries:
    the shared availability map, and the connection behind a `custom:<id>`.

    Undecided (still loading, or the query failed) counts as available so the
    picker never locks up over a slow network call -- the preflight check on
    the actual run warns before spending anything (see commitStoryDraftForAuthenticatedEditor).
  */
  function isAvailable(value: string): boolean {
    if (value === "none") return true;
    const entry = providerEntry(value);
    if (entry && !entry.offeredFor[pickerScope]) return false;
    return writerIsReady({
      choice: value,
      availability: availability.data,
      localModel: selectedLocalChoice.data?.override ?? selectedLocalCatalog.data?.defaultModel,
      customConnection: isCustomModelChoice(value)
        ? (connections.data?.find((row) => `custom:${row.id}` === value) ?? null)
        : null,
    });
  }
  function unavailableReason(option: ModelChoiceOption): string {
    const entry = providerEntry(option.value);
    if (entry && !entry.offeredFor[pickerScope]) {
      if (pickerScope === "ocr") return "This model cannot read images for OCR.";
      return "This model is not available for this kind of work.";
    }
    return (
      writerUnavailableReason({
        choice: option.value,
        label: customConnectionLabel(option.label),
        availability: availability.data,
        localModel: selectedLocalChoice.data?.override ?? selectedLocalCatalog.data?.defaultModel,
        customConnection:
          connections.data?.find((row) => `custom:${row.id}` === option.value) ?? null,
      }) ?? ""
    );
  }
  function optionStatusSuffix(option: ModelChoiceOption): string {
    // DHE1-11: the Local status is printed once beside the picker, not in the list.
    if (option.value === "local-model") return "";
    if (providerEntry(option.value)?.kind === "gemini-cli") {
      const status = geminiReadinessWord(availability.data);
      return status ? ` · ${status}` : "";
    }
    return isAvailable(option.value) ? "" : ` — ${unavailableReason(option)}`;
  }
  const selectedUnavailable = !isAvailable(shownValue);
  const checkingReadiness = shownValue !== "auto" && !noFallback && !availability.data;
  const help = checkingReadiness
    ? availability.isError
      ? "Could not check this model's readiness. Draft preflight will check it before starting."
      : "Checking this model's readiness on the server…"
    : noFallback
      ? "No fallback model is set for this rank."
      : retiredNote
        ? `${retiredNote} ${modelChoiceHelp(selected.value, props.scope ?? "story")}`
        : isCustomModelChoice(shownValue)
          ? selectedUnavailable
            ? writerReadinessWarning(unavailableReason(selected), shownValue)
            : `Prefers ${selected.label} (${selected.detail}) for this run. A technical failure can move the unfinished call to the next ready writing model; a content refusal stops the run. Your provider's usage charges may apply.`
          : selectedUnavailable
            ? writerReadinessWarning(unavailableReason(selected), shownValue)
            : modelChoiceHelp(selected.value, props.scope ?? "story");
  const customConnection = isCustomModelChoice(shownValue)
    ? connections.data?.find((row) => `custom:${row.id}` === shownValue)
    : null;
  /*
    THT-1/THT-2: with nothing stored and nothing loaded the resolver answers
    with the preferred CLOUD model as a "default". That is not what Local model
    will run (the editor's choice is "use whatever is loaded"), so it must not
    name the option or pick the effort list.
  */
  const localPick = selectedLocalChoice.data
    ? selectedLocalChoice.data.source === "default" && !selectedLocalChoice.data.storedPick
      ? null
      : selectedLocalChoice.data.override
    : selectedLocalCatalog.data?.defaultModel;
  const exactModel =
    !noFallback && shownValue === "local-model"
      ? (localPick?.id ?? null)
      : (customConnection?.modelId ?? null);
  const localBackend = localPick?.id ?? null;
  const localMetadata = selectedLocalCatalog.data?.servers
    .find((server) => server.baseUrl === localPick?.baseUrl)
    ?.models.find((model) => model.id === localBackend);
  /*
    DHE1-11: the Local option is named by the model it will run; the backend
    status ("spends credits", "backend not checked yet") is printed once beside
    the select below, not repeated inside the option list.
  */
  const localStatus = localBackend
    ? `Local model — ${localModelOptionText({ id: localBackend, loaded: localMetadata?.loaded ?? null, cloud: localMetadata?.cloud })}`
    : "Local model — backend not checked yet";
  const localOption = options.find((option) => option.value === "local-model");
  const localReason =
    localOption && !isAvailable("local-model") ? unavailableReason(localOption) : null;
  /*
    DHF-10: the Local entry names itself as Local, with its model in brackets,
    so it never reads as a bare model name that looks like a second DeepSeek.
  */
  const optionText = (option: ModelChoiceOption) =>
    option.value === "local-model"
      ? (localBackend
          ? `Local model (${localBackend})`
          : selectedLocalChoice.data?.catalog.servers.some((server) => server.reachable)
            ? // A local server answered and none of them has a model in
              // memory: say so rather than leave a bare name, and never name
              // a cloud default here. With no server reachable at all the
              // status line already says "backend not checked yet".
              "Local model (nothing loaded)"
            : "Local model")
      : pickerOptionText(option);
  /*
    TIA-4: the effort list is the EXACT model's own list, so the setting shown
    is the setting that runs -- a model that takes no effort level offers none,
    and the note below says why. Every surface for one story draws this one
    shared picker with the same `value` and the same resolved `exactModel`
    (story page's own panel, redraft settings, Redraft dialog), so they cannot
    offer different rungs for the same story. A surface that handed this picker
    a different model (its own last-run/resolved id) is what made the two lists
    disagree; the fix is that they now all pass the page's own pick.
  */
  const effortOptions = noFallback ? [] : modelEffortsFor(shownValue, exactModel);
  const selectedEffort = pickerShownEffort(shownValue, exactModel, props.effort, effortOptions);
  /*
    TKA-4: the select is only as wide as its row, so a long effort name (the
    DeepSeek note) is cut mid-word on the bulk strip and the scan. The chosen
    text is also printed in full under the select, where it wraps.
  */
  const noEffortText = shownValue === "auto" ? automaticEffortNote(null) : "Provider default";
  const chosenEffortText = selectedEffort == null ? noEffortText : modelEffortLabel(selectedEffort, exactModel);
  return (
    <div
      data-model-picker="shared"
      data-model-scope={pickerScope}
      className={["model-picker", props.compact ? "compact" : "", props.layout]
        .filter(Boolean)
        .join(" ")}
    >
      <label htmlFor={selectId} className="model-picker-label">
        {props.label ?? (props.scope === "dark" ? "Digging model" : "Writing model")}
      </label>
      <select
        id={selectId}
        value={shownValue}
        disabled={props.disabled}
        aria-describedby={helpId}
        /*
          The closed control shows the selected option's SHORT line (see
          pickerOptionText), so the full sentence goes here as a title: a
          select clips its own text and there is no CSS that can recover it.
        */
        title={
          selected ? `${pickerOptionTitle(selected)}${optionStatusSuffix(selected)}` : undefined
        }
        onChange={(event) => {
          if (props.noneOption && event.target.value === "none") {
            props.onClear?.();
            return;
          }
          props.onChange(event.target.value as never);
        }}
      >
        {options.map((option) => {
          return (
            <option
              key={option.value}
              value={option.value}
              title={`${pickerOptionTitle(option)}${optionStatusSuffix(option)}`}
            >
              {optionText(option)}
              {optionStatusSuffix(option)}
            </option>
          );
        })}
        {/*
          DHE1-1: the saved connections (the Gemini key line among them) arrive
          from their own query. While it is pending the list must say so, not
          silently come out shorter than the other doors'.
        */}
        {connections.isPending ? (
          <option value="custom-connections-loading" disabled>
            Saved API connections — loading…
          </option>
        ) : null}
      </select>
      {shownValue === "local-model" ? (
        <span className="model-picker-help">
          {localStatus}
          {localReason ? ` — ${localReason}` : ""}
        </span>
      ) : null}
      {pickerScope === "ocr" ? (
        <span className="model-picker-help">
          OCR reads images. Models without image support stay listed and are marked as unable to
          read images for OCR.
        </span>
      ) : null}
      {props.showSelectedValue && selected ? (
        <span className="model-picker-help" style={{ overflowWrap: "anywhere", fontWeight: 700 }}>
          Selected: {optionText(selected)}
        </span>
      ) : null}
      <span id={helpId} className="model-picker-help">
        {help}
      </span>
      {props.meetingWriter ? (
        <span className="model-picker-help">
          Meeting writer: runs on DeepSeek v4.1 Flash 1214.
        </span>
      ) : null}
      {props.onEffortChange ? (
        <div
          className={["model-picker", props.layout].filter(Boolean).join(" ")}
          style={{ gridColumn: "1 / -1" }}
        >
          <label htmlFor={effortId} className="model-picker-label">
            Thinking effort
          </label>
          <select
            id={effortId}
            /*
              TMA-4: the box cuts a long effort name at its edge. The full
              chosen text rides on the box (hover, and the accessible
              description) and stays on the "Selected:" line below it.
            */
            title={chosenEffortText}
            value={selectedEffort ?? ""}
            disabled={props.disabled || effortOptions.length === 0}
            onChange={(event) =>
              props.onEffortChange?.(
                event.target.value ? (event.target.value as ModelEffort) : null,
              )
            }
          >
            {/*
              DHF-6 / DHF-8: Automatic has no single effort, so its empty choice
              says what each model does (automaticEffortNote), not a bare
              "Provider default" that reads as no answer.
            */}
            {selectedEffort == null ? (
              <option value="">{noEffortText}</option>
            ) : null}
            {effortOptions.map((effort) => (
              <option key={effort} value={effort}>
                {modelEffortLabel(effort, exactModel)}
              </option>
            ))}
          </select>
          <span className="model-picker-help model-picker-chosen">
            Selected: {chosenEffortText}
          </span>
          <span className="model-picker-help">
            {effortOptions.length
              ? "Changes how much this exact model reasons for this run. The model name stays the same; higher effort can take longer."
              : "This exact model does not declare safe per-run effort levels through its configured transport, so TownReporter uses the provider default."}
          </span>
        </div>
      ) : null}
      {props.value === "local-model" ? <LocalModelSelect scope={props.scope ?? "story"} /> : null}
      {connections.isError ? (
        <span className="model-picker-help" role="status">
          Could not load custom API connections. Existing model choices still work.
        </span>
      ) : null}
      <details className="model-picker-setup min-w-0 text-sm" style={{ gridColumn: "1 / -1" }}>
        {/*
          `py-3` because this disclosure is a control, and the desk's controls
          are 44px tall: at the line's own height it measured 20px on every
          screen that renders a picker. Padding rather than `flex` so the
          disclosure marker stays where a reader expects it.
        */}
        <summary className="cursor-pointer py-3 underline underline-offset-2 focus-visible:outline-2">
          Set up a writing model
        </summary>
        <div className="mt-2 space-y-2">
          <p>
            {/*
              Unit CX: the connections list lives on the Models screen, and the
              Server page's "All connections" door leads there too. The old
              `/desk/ops#custom-ai-connections` anchor pointed at a panel that
              screen no longer draws, so it would have opened Server and sat
              there. `tab=conn` is the same list, one click from the picker.
            */}
            <a className="inline-link" href="/desk/models?tab=conn">
              Add or manage your own AI API
            </a>
            . Saving a connection does not change Automatic or start a model request.
          </p>
          <p>
            Set up the provider on the computer running TownReporter, not just the computer viewing
            this page.
          </p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              For Codex, follow the{" "}
              <a
                className="inline-link"
                href="https://developers.openai.com/codex/cli/"
                target="_blank"
                rel="noreferrer"
              >
                Codex CLI installation guide
              </a>
              . For Claude, follow the{" "}
              <a
                className="inline-link"
                href="https://code.claude.com/docs/en/setup"
                target="_blank"
                rel="noreferrer"
              >
                Claude Code installation guide
              </a>
              . For Gemini (Pro plan), install the Gemini program on that computer, run{" "}
              <code>agy</code> and sign in with your Google account. Use{" "}
              <code>GEMINI_CLI_PATH</code> if it is installed elsewhere. No API key is needed. For
              an on-device model, start llama.cpp, LM Studio, or Ollama on that computer. Ollama
              Cloud models are hosted and appear separately after Ollama is connected. TownReporter
              discovers default local addresses automatically. Use <code>LLM_BASE_URL</code>,{" "}
              <code>LLM_MODEL</code> and <code>LLM_API_KEY</code> only for a different address,
              model or authenticated server -- see{" "}
              <a
                className="inline-link"
                href="https://github.com/scottconverse/TownReporter/blob/main/docs/local-models.md"
                target="_blank"
                rel="noreferrer"
              >
                the local models guide
              </a>
              .
            </li>
            <li>
              Open that provider and sign in under the same account that runs TownReporter. If a
              login expires, sign in again there.
            </li>
            {props.scope === "opinion" ? (
              <li>
                Opinion also needs your editorial voice: save the voice file outside the repository,
                set <code>TOWNREPORTER_VOICE_FILE</code> in the server&apos;s <code>.env</code> to
                its full path, and have the server operator use the approved restart procedure to
                load that setting. The{" "}
                <a
                  className="inline-link"
                  href="https://github.com/scottconverse/TownReporter/blob/main/docs/setup.md#the-opinion-voice"
                  target="_blank"
                  rel="noreferrer"
                >
                  Opinion voice guide
                </a>{" "}
                explains the file and configuration.
              </li>
            ) : null}
            <li>
              Return here, reload this page to check readiness again, choose the model, then start
              your draft. TownReporter starts with that model and records any technical switch to
              another ready provider; a content refusal still stops the work.
            </li>
          </ol>
          <p>
            <a
              className="inline-link"
              href="https://github.com/scottconverse/TownReporter/blob/main/docs/setup.md#per-run-picker"
              target="_blank"
              rel="noreferrer"
            >
              Open the operator setup guide
            </a>{" "}
            for paths, endpoints and troubleshooting. TownReporter does not install software or sign
            you in from this page.
          </p>
        </div>
      </details>
    </div>
  );
}
