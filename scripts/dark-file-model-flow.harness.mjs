import { installDom, moduleUrl, transpileToUrl } from "./dom-harness.mjs";
const window = installDom();
/*
  linkedom's window has no `postMessage`, and `desk.dark.tsx` asks the "Send to
  Desk" extension for posts on mount (`askBridge`). Deliver a same-window
  message the way a browser does -- asynchronously, `source` the window itself,
  `origin` this page's own -- so the mount path runs unchanged. The desk's
  origin here is `http://localhost`, which is not one of the desk origins, so a
  fixture that wants the page to ACCEPT a hand-over must dispatch its own
  `message` event with a real desk origin; nothing is faked on the page's behalf.
*/
if (!window.postMessage) {
  window.postMessage = (data) => {
    setTimeout(() => {
      const event = new window.Event("message");
      for (const [key, value] of Object.entries({
        data: structuredClone(data),
        origin: window.location.origin,
        source: window,
      }))
        Object.defineProperty(event, key, { value, configurable: true });
      window.dispatchEvent(event);
    }, 0);
  };
}
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const h = React.createElement;
const calls = { keep: [], draft: [], retry: [], stop: [], refetch: 0, dismiss: [], toasts: [] };
globalThis.__darkFlow = { calls };

const stub = (source) => transpileToUrl(source, "dark-flow-stub.js", {});
const queryStub = stub(`
  export function useQuery({ queryKey }) {
    const data = globalThis.__darkFlow.fixtures;
    const name = queryKey[0];
    const value = name === "investigation" ? data.details?.[queryKey[1]] ?? data.detail : data[name];
    return { data: value, isPending: Boolean(data.pending?.[name]), isError: Boolean(data.errors?.[name]), error: data.errors?.[name], isRefetching: false, refetch: async () => { globalThis.__darkFlow.calls.refetch++; } };
  }
  function settle(options, value) {
    return Promise.resolve(options.onMutate?.(value)).then(
      (ctx) => Promise.resolve(options.mutationFn(value)).then(
        (result) => { options.onSuccess?.(result, value); return result; },
        (error) => { options.onError?.(error, value, ctx); throw error; },
      ),
    ).finally(() => options.onSettled?.());
  }
  export function useMutation(options) {
    return {
      isPending: false, isError: false,
      mutate(value) { settle(options, value).catch(() => {}); },
      mutateAsync(value) { return settle(options, value); },
    };
  }
  export function useQueryClient() {
    return {
      invalidateQueries() {},
      cancelQueries() { return Promise.resolve(); },
      getQueryData(key) { return globalThis.__darkFlow.fixtures[key[0]]; },
      /*
        The harness keeps query data in __darkFlow.fixtures, the same object
        useQuery reads, so an optimistic update is observable on the next
        render without a real query cache.
      */
      setQueryData(key, updater) {
        const name = key[0];
        const current = globalThis.__darkFlow.fixtures[name];
        globalThis.__darkFlow.fixtures[name] = typeof updater === "function" ? updater(current) : updater;
      },
    };
  }
`);
const routerStub = stub(`
  import { createElement } from "react";
  export function createFileRoute() { return (options) => options; }
  export function Link({ children, to, ...props }) { return createElement("a", { href: String(to ?? "#"), ...props }, children); }
`);
const chromeStub = stub(`
  import { createElement } from "react";
  export function DeskShell({ children }) { return createElement("main", null, children); }
  export function InkButton({ children, tone, small, pending, pendingLabel, ...props }) { return createElement("button", { ...props, "data-tone": tone }, pending ? pendingLabel : children); }
  export function Busy() { return null; } export function Score() { return null; } export function SecHead() { return null; }
`);
const statesStub = stub(`import { createElement } from "react"; export function ListSkeleton({ rows }) { return createElement("div", { className: "list-skeleton" }, rows + " loading rows"); } export function Notice({ children }) { return createElement("div", null, children); } export function ScreenError({ message, onRetry, retrying }) { return createElement("div", { role: "alert" }, message, createElement("button", { onClick: onRetry }, retrying ? "Trying again…" : "Try again")); }`);
const darkStub = stub(`
  export const continueInvestigation = async ({ data }) => { globalThis.__darkFlow.calls.keep.push(data); return { ok: true, pending: true, jobId: 9 }; };
  export const listInvestigations = async () => globalThis.__darkFlow.fixtures.investigations;
  export const listWorthALook = async () => globalThis.__darkFlow.fixtures["worth-a-look"];
  export const dismissSignal = async ({ data }) => {
    globalThis.__darkFlow.calls.dismiss.push(data);
    return { ok: true, restored: data.undo === true };
  };
  export const getInvestigation = async () => globalThis.__darkFlow.fixtures.detail;
  export const getDarkDials = async () => ({ place: { city: "Longmont", county: "Boulder County" } });
  export const investigationActivity = async () => [];
  export const challengeInvestigation = async () => ({ ok: true });
  export const draftSignalFile = async () => { globalThis.__darkFlow.calls.draft.push(true); return { ok: false }; };
  export const findSomethingToDigInto = async () => ({ ok: false });
  export const fileRedditTip = async () => ({ ok: true });
  export const getArtifact = async () => null; export const getArtifactOcrJob = async () => null;
  export const openDarkInvestigation = async () => ({ ok: true, investigationId: 2 });
  export const parkInvestigation = async () => ({ ok: true }); export const queueInvestigation = async () => ({ ok: true });
  export const queuePacket = async () => null; export const closeInvestigation = async () => ({ ok: true });
  export const queueArtifactOcr = async () => ({ ok: true }); export const refreshBrief = async () => ({ ok: true });
  export const reopenParkedInvestigation = async () => ({ ok: true }); export const previewNextDarkRoundModel = async () => null; export const retryDarkRound = async ({ data }) => { globalThis.__darkFlow.calls.retry.push(data); return { ok: true, model: "DeepSeek v4.1 Flash 1017" }; };
  export const scanTipSubreddit = async () => ({ ok: true }); export const getTipSubreddit = async () => ({ subreddit: "longmont" });
`);
const copyStub = stub(`
  export const DIG_STOP_ACK = "Stop requested.";
  export { blockedDigBannerText, darkKeepControl, redditSourceNote } from ${JSON.stringify(new URL("../src/lib/news/desk-copy.ts", import.meta.url).href)}; export const editorError = (v) => /invalid byte sequence for encoding UTF8:\\s*0x00/i.test(String(v ?? "")) ? "Could not read one record (bad text in the file)" : String(v ?? ""); export const editorPauseReason = (v) => v ? (/invalid byte sequence for encoding UTF8:\\s*0x00/i.test(String(v)) ? "Could not read one record (bad text in the file)" : String(v)) : null; export const editorPauseIsPageFailure = () => false;
  export const editorKindLabel = () => "Record"; export const elapsedLabel = () => ""; export const excerptForEditor = (v) => String(v ?? "");
  export const headlineFromUrl = () => ""; export const humanFrontierLabel = (v) => String(v ?? "");
  export const darkJobActive = () => false; export const observedDarkJobFinished = () => false;
  export const organizationFromUrl = () => ""; export const editorTitle = (v) => String(v ?? "");
  export const investigationPileFor = (row) => row.status === "closed" ? "aside" : "desk";
  export const plainEditorText = (v) => String(v ?? ""); export const plainFinding = (v) => String(v ?? "");
  export const progressLine = () => ""; export const digStopControl = () => ({ visible: false, label: "Stop", disabled: false, line: null });
  export const recordKindFromUrl = () => "page"; export const redditFeedLabel = () => "r/longmont";
  export const redditFeedStatusLabel = () => ""; export const redditPostStateLabel = () => "";
  export const redditResultHeadline = () => ""; export const sentenceCase = (v) => String(v ?? "");
  export const stalledRunCopy = () => ""; export const worthItemOnDeskLine = () => ""; export const worthItemOnDeskReason = () => "";
`);
const modelPickerStub = stub(`
  import { createElement } from "react";
  export function ModelPicker(props) { return createElement("div", { className: "model-picker-stub", "data-value": props.value, "data-scope": props.scope, "data-effort": String(Boolean(props.onEffortChange)) }, createElement("span", null, props.label ?? "Digging model"), createElement("button", { type: "button", onClick: () => props.onChange("claude-sonnet") }, "Choose Claude Sonnet"), createElement("button", { type: "button", onClick: () => props.onChange("deepseek-flash") }, "Choose DeepSeek")); }
`);
const darkRailStub = stub(`
  export const newestTouchedFile = (rows) => rows.slice().sort((a,b) => Date.parse(b.updated_at)-Date.parse(a.updated_at))[0];
  export const darkFileToOpen = (rows, currentId, requestedId) => rows.some((row) => row.id === requestedId) ? requestedId : rows.some((row) => row.id === currentId) ? currentId : newestTouchedFile(rows)?.id ?? null;
  export const darkFilePickIsFinal = (rows, requestedId, fetchedAfterMount) => !fetchedAfterMount && rows.length === 0 ? false : requestedId == null ? true : fetchedAfterMount || rows.some((row) => row.id === requestedId);
  export const fullFileQuestion = (title) => title; export const signalCounts = () => ({ total: 0, covered: 0, toReview: 0 });
`);
const nullComponents = stub(`import { createElement } from "react"; export const DarkDialsPanel = () => null; export const PageWatchPanel = () => null; export function DarkFileDialog({ open, prefill, shared, onClose, onOpened }) { return open ? createElement("div", { role: "dialog", "data-question": prefill?.question ?? "", "data-tip": prefill?.tip ?? "", "data-explanation": prefill?.explanation ?? "", "data-model": shared?.model ?? "" }, shared ? [createElement("button", { key: "pick", type: "button", onClick: () => shared.onModelChoice("claude-sonnet") }, "Pick Claude Sonnet"), createElement("button", { key: "cancel", type: "button", onClick: () => onClose() }, "Cancel"), createElement("button", { key: "open", type: "button", onClick: () => { onOpened?.(2, { modelChoice: "claude-sonnet", modelEffort: null, modelChoiceExplicit: true }); onClose(); } }, "Open the file")] : null) : null; } export function Dialog({ open, children, primaryLabel, onPrimary }) { return open ? createElement("div", { role: "dialog" }, children, createElement("button", { onClick: onPrimary }, primaryLabel)) : null; } export function FollowUpDialog({ initial, onSubmit }) { return createElement("div", { role: "dialog", "aria-label": "New AI follow-up" }, initial.what, createElement("button", { onClick: () => onSubmit({ ...initial, schedule: "daily" }) }, "Start follow-up")); } export const InvestigationBriefCard = () => null; export const SectionTldr = () => null; export const SearchTrailEntry = () => null; export const ProviderSignInButton = () => null; export const PaperSetupGateNote = () => null;`);
const { ModelPicker: RealPicker } = await import("./model-picker-render.harness.mjs");
const imports = {
  "@/lib/news/dark-screen-copy": await moduleUrl("src/lib/news/dark-screen-copy.ts"),
  "./dark-use-selected-restart": await moduleUrl("src/routes/dark-use-selected-restart.ts"),
  "@/lib/news/dark-rail": darkRailStub,
  "@/lib/news/dark-closed-file": await moduleUrl("src/lib/news/dark-closed-file.ts"),
  "@/lib/news/dark-card-behavior": stub(`export const darkInvestigationPollMs = () => false; export const darkJobStepLine = (value) => String(value ?? ""); export const darkRestartNoteVisible = () => false;`),
  "@tanstack/react-router": routerStub,
  "@tanstack/react-query": queryStub,
  "@/components/desk-chrome": chromeStub,
  "@/components/states": statesStub,
  /*
    The real toast host is not mounted in this harness. Record what the desk
    asked to say, including any Undo, so a test can press it the way the editor
    would.
  */
  "@/components/desk-toast": stub(`
    export function deskToast(text, options = {}) {
      globalThis.__darkFlow.calls.toasts.push({ text, undo: options.undo ?? null, tone: options.tone ?? "ok" });
    }
    export function dismissDeskToast() {}
  `),
  "@/lib/news/dark": darkStub,
  "@/lib/news/job-progress": stub(`export const cancelStoryJob = async ({ data }) => { globalThis.__darkFlow.calls.stop.push(data); return { ok: true }; };`),
  "@/components/job-card-state": stub(`export const invalidateDeskJobs = () => {}; export const useDeskJobs = () => ({ data: globalThis.__darkFlow.fixtures.jobs ?? [], isPending: false, isError: false });`),
  "@/components/JobCard": stub(`export const DeskJobCard = () => null; export function JobCard() { return null; }`),
  "@/components/paper-setup-gate": stub(`export const usePaperSetupGate = () => ({ blocked: false });`),
  "@/components/PaperSetupGateNote": nullComponents,
  "@/lib/news/desk-copy": copyStub,
  "@/lib/paper-context-state": stub(`export { formatListDate, formatListDateTime, formatClockTime } from ${JSON.stringify(new URL("../src/lib/paper.ts", import.meta.url).href)}; import { formatListDate, formatListDateTime, formatClockTime } from ${JSON.stringify(new URL("../src/lib/paper.ts", import.meta.url).href)}; export const usePaperDateFormatters = () => ({ formatListDate, formatListDateTime, formatShortDate: () => "Sept. 26", formatClockTime });`),
  "@/components/dark-dials-panel": nullComponents,
  "@/components/model-picker": modelPickerStub,
  "@/components/dark-model-choice": await moduleUrl("src/components/dark-model-choice.ts", {
    "@/lib/news/model-choice": await moduleUrl("src/lib/news/model-choice.ts"),
    "@/lib/news/provider-registry": await moduleUrl("src/lib/news/provider-registry.ts"),
  }),
  "@/components/read-more-text": await moduleUrl("src/components/read-more-text.tsx", {
    "@/lib/news/pdf-read": await moduleUrl("src/lib/news/pdf-read.ts"),
  }),
  "@/components/first-run-picker-default": stub(`export const useFirstRunPickerSeed = () => {}; export const useFirstRunPickerDefault = () => "claude-haiku";`),
  "@/lib/news/dark-dials": stub(`export const scopeLabelsFor = () => ({ city: "Longmont", county: "Boulder County", region: "Region", adjacent: "Nearby" });`),
  "@/lib/news/editor-dialog-logic": stub(`export const DARK_LIMITS = [{ key: "quick", label: "Quick", minutes: 20, hops: 5 }, { key: "standard", label: "Standard", minutes: 120, hops: 5 }];`),
  "@/components/investigation-brief": stub(`export const InvestigationBriefCard = () => null; export const SectionTldr = () => null;`),
  "@/components/search-trail-entry": stub(`export const SearchTrailEntry = () => null;`),
  "@/lib/news/dark-fact-lines": stub(`export const dedupeFactLines = () => []; export const factLinesDropped = () => 0;`),
  "@/lib/news/html-text": stub(`export const captureBatchStats = () => globalThis.__darkFlow.fixtures.captureStats ?? ({ total: 0, blockedRatio: 0 }); export const readableCapture = () => ""; export const captureRefusalLabel = () => "";`),
  "@/lib/news/extraction-label": stub(`export const describeExtractionMethod = () => "";`),
  "@/lib/news/dark-seed": stub(`
    export const DARK_OPEN_KEY = "townreporter.dark.openId";
    export const takeDarkSeed = () => null;
    export function takeDarkFilePrefill(storage) {
      const raw = storage.getItem("townreporter.dark.prefill");
      if (raw == null) return null;
      storage.removeItem("townreporter.dark.prefill");
      return JSON.parse(raw);
    }
  `),
  "@/components/provider-signin-button": nullComponents,
  "@/lib/news/preflight": stub(`export const looksLikeProviderAuthFailure = () => false;`),
  // "Send to Desk" (Nov 21 2026): the desk validates the extension's hand-over
  // with these rules. The real module runs -- it only imports `zod`, which
  // `dom-harness`'s `import.meta.resolve` supplies -- so the tests exercise the
  // same validation the page runs rather than a second copy of it.
  "@/lib/news/reddit-desk-posts": await moduleUrl("src/lib/news/reddit-desk-posts.ts"),
  // The Arctic Shift reader (Nov 2026): the page shows the archive credit
  // `reddit.ts` owns, so the real module runs rather than a second copy of
  // the text a test would then be asserting against itself.
  "@/lib/news/reddit": await moduleUrl("src/lib/news/reddit.ts"),
  "@/components/dialogs/editor-dialogs": nullComponents,
  "@/components/page-watch-panel": nullComponents,
  "@/components/dialog": nullComponents,
  "@/components/follow-up-dialog": nullComponents,
  "@/lib/news/desk": stub(`export const createAiFollowUp = async () => ({ ok: true }); export const listFollowUpStoryOptions = async () => [];`),
  "@/lib/news/page-watch-actions": stub(`export const checkPageWatch = async () => ({ ok: true }); export const createPageWatch = async () => ({ ok: true, id: 1 });`),
  "@/lib/news/model-choice": stub(`export const darkModelChoice = (v) => v === "codex-sol" || v === "claude-sonnet" || v === "claude-haiku" ? v : "auto"; export const modelChoiceLabel = () => "Automatic"; export const ocrReaderModelChoice = (v) => v === "deepseek-flash" ? { choice: "auto", fallbackFrom: v, note: "DeepSeek cannot read page images. Automatic will be used." } : { choice: v, fallbackFrom: null, note: null }; export const shouldHydrateDarkModel = (selected, id, last, status) => selected === id && (last != null || status !== "investigating");`),
  "@/lib/news/provider-registry": stub(`export const defaultModelEffort = () => null; export const modelEffort = (_choice, effort) => effort ?? null;`),
};
const routeUrl = await (async () => {
  const { readFile } = await import("node:fs/promises");
  return (await import("./dom-harness.mjs")).transpileToUrl(await readFile(new URL("../src/routes/desk.dark.tsx", import.meta.url), "utf8"), "desk.dark.tsx", imports);
})();
const Route = (await import(routeUrl)).Route;

const file = { id: 1, title: "When was the notice posted?", status: "open", updated_at: "2026-10-08T12:00:00Z", limit_key: "standard", limit_minutes: 120, still_open: 0 };
const detail = {
  investigation: { ...file, ordinary_explanation: "A routine delay", scope_json: '{"scope":"city"}', budget: 5, hops: 0, last_model_choice: "codex-sol", pause_reason: null },
  artifacts: [], claims: [], hypotheses: [], searches: [], frontier: [], deadEnds: [], anomalies: [], entities: [], signals: [], sourceCaptures: [], investigationFollowUps: [], captureCounts: { captures: 0, readable: 0, unreadable: 0 },
};
detail.investigation.ordinary_explanation = "A routine delay";
globalThis.__darkFlow.fixtures = { investigations: [file], "worth-a-look": [], "tip-subreddit": { subreddit: "longmont" }, "dark-dials": { place: { city: "Longmont", county: "Boulder County" } }, "investigation-activity": [], "follow-up-story-options": [], detail };

export { window, React, createRoot, h, calls, file, detail, Route, RealPicker };
