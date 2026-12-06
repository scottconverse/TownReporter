import { challengeInvestigation, retryDarkRound } from "@/components/scoped-actions";
import type { ReactNode } from "react";
import { darkScreenData, darkScreenText, darkStoredDates } from "@/lib/news/dark-screen-copy";
import { ARCTIC_SHIFT_ATTRIBUTION } from "@/lib/news/reddit";
import { darkFilePickIsFinal, darkFileToOpen, fullFileQuestion } from "@/lib/news/dark-rail";
import { darkDecidePanelChoice } from "@/lib/news/dark-closed-file";
import { darkInvestigationPollMs, darkJobStepLine, darkRestartNoteVisible } from "@/lib/news/dark-card-behavior";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Busy, DeskShell, InkButton, Score, SecHead } from "@/components/desk-chrome";
import { ListSkeleton, Notice, ScreenError } from "@/components/states";
import { deskToast } from "@/components/desk-toast";
import { dismissSignal, fileRedditTip, getInvestigation, getArtifact, getArtifactOcrJob, listInvestigations, listWorthALook, parkInvestigation, previewNextDarkRoundModel, queuePacket, closeInvestigation, queueArtifactOcr, reopenParkedInvestigation, getTipSubreddit, investigationActivity, type InvestigationQueuePacket, type InvestigationRow } from "@/lib/news/dark";
import {
  refreshBrief,
  continueInvestigation,
  openDarkInvestigation,
  queueInvestigation,
  scanTipSubreddit,
} from "@/components/scoped-actions";
import { cancelStoryJob } from "@/lib/news/job-progress";
import type { JobProgressView } from "@/lib/news/job-progress";
import { invalidateDeskJobs, useDeskJobs } from "@/components/job-card-state";
import { DeskJobCard, JobCard } from "@/components/JobCard";
import { usePaperSetupGate } from "@/components/paper-setup-gate";
import { PaperSetupGateNote } from "@/components/PaperSetupGateNote";
import {
  blockedDigBannerText,
  editorError,
  editorPauseIsPageFailure,
  editorPauseReason,
  editorKindLabel,
  elapsedLabel,
  excerptForEditor,
  headlineFromUrl,
  humanFrontierLabel,
  darkJobActive,
  darkKeepControl,
  observedDarkJobFinished,
  organizationFromUrl,
  editorTitle,
  investigationPileFor,
  plainEditorText as storedEditorText,
  plainFinding,
  progressLine,
  DIG_STOP_ACK,
  digStopControl,
  recordKindFromUrl,
  redditFeedLabel,
  redditFeedStatusLabel,
  redditPostStateLabel,
  redditResultHeadline,
  redditSourceNote,
  sentenceCase,
  stalledRunCopy,
  worthItemOnDeskReason,
} from "@/lib/news/desk-copy";

type RedditScanResult = Extract<Awaited<ReturnType<typeof scanTipSubreddit>>, { ok: true }>;
import {
  REDDIT_DESK_BRIDGE_READY,
  REDDIT_DESK_READY,
  readRedditDeskEnvelope,
  type DeskPost,
} from "@/lib/news/reddit-desk-posts";
import { usePaperDateFormatters } from "@/lib/paper-context-state";
import { DarkDialsPanel } from "@/components/dark-dials-panel";
import { ModelPicker } from "@/components/model-picker";
import { useDarkModelChoice } from "@/components/dark-model-choice";
import { ReadMoreText } from "@/components/read-more-text";
import { useFirstRunPickerDefault, useFirstRunPickerSeed } from "@/components/first-run-picker-default";
import { scopeLabelsFor, type DarkScope } from "@/lib/news/dark-dials";
import { DARK_LIMITS } from "@/lib/news/editor-dialog-logic";
import { getDarkDials } from "@/lib/news/dark";
import { InvestigationBriefCard, SectionTldr } from "@/components/investigation-brief";
import { SearchTrailEntry } from "@/components/search-trail-entry";
import { dedupeFactLines, factLinesDropped } from "@/lib/news/dark-fact-lines";
import { captureBatchStats, readableCapture, captureRefusalLabel } from "@/lib/news/html-text";
import { describeExtractionMethod } from "@/lib/news/extraction-label";
import { DARK_OPEN_KEY, takeDarkFilePrefill, takeDarkSeed } from "@/lib/news/dark-seed";
import { shouldRestartDarkRoundOnSelectedModel } from "./dark-use-selected-restart";
import type { WorthSeed } from "@/lib/news/worth-a-look";
import { ProviderSignInButton } from "@/components/provider-signin-button";
import { looksLikeProviderAuthFailure } from "@/lib/news/preflight";
import { DarkFileDialog } from "@/components/dialogs/editor-dialogs";
import { PageWatchPanel } from "@/components/page-watch-panel";
import { Dialog } from "@/components/dialog";
import { FollowUpDialog, type FollowUpDialogInput } from "@/components/follow-up-dialog";
import { listFollowUpStoryOptions } from "@/lib/news/desk";
import { createAiFollowUp } from "@/components/scoped-actions";
import { checkPageWatch, createPageWatch } from "@/lib/news/page-watch-actions";
import {
  darkModelChoice,
  modelChoiceLabel,
  ocrReaderModelChoice,
  shouldHydrateDarkModel,
  type StoryModelChoice,
} from "@/lib/news/model-choice";
import {
  defaultModelEffort,
  modelEffort as validatedModelEffort,
  type ModelEffort,
} from "@/lib/news/provider-registry";

const plainEditorText = (text: string) => darkScreenText(storedEditorText(text));

export const Route = createFileRoute("/desk/dark")({
  component: DarkPage,
});

function darkDeskReadFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (/invalid byte sequence for encoding|empty body|unreadable|no readable text/i.test(raw)) {
    return "The page had no readable text";
  }
  if (/\b(?:401|403)\b|blocked|refused/i.test(raw)) return "The site refused the request";
  if (/\b5\d\d\b|server error|internal server error|sqlstate|database/i.test(raw)) {
    return "The page could not be read";
  }
  if (/failed to fetch|network|timeout|econnrefused|econnreset|socket hang up/i.test(raw)) {
    return "The server could not be reached";
  }
  return "The investigation list could not be read.";
}

function DarkPage() {
  const qc = useQueryClient();
  /*
    A hand-over the editor asked for on another screen -- an import's review
    screen, a lead's "Send to Dark Desk" -- carried in `sessionStorage` because
    a couple of long paragraphs cannot ride in a URL. It waits here until the
    Start-a-file dialog opens with it (see the mount effect below) and is
    cleared the moment the dialog closes, so a second visit to the desk does
    not offer the same file twice.
  */
  const [seedFromImport, setSeedFromImport] = useState("");
  /** The header's "+ Start a file": the drawn dialog, open or shut. */
  const [startOpen, setStartOpen] = useState(false);
  const [startPrefill, setStartPrefill] = useState<{ question?: string; tip?: string; explanation?: string }>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [expandedPiles, setExpandedPiles] = useState<Record<string, boolean>>({});
  const togglePile = (key: string) => setExpandedPiles((prev) => ({ ...prev, [key]: !prev[key] }));
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeOk, setNoticeOk] = useState(false);
  const [noticeFor, setNoticeFor] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const requestedOpenId = useRef<number | null>(null);
  const [fileFocusRequest, setFileFocusRequest] = useState<{ id: number } | null>(null);
  const [queued, setQueued] = useState<{
    leadId: number;
    invId: number;
    alreadyQueued: boolean;
  } | null>(null);
  const [queueError, setQueueError] = useState<{ invId: number; message: string } | null>(null);
  const [undoDisposition, setUndoDisposition] = useState<{ id: number; expiresAt: number } | null>(null);
  const [cardPhase, setCardPhase] = useState<string>("");
  const [claimedIds, setClaimedIds] = useState<string[]>([]);
  const phaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSignalId = useRef<string | null>(null);
  const wasInvestigating = useRef(false);
  const [redditResult, setRedditResult] = useState<RedditScanResult | null>(null);
  const [redditElapsed, setRedditElapsed] = useState(0);
  const [redditAnnounce, setRedditAnnounce] = useState("");
  const redditStartRef = useRef<number | null>(null);
  /*
    "Send to Desk": posts the editor collected with the Chrome extension while
    reading Reddit in their own browser. They arrive from the extension's
    content script on this origin, one message per button press. Nothing is
    filed until the editor ticks a post and presses the file button below.
  */
  const [deskPosts, setDeskPosts] = useState<DeskPost[] | null>(null);
  const [deskPicked, setDeskPicked] = useState<string[]>([]);
  const [deskFiled, setDeskFiled] = useState<string[]>([]);
  const [deskNotice, setDeskNotice] = useState("");

  useEffect(() => {
    const timerRef = phaseTimer;
    try {
      const raw = sessionStorage.getItem(DARK_OPEN_KEY);
      const requested = raw ? Number(raw) : null;
      if (requested != null && Number.isInteger(requested) && requested > 0) {
        requestedOpenId.current = requested;
        setOpenId(requested);
      }
      sessionStorage.removeItem(DARK_OPEN_KEY);
      // `takeDarkSeed` reads the hand-over once and clears the `sessionStorage`
      // copy, so this holds the lead for the dialog and the next visit to the
      // desk opens its own empty one.
      //
      // The dialog opens with it: a hand-over the editor asked for on another
      // screen ("Send it to Dark Desk") is the drawn start box "opened with its
      // text already in it" (`dark-seed.ts:10`), and the box lives in the
      // dialog since phase 2c. A seed that only filled a shut dialog would
      // leave the editor on the desk with nothing to see and no sign the
      // hypothesis arrived.
      const seed = takeDarkSeed(sessionStorage);
      if (seed) {
        setSeedFromImport(seed);
        setStartOpen(true);
      } else {
        const prefill = takeDarkFilePrefill(sessionStorage);
        if (prefill) {
          setStartPrefill(prefill);
          setStartOpen(true);
        }
      }
    } catch {
      /* ignore */
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!undoDisposition) return;
    const delay = Math.max(0, undoDisposition.expiresAt - Date.now());
    const timer = setTimeout(() => setUndoDisposition(null), delay);
    return () => clearTimeout(timer);
  }, [undoDisposition]);

  function claimCard(id: string) {
    setClaimedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }

  /*
    Where a notice shows. Before the Start-a-file dialog, this screen had two
    boxes -- the paste panel above the split and the open file's workspace --
    and a notice had to say which one it belonged to. Starting a file is the
    dialog's own press now and reports its refusals inside itself, so the only
    notices left are the file's, and there is one place to put them.
  */
  const showNotice = useCallback((text: string | null, ok = false, investigationId = openId) => {
    setNotice(text);
    setNoticeOk(ok);
    setNoticeFor(investigationId);
  }, [openId]);

  function rememberOpen(id: number) {
    setFileFocusRequest(null);
    setNotice(null);
    setNoticeFor(null);
    setOpenId(id);
    try {
      sessionStorage.removeItem(DARK_OPEN_KEY);
    } catch {
      /* ignore */
    }
  }

  function openWatchedFile(id: number) {
    rememberOpen(id);
    setFileFocusRequest({ id });
  }

  function beginDigPhase() {
    setCardPhase("Queueing investigation…");
  }

  function clearPhase() {
    if (phaseTimer.current) clearTimeout(phaseTimer.current);
    setCardPhase("");
  }

  const tipSubreddit = useQuery({queryKey:["tip-subreddit"],queryFn:()=>getTipSubreddit()});
  const redditLabel = tipSubreddit.data?.subreddit ? `r/${tipSubreddit.data.subreddit}` : "configured subreddit";
  const worth = useQuery({ queryKey: ["worth-a-look"], queryFn: () => listWorthALook() });
  /*
    Dismiss a signal, with the Queue's kill-undo shape: the row leaves the pile
    in the same paint as the press (optimistic removal from the cached list),
    the server write makes it stay gone, and a ten-second toast carries Undo,
    which is the same write with `undo: true` (restores the prior state). A
    failed press puts the row back and says why.
  */
  const dismiss = useMutation({
    mutationFn: async (v: { item: WorthSeed; index: number; undo?: boolean }) => {
      const result = await dismissSignal({ data: { kind: v.item.kind, id: v.item.id, undo: v.undo } });
      if (!result.ok) throw new Error(result.error);
      return result;
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ["worth-a-look"] });
      const previous = qc.getQueryData<WorthSeed[]>(["worth-a-look"]);
      qc.setQueryData<WorthSeed[]>(["worth-a-look"], (old) => {
        if (!old) return old;
        if (!v.undo) return old.filter((row) => row.id !== v.item.id);
        // Undo puts the card back where it was, in the same paint, rather than
        // waiting on the refetch to redraw it.
        if (old.some((row) => row.id === v.item.id)) return old;
        const next = [...old];
        next.splice(Math.min(Math.max(v.index, 0), next.length), 0, v.item);
        return next;
      });
      return { previous };
    },
    onSuccess: (_result, v) => {
      if (v.undo) {
        deskToast("Signal restored", { tone: "ok" });
      } else {
        deskToast("Signal dismissed", {
          duration: 10_000,
          undo: {
            label: "Undo",
            run: async () => {
              await dismiss.mutateAsync({ item: v.item, index: v.index, undo: true });
            },
          },
        });
      }
    },
    onError: (error, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(["worth-a-look"], ctx.previous);
      deskToast(`Could not dismiss that signal. ${editorError(String(error instanceof Error ? error.message : error)) || ""}`.trim(), { tone: "err" });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["worth-a-look"] });
    },
  });
  const investigations = useQuery({
    queryKey: ["investigations"],
    queryFn: () => listInvestigations(),
    // The file row's "Reading - N of M records" line is built from this
    // query. Poll it with the running card so captures and open records move
    // while a round is active; three seconds stays inside the card's limit.
    refetchInterval: (q) => darkInvestigationPollMs(q.state.data),
  });
  const darkSettings = useQuery({ queryKey: ["dark-dials"], queryFn: () => getDarkDials() });
  const noFiles = Boolean(
    investigations.data?.length === 0 && !investigations.isPending && !investigations.isError,
  );
  // Open the most recently touched file once, when the list first arrives.
  // A handoff can name a file newer than the shell's cached navigation list.
  // Do not spend the one automatic pick on that stale list: wait until the
  // requested row appears or a fetch made after this screen mounted proves it
  // is absent, then choose the requested file or the ordinary fallback.
  const autoOpened = useRef(false);
  useEffect(() => {
    const rows = investigations.data;
    if (autoOpened.current || !rows?.length) return;
    if (!darkFilePickIsFinal(rows, requestedOpenId.current, investigations.isFetchedAfterMount)) return;
    autoOpened.current = true;
    setOpenId((current) => darkFileToOpen(rows, current, requestedOpenId.current));
  }, [investigations.data, investigations.isFetchedAfterMount]);

  /*
    Which model digs (0.6.2).

    Dark Desk is the one surface that had no picker: every round ran on
    whatever `resolveProvider()` preferred on the machine. The choice is
    carried on the job (`desk_jobs.model_choice`) exactly as a draft's is, and
    remembered on the investigation, so "Keep digging" on a file that was
    started on Codex stays on Codex rather than quietly changing author.
  */
  const {
    model: modelChoice,
    effort: modelEffort,
    setModel: setModelChoice,
    setEffort: setModelEffort,
    pick: pickModelChoice,
    touched: modelChoiceTouched,
    assignment: darkAssignment,
  } = useDarkModelChoice();
  const darkDefaultModel = useFirstRunPickerDefault("dark");
  useFirstRunPickerSeed({
    surface: "dark",
    current: modelChoice,
    touched: () => modelChoiceTouched.current || darkAssignment.hasAssignment,
    apply: (choice) => {
      setModelChoice(choice);
      setModelEffort(defaultModelEffort(choice));
    },
  });
  /*
    Release H DHI-1: the "Start a file" dialog writes the page's model and effort
    as the editor picks them (one copy on screen). Cancel must put them back to
    what they were when the dialog opened; only a file that actually opens keeps
    the pick.
  */
  const startDialogBefore = useRef<{ model: StoryModelChoice; effort: ModelEffort | null; touched: boolean } | null>(null);
  const startDialogOpened = useRef(false);
  useEffect(() => {
    if (!startOpen) return;
    startDialogOpened.current = false;
    startDialogBefore.current = { model: modelChoice, effort: modelEffort, touched: modelChoiceTouched.current };
    // Only the open edge snapshots; a pick made inside the dialog must not reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startOpen]);
  const pickedFor = useRef<number | null>(null);
  const fileModelTouchedFor = useRef<number | null>(null);
  const fileModelExplicitFor = useRef<number | null>(null);
  const observedActiveDarkJob = useRef<{ investigationId: number; jobId: number } | null>(null);
  const [briefWaiting, setBriefWaiting] = useState(false);
  const detail = useQuery({
    queryKey: ["investigation", openId],
    queryFn: () => getInvestigation({ data: openId! }),
    enabled: openId != null,
    refetchInterval: (q) => {
      const st = q.state.data?.investigation.status;
      if (st === "investigating") return 2000;
      if (darkJobActive(q.state.data?.darkJob?.status)) return 2000;
      // The brief is its own job (0.6.2); poll while one is in flight.
      const bj = q.state.data?.briefJob;
      if (bj && (bj.status === "queued" || bj.status === "running")) return 2000;
      const cj = q.state.data?.challengeJob;
      if (cj && (cj.status === "queued" || cj.status === "running")) return 2000;
      return false;
    },
  });

  useEffect(() => {
    if (
      fileFocusRequest?.id !== openId ||
      detail.data?.investigation.id !== openId
    ) return;
    // Wait for the selected file's data to render before moving the editor.
    const workspace = document.getElementById("investigation-workspace");
    if (!workspace) return;
    workspace.scrollIntoView({ behavior: "auto", block: "start" });
    workspace.focus({ preventScroll: true });
    setFileFocusRequest(null);
  }, [fileFocusRequest, openId, detail.data]);

  /*
    Open a file, and the picker shows what that file was last dug with.

    Only once per file (`pickedFor`), so an editor who changes the model and
    then watches the round finish does not have their choice overwritten by
    the poll that lands a second later.
  */
  useEffect(() => {
    const last = detail.data?.investigation.last_model_choice;
    if (openId == null || pickedFor.current === openId) return;
    if (!detail.data) return;
    if (!shouldHydrateDarkModel(
      openId,
      detail.data.investigation.id,
      last,
      detail.data.investigation.status,
    )) return;
    if (fileModelTouchedFor.current === openId) {
      pickedFor.current = openId;
      return;
    }
    if (last == null && darkAssignment.isPending) return;
    const assignedDefault = darkAssignment.hasAssignment
      ? darkAssignment.resolution.providerId as StoryModelChoice
      : darkDefaultModel;
    if (last == null && assignedDefault == null) return;
    pickedFor.current = openId;
    const remembered = darkModelChoice(last ?? assignedDefault);
    setModelChoice(remembered);
    setModelEffort(last == null
      ? darkAssignment.hasAssignment
        ? darkAssignment.resolution.effort
        : defaultModelEffort(remembered)
      : validatedModelEffort(remembered, detail.data.run?.model_effort));
    fileModelExplicitFor.current = last == null ? null : openId;
  }, [openId, detail.data, darkDefaultModel, darkAssignment.isPending, darkAssignment.hasAssignment, darkAssignment.resolution.providerId, darkAssignment.resolution.effort, setModelChoice, setModelEffort]);

  /** A queued brief has landed (or failed); say so once and stop polling. */
  useEffect(() => {
    const bj = detail.data?.briefJob;
    if (!briefWaiting || !bj) return;
    if (bj.status === "queued" || bj.status === "running") return;
    setBriefWaiting(false);
    showNotice(
      bj.status === "completed"
        ? "The brief is written."
        : `No brief: ${editorError(bj.error ?? "") || "the job did not finish."}`,
      bj.status === "completed",
    );
  }, [detail.data?.briefJob, briefWaiting, showNotice]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["worth-a-look"] });
    void qc.invalidateQueries({ queryKey: ["investigations"] });
    void qc.invalidateQueries({ queryKey: ["dark-runs"] });
    if (openId != null) void qc.invalidateQueries({ queryKey: ["investigation", openId] });
    /*
      FB1: every press on this screen that starts a job -- Keep digging, Start
      digging, Follow this lead, Write the brief, Read selected pages -- funnels
      its refresh through here, so the Dark Desk's card appears at once instead
      of on the next idle poll. Before this the screen had no card at all.
    */
    invalidateDeskJobs(qc);
  };

  const detailInvestigationId = detail.data?.investigation.id;
  const currentDarkJob = detail.data?.darkJob;
  const liveJobStage = darkJobActive(currentDarkJob?.status)
    ? String(currentDarkJob?.stage ?? "").trim()
    : "";
  useEffect(() => {
    if (openId == null || detailInvestigationId !== openId) return;
    const job = currentDarkJob;
    if (job && darkJobActive(job.status)) {
      observedActiveDarkJob.current = { investigationId: openId, jobId: job.id };
      return;
    }
    if (!observedDarkJobFinished(observedActiveDarkJob.current, openId, job)) return;
    observedActiveDarkJob.current = null;
    // Unit DD1, item 3: the run this editor asked to stop has actually ended,
    // so the desk stops saying "Stopping…" -- this is the only place it clears.
    setStopRequestedFor((asked) => (job && asked === job.id ? null : asked));
    clearPhase();
    void qc.invalidateQueries({ queryKey: ["worth-a-look"] });
    void qc.invalidateQueries({ queryKey: ["investigations"] });
    void qc.invalidateQueries({ queryKey: ["dark-runs"] });
  }, [openId, detailInvestigationId, currentDarkJob, qc]);

  /*
    The model and effort the Start-a-file dialog was set to, for the first round
    only.

    The dialog hands its pick back with the new id, and the round it starts is
    issued in the same tick -- one render before `setModelChoice` could take
    effect, so reading the state there would dig with the previous file's
    model. Holding the pick in a ref and consuming it here is what makes the
    dialog's pick the model that actually runs; later rounds ("Keep digging",
    the picker under the file) read the state as before.

    Unit CY item 9: the ref carries the effort too. The dialog now draws the
    Effort select the reference draws (`Desk Dialogs.dc.html:89-93`), and an
    effort the editor turned that is then thrown away here would be the same
    lie as a model pick thrown away -- the row they saw would not be the row
    that ran. An untouched effort arrives as null and resolves to the surface
    default, which is what this round ran at before the select existed.
  */
  const firstRoundPick = useRef<{ choice: StoryModelChoice; effort: ModelEffort | null; explicit: boolean } | null>(null);
  /*
    Unit U25, B4: stop a running dig.

    `cancelStoryJob` is the same server function the follow-ups' Cancel uses --
    it checks that the job is in this newsroom and does not look at the kind,
    so a `dark` job needs no new route. The flag is a request: the worker reads
    it at its next boundary, which is why the copy says "at its next step"
    rather than claiming the run has stopped. The poll below picks the change
    up, so nothing else has to be invalidated by hand.
  */
  /*
    Unit DD1, item 3: which running job this editor has already asked to stop.

    `stop.isPending` is true only while the request is travelling, so on its own
    it turned the button back into "Stop this dig" about a second into a stop
    that takes a minute and a half -- the walkthrough of 2026-09-30 measured
    102 s of the desk saying nothing. This is cleared when the observed job
    actually ends (see the effect below), which is the only honest point at
    which "Stopping…" stops being true.
  */
  const [stopRequestedFor, setStopRequestedFor] = useState<number | null>(null);
  const [restartOnSelectedAfterStopFor, setRestartOnSelectedAfterStopFor] = useState<number | null>(null);
  const restartedSelectedFor = useRef<number | null>(null);
  const stop = useMutation({
    mutationFn: (jobId: number) => cancelStoryJob({ data: { jobId } }),
    onSuccess: () => {
      showNotice(DIG_STOP_ACK, true);
      invalidate();
    },
    onError: (err) => {
      const msg =
        editorError(err instanceof Error ? err.message : "Could not stop the run") ||
        "Could not stop the run";
      // The press did not land, so the desk must stop claiming it did.
      setStopRequestedFor(null);
      setRestartOnSelectedAfterStopFor(null);
      restartedSelectedFor.current = null;
      showNotice(msg, false);
    },
  });
  const retrySelected = useMutation({
    mutationFn: () => {
      if (currentDarkJob?.id == null) throw new Error("There is no running round to restart.");
      return retryDarkRound({
        data: {
          jobId: currentDarkJob.id,
          nextModel: false,
          modelChoice,
          modelEffort,
          modelChoiceExplicit: fileModelExplicitFor.current === openId,
        },
      });
    },
    onSuccess: (result) => {
      if (!result.ok) {
        showNotice(editorError(result.error ?? "") || "Could not restart this round.");
        return;
      }
      showNotice(`Restarted on ${result.model}.`, true);
      invalidateDeskJobs(qc);
      if (openId != null) void qc.invalidateQueries({ queryKey: ["investigation", openId] });
      void qc.invalidateQueries({ queryKey: ["investigations"] });
    },
    onError: (error) => {
      showNotice(editorError(error instanceof Error ? error.message : "") || "Could not restart this round.");
    },
  });
  /*
    Use selected model is the running-round counterpart of Retry: stop the old
    round, then use the same retryDarkRound path once that job has settled. A
    normal continueInvestigation call cannot do this because it correctly
    refuses to queue a second round over a live one.
  */
  const retrySelectedRound = retrySelected.mutate;
  useEffect(() => {
    const pendingJobId = restartOnSelectedAfterStopFor;
    if (!shouldRestartDarkRoundOnSelectedModel(
      pendingJobId,
      currentDarkJob,
      restartedSelectedFor.current === pendingJobId,
    )) return;
    // The stop can lose its race with a round that finishes first. The helper
    // treats every finished state as the same safe restart point, and this ref
    // makes the replacement launch exactly once even if another poll lands.
    restartedSelectedFor.current = pendingJobId;
    setRestartOnSelectedAfterStopFor(null);
    retrySelectedRound();
  }, [restartOnSelectedAfterStopFor, currentDarkJob, retrySelectedRound]);

  const advance = useMutation({
    mutationFn: (id: number) => {
      const picked = firstRoundPick.current;
      firstRoundPick.current = null;
      return continueInvestigation({
        data: picked
          ? { id, modelChoice: picked.choice, modelEffort: picked.effort, modelChoiceExplicit: picked.explicit }
          : { id, modelChoice: modelChoice, modelEffort: modelEffort, modelChoiceExplicit: fileModelExplicitFor.current === id },
      });
    },
    onSuccess: (res) => {
      if (!res || res.ok !== true) {
        const raw = res && "error" in res ? String(res.error ?? "") : "Research failed";
        /*
          A preflight refusal (QA-002) carries its own `kind`, and its
          `error` field is already the plain-English guidance
          (`scanPreflight`'s GUIDANCE table) — never engine text. Routing it
          through `editorError` was actively harmful: that function's
          `/AI is not available/i` and `/claude code/i` matchers, written for
          mid-round failures, caught the guidance sentence too (it names
          "Claude Code" as one of the setup options) and rewrote it into
          "The writing model did not finish this round... Click Keep digging
          to continue" — inviting exactly the retry-that-cannot-help the
          preflight exists to prevent. Show the guidance as written for a
          refusal; keep `editorError`'s translation for every other failure.
        */
        const isPreflightRefusal = Boolean(res && typeof res === "object" && "kind" in res);
        const msg = isPreflightRefusal ? raw : editorError(raw) || "This round did not finish.";
        showNotice(msg, false);
        clearPhase();
        invalidate();
        return;
      }
      setNotice(null);
      invalidate();
    },
    onError: (err) => {
      const msg =
        editorError(err instanceof Error ? err.message : "Research failed") || "Research failed";
      showNotice(msg, false);
      clearPhase();
      invalidate();
    },
  });

  function afterOpen(id: number, cardId?: string) {
    // This file was created with the picker value already on screen. Bind it
    // before the first open-state payload can hydrate Automatic and lock the
    // new id while the async job is still being committed.
    pickedFor.current = id;
    if (cardId) claimCard(cardId);
    rememberOpen(id);
    setNotice(null);
    beginDigPhase();
    invalidate();
    requestAnimationFrame(() => {
      document
        .getElementById("investigation-workspace")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    advance.mutate(id);
  }

  const toQueue = useMutation({
    mutationFn: ({ id, preview }: { id: number; preview: InvestigationQueuePacket }) => queueInvestigation({ data: { id, preview } }),
    onMutate: ({ id }) => {
      // Clear any stale error/confirmation from a previous attempt on this
      // file so a retry does not show two contradictory banners at once.
      setQueueError((prev) => (prev?.invId === id ? null : prev));
    },
    onSuccess: (res, { id }) => {
      void qc.invalidateQueries({ queryKey: ["leads"] });
      if (res?.ok) {
        setQueueError(null);
        setQueued({ leadId: res.leadId, invId: id, alreadyQueued: Boolean(res.alreadyQueued) });
        setUndoDisposition({ id, expiresAt: Date.now() + 10_000 });
      } else {
        setQueueError({ invId: id, message: editorError(res?.error ?? "") || "Could not send to the queue." });
      }
    },
    onError: (err, { id }) => {
      setQueueError({
        invId: id,
        message: editorError(err instanceof Error ? err.message : "") || "Could not send to the queue.",
      });
    },
  });

  const followLead = useMutation({
    mutationFn: (seed: { paste: string; title: string }) => openDarkInvestigation({ data: seed }),
    onMutate: () => {
      setCardPhase("Starting…");
    },
    onSuccess: (res, seed) => {
      if (!res?.ok || !res.investigationId) {
        showNotice("Could not follow that lead.");
        clearPhase();
        return;
      }
      afterOpen(res.investigationId, seed.title);
    },
    onError: (err) => {
      showNotice(
        editorError(err instanceof Error ? err.message : "Could not follow that lead"),
      );
      clearPhase();
    },
  });

  const challengeCase = useMutation({
    mutationFn: (id: number) => challengeInvestigation({ data: { id, modelChoice: modelChoice, modelEffort: modelEffort, modelChoiceExplicit: fileModelExplicitFor.current === id } }),
    onSuccess: (result, id) => {
      if (openId !== id) return;
      if (!result.ok) {
        showNotice(editorError(result.error ?? "") || "Could not challenge this case.", false, id);
        return;
      }
      showNotice("Challenging the case…", true, id);
      invalidate();
    },
    onError: (error, id) => {
      if (openId === id) showNotice(editorError(error instanceof Error ? error.message : "") || "Could not challenge this case.", false, id);
    },
  });

  const closeWithoutFinding = useMutation({
    mutationFn: (input: { id: number; note: string }) => closeInvestigation({ data: input }),
    onSuccess: (result, input) => {
      if (!result.ok) {
        showNotice(editorError(result.error ?? "") || "Could not close this file.");
        return;
      }
      setUndoDisposition({ id: input.id, expiresAt: Date.now() + 10_000 });
      showNotice("Closed with no finding. The file stays readable.", true);
      invalidate();
    },
    onError: (error) => showNotice(editorError(error instanceof Error ? error.message : "") || "Could not close this file."),
  });

  const park = useMutation({
    mutationFn: (id: number) => parkInvestigation({ data: id }),
    onSuccess: (_result, id) => {
      rememberOpen(id);
      setUndoDisposition({ id, expiresAt: Date.now() + 10_000 });
      showNotice("Set aside. Pull it back from that pile anytime.", true);
      invalidate();
    },
    onError: (err) => {
      showNotice(editorError(err instanceof Error ? err.message : "") || "Could not set that aside.");
    },
  });

  const pullBack = useMutation({
    mutationFn: (id: number) => reopenParkedInvestigation({ data: id }),
    onSuccess: (res) => {
      if (res?.ok && res.investigationId) {
        rememberOpen(res.investigationId);
        setUndoDisposition(null);
        setNotice(null);
      } else {
        showNotice("Could not pull that back.");
      }
      invalidate();
    },
    onError: (err) => {
      showNotice(editorError(err instanceof Error ? err.message : "") || "Could not pull that back.");
    },
  });

  /**
   * Read the town's subreddit for tips.
   *
   * Its own button rather than part of the scan, because it spends a budget
   * that is not ours: the Arctic Shift archive asks callers to stay inside
   * its rate limit, so this runs when an editor asks and not on a timer.
   */
  // SG1 / Option A: every press on this screen that starts a Dark Desk run.
  const paperGate = usePaperSetupGate("start a Dark Desk run");
  const reddit = useMutation({
    mutationFn: () => scanTipSubreddit(),
    onMutate: () => {
      setRedditResult(null);
    },
    onSuccess: (res) => {
      if (!res?.ok) {
        showNotice("The Arctic Shift archive did not answer. Try again in a few minutes.");
        setRedditAnnounce("The Arctic Shift archive did not answer.");
        return;
      }
      const parts: string[] = [];
      parts.push(
        res.filed
          ? `Filed ${res.filed} tip${res.filed === 1 ? "" : "s"} from r/${res.subreddit}.`
          : `Nothing new in r/${res.subreddit}.`,
      );
      parts.push(`Read ${res.read} posts, ${res.civic} looked civic.`);
      parts.push(res.enrichment.reason);
      if (res.alreadyKnown) parts.push(`${res.alreadyKnown} already on the desk.`);
      if (res.incomplete && res.reason) parts.push(res.reason);
      // A quiet subreddit is a successful read, not a failure — style it as
      // one. Only an actual incomplete/failed read gets the err styling.
      showNotice(parts.join(" "), !res.incomplete);
      setRedditResult(res);
      setRedditAnnounce(`Finished reading r/${res.subreddit}. ${redditResultHeadline(res)}.`);
      invalidate();
    },
    onError: (err) => {
      const msg = editorError(err instanceof Error ? err.message : "") || "The Arctic Shift archive did not answer.";
      showNotice(msg);
      setRedditAnnounce(msg);
    },
  });

  const fileTip = useMutation({
    mutationFn: (post: { url: string; title: string; excerpt: string; updated: string; author: string }) =>
      fileRedditTip({ data: post }),
    onSuccess: (res, post) => {
      /*
        FB7, item 1: the `catch {}`-free rule, applied to the one press on this
        screen that answered a refusal with a bare `return`.

        `fileRedditTipFor` answers `{ok:true, filed:false}` when the tip is
        already on the desk -- the honest answer to a second press, and the
        shape the old code took as "nothing to do, say nothing". So the editor
        pressed File as tip on a tip that was already filed and the desk did
        absolutely nothing: no chip, no toast, no change. It says so now, in
        the ok tone, because a refusal to duplicate is not a failure.
      */
      if (!res?.ok) {
        showNotice("Could not file that tip.");
        return;
      }
      if (!res.filed) {
        showNotice("That tip is already on the Dark Desk — nothing was filed twice.", true);
        return;
      }
      const markFiled = (p: RedditScanResult["topScores"][number]) =>
        p.url === post.url ? { ...p, state: "filed" as const } : p;
      setRedditResult((prev) =>
        prev
          ? {
              ...prev,
              topScores: prev.topScores.map(markFiled),
              nearMisses: prev.nearMisses.map(markFiled),
            }
          : prev,
      );
      invalidate();
    },
    onError: (err) => {
      showNotice(editorError(err instanceof Error ? err.message : "") || "Could not file that tip.");
    },
  });

  /*
    The extension's content script answers a "ready" message with whatever the
    toolbar button stored for this page. The listener is attached first, so the
    answer cannot arrive before it; and every field is re-validated by
    `readRedditDeskEnvelope` -- origin, source and payload -- before it is
    shown. A message that is not ours is ignored and changes nothing.
  */
  useEffect(() => {
    const askBridge = () => window.postMessage({ type: REDDIT_DESK_READY }, window.location.origin);
    const onMessage = (event: MessageEvent) => {
      /*
        The extension's bridge announces itself once it is listening. If this
        page mounted first, its first ask had no listener; this is the cue to
        ask again. Same two speaker checks as the payload below.
      */
      if (
        event.source === window &&
        event.origin === window.location.origin &&
        event.data &&
        event.data.type === REDDIT_DESK_BRIDGE_READY
      ) {
        askBridge();
        return;
      }
      const posts = readRedditDeskEnvelope({
        origin: event.origin,
        ownOrigin: window.location.origin,
        source: event.source,
        ownWindow: window,
        data: event.data,
      });
      if (posts == null) return;
      setDeskPosts(posts);
      setDeskPicked([]);
      setDeskFiled([]);
      setDeskNotice(
        posts.length
          ? `${posts.length} post${posts.length === 1 ? "" : "s"} sent from Reddit.`
          : "No posts found on this page.",
      );
    };
    window.addEventListener("message", onMessage);
    askBridge();
    return () => window.removeEventListener("message", onMessage);
  }, []);

  /*
    File the ticked posts one at a time, through the same `fileRedditTip` the
    Reddit check uses, so the sign-in check and the permalink de-dup are the
    desk's own and not a second copy. An already-filed tip comes back
    `{ok:true, filed:false}` and is reported as such rather than as a failure.
  */
  const fileDeskPicks = useMutation({
    mutationFn: async (posts: DeskPost[]) => {
      const filed: string[] = [];
      let already = 0;
      let failed = 0;
      let error = "";
      for (const post of posts) {
        try {
          const res = await fileRedditTip({
            data: { url: post.url, title: post.title, excerpt: post.excerpt, updated: post.time, author: post.author },
          });
          if (res?.ok && res.filed) filed.push(post.url);
          else if (res?.ok) already += 1;
          else failed += 1;
        } catch (err) {
          failed += 1;
          if (!error) error = editorError(err instanceof Error ? err.message : "") ?? "";
        }
      }
      return { filed, already, failed, error };
    },
    onSuccess: ({ filed, already, failed, error }) => {
      setDeskFiled((prev) => [...prev, ...filed]);
      setDeskPicked((prev) => prev.filter((url) => !filed.includes(url)));
      const parts: string[] = [];
      if (filed.length) parts.push(`Filed ${filed.length} tip${filed.length === 1 ? "" : "s"}.`);
      if (already) parts.push(`${already} already on the desk.`);
      if (failed) parts.push(error ? `${failed} could not be filed: ${error}` : `${failed} could not be filed.`);
      setDeskNotice(parts.join(" ") || "Nothing was filed.");
      if (filed.length) invalidate();
    },
    onError: (err) => {
      setDeskNotice(editorError(err instanceof Error ? err.message : "") || "Could not file those tips.");
    },
  });

  // Elapsed time for the "Reading r/longmont" panel. The client cannot see
  // per-feed progress — one synchronous server call — so this is honest
  // about what it shows: how long the read has taken, not how far along it
  // is. Announced at start and end only (redditAnnounce), never per tick.
  useEffect(() => {
    if (!reddit.isPending) return;
    redditStartRef.current = Date.now();
    setRedditElapsed(0);
    setRedditAnnounce(`Reading ${redditLabel} from the Arctic Shift archive, paced eight seconds apart.`);
    const id = setInterval(() => {
      if (redditStartRef.current != null) {
        setRedditElapsed(Math.floor((Date.now() - redditStartRef.current) / 1000));
      }
    }, 1000);
    return () => clearInterval(id);
  }, [reddit.isPending, redditLabel]);

  const writeBrief = useMutation({
    mutationFn: (id: number) => refreshBrief({ data: { id, modelChoice: modelChoice, modelEffort: modelEffort, modelChoiceExplicit: fileModelExplicitFor.current === id } }),
    onSuccess: (res) => {
      if (!res?.ok) {
        showNotice(res?.error ? `No brief: ${editorError(res.error) || "the request did not finish."}` : "No brief written.");
        return;
      }
      // Queued, not written: the brief is a job now, and the file view below
      // polls until it lands. See `startBriefJob` in src/lib/news/dark.ts.
      setBriefWaiting(true);
      showNotice("Writing the brief…", true);
      invalidate();
    },
    onError: (err) =>
      showNotice(editorError(err instanceof Error ? err.message : "") || "Could not write the brief."),
  });

  const starting = followLead.isPending;
  const digging = advance.isPending || darkJobActive(detail.data?.darkJob?.status);
  const busyStart = starting;

  useEffect(() => {
    if (openId == null || digging || starting) return;
    try {
      const auto = sessionStorage.getItem("townreporter.dark.autodig");
      if (auto && Number(auto) === openId) {
        sessionStorage.removeItem("townreporter.dark.autodig");
        beginDigPhase();
        advance.mutate(openId);
      }
    } catch {
      /* ignore */
    }
  }, [openId, digging, starting, advance]);
  const inv = detail.data?.investigation;
  // See `runLooksStalled` in `src/lib/news/jobs.ts`: true only when the
  // investigation claims to still be running but no live job is behind it,
  // most likely because the app restarted mid-round. Gates the busy UI so a
  // dead round does not poll and spin forever with "Keep digging" disabled.
  const stalled = Boolean(detail.data?.stalled);
  /**
   * Is a dig actually in flight for the open file? The one expression the
   * workspace's busy state and the Stop control are both drawn from, so the
   * button cannot offer to stop a run the page has already given up on.
   */
  const keepControl = darkKeepControl({
    jobStatus: currentDarkJob?.status,
    investigationStatus: inv?.status,
    stalled,
    starting: advance.isPending,
    stopRequested: stopRequestedFor != null && stopRequestedFor === currentDarkJob?.id,
  });
  const digRunning = keepControl.running;
  useEffect(() => {
    const now = digRunning;
    if (wasInvestigating.current && !now) clearPhase();
    wasInvestigating.current = now;
  }, [digRunning]);
  const liveLine = progressLine({
    running: digRunning,
    status: digRunning
      ? (inv?.status ?? "investigating")
      : inv?.status === "investigating"
        ? "paused"
        : (inv?.status ?? "open"),
    hops: inv?.hops ?? 0,
    budget: inv?.budget ?? 5,
    // Unit DD1, item 6: the whole file's captures, not the page's sixty rows,
    // so the line the live run writes agrees with the two counters beside it.
    artifacts: detail.data?.captureCounts?.captures ?? 0,
    searches: detail.data?.searches.length ?? 0,
    claims: detail.data?.claims.length ?? 0,
  });
  const allInv = darkScreenData(investigations.data ?? []);
  const active = allInv.filter((row) => investigationPileFor(row) === "desk");
  const waitingFiles = allInv.filter((row) => investigationPileFor(row) === "waiting");
  const parked = allInv.filter((row) => investigationPileFor(row) === "aside");
  const hasEverStartedFollowUp = allInv.some((row) =>
    row.has_ai_followup || row.waiting_follow_up || row.found_follow_up,
  );
  /*
    FB7, item 5 (A2c C6). "An r/longmont tip card still disappears unopened
    ... with 'SET ASIDE 0' throughout."

    The card was drawn here and then was not, because `worthItemOnDesk` hides
    any card whose title fuzzily matches an investigation's -- and the screen
    said nothing about it. The counter the editor checked counts PARKED FILES,
    which is a different thing, so the card simply left with no trace.

    Cards already attached to a file or claimed for a follow-up do not appear
    in this review group. Every remaining card opens the start-a-file dialog.
  */
  const worthRows = darkScreenData(worth.data ?? []).map((item) => ({
    item,
    off: worthItemOnDeskReason(item, allInv, claimedIds),
  }));
  const inbox = worthRows.filter((row) => !row.off).map((row) => row.item);
  const investigationListFailed = investigations.isError && !investigations.data;
  const detailReadFailed = openId != null && detail.isError && !detail.data;
  const darkDeskReadError = investigationListFailed
    ? investigations.error
    : detailReadFailed
      ? detail.error
      : null;
  const loadingFile = !noFiles && !darkDeskReadError && (
    (investigations.isPending && !investigations.data) ||
    (openId != null && detail.isPending && !detail.data) ||
    (Boolean(investigations.data?.length) && openId == null)
  );
  const retryDarkDeskRead = () => {
    if (investigationListFailed) void investigations.refetch();
    else void detail.refetch();
  };

  function chooseSignal(item: WorthSeed) {
    pendingSignalId.current = item.id;
    /*
      The question travels with the tip. A signal already carries the question
      the desk wants answered (`rankWorthItems` writes `item.question`), and
      the dialog's "Open the file" is refused until the question has eight
      characters (`darkProblem`). Prefilling only the tip is what left that
      button disabled -- a not-allowed cursor and nothing happening -- for
      every card in this pile.
    */
    setStartPrefill({ question: item.question, tip: item.seed });
    setStartOpen(true);
  }

  return (
    /*
      No `night` prop: Dark Desk is a page, not a theme. Before 0.6.72 this
      route passed it, which forced `.night` on the shell whatever
      `townreporter.desk.mode` said -- so the "light" capture of this screen
      rendered dark, `data-appearance` disagreed with the page, and the shell
      hid its own appearance toggle (desk-chrome.tsx shows it only when `night`
      is false). The desk's appearance is the editor's, on every desk page.
    */
    <DeskShell title="Dark Desk" kicker="Investigations · nothing here prints on its own" hideTitle>
      {/*
        The drawn header: kicker, title, the page's own action, rule. The
        drawing's "+ Start a file" opens the Start-a-Dark-Desk-file dialog, and
        so does this: the dialog owns the question, the tip, the ordinary
        explanation, the Limits dial and the model, and it opens the file. The
        drawing puts no form in the rail: the rail is the index of files, and a
        form at the top of it pushed the first file out of the first screenful.
      */}
      <div className="astra-head">
        <div>
          <p className="kick">Investigations · nothing here prints on its own</p>
          <h1 className="h1">Dark Desk</h1>
        </div>
        <div className="astra-head-acts">
          <button type="button" className="btn quiet" aria-expanded={settingsOpen} aria-controls="dark-settings" onClick={() => setSettingsOpen(!settingsOpen)}>Settings</button>
          {/* SG1 / Option A: starting a file is the start of a Dark Desk run,
              which searches and spends. Disabled, with the reason in text,
              until the paper is set up. */}
          <button
            type="button"
            className="btn solid"
            disabled={paperGate.blocked}
            onClick={() => {
              setStartPrefill(undefined);
              setStartOpen(true);
            }}
          >
            + Start a file
          </button>
          <PaperSetupGateNote gate={paperGate} />
        </div>
      </div>
      {/*
        Start a Dark Desk file, as drawn. The dialog opens the file and stops
        there (`editor-dialogs.tsx`); this screen starts the first round from
        `onOpened`, where the activity log and the stop are on screen.

        `seed` is a hand-over from another screen -- an import's review screen,
        a lead's "Send to Dark Desk" -- and is cleared on close so the same file
        is not offered twice.
      */}
      <DarkFileDialog
        open={startOpen}
        defaultLimit={darkSettings.data?.defaultLimitKey ?? "standard"}
        defaultModel={modelChoice}
        defaultEffort={modelEffort}
        defaultModelExplicit={modelChoiceTouched.current}
        shared={{
          model: modelChoice,
          effort: modelEffort,
          onModelChoice: (choice) => {
            pickModelChoice(choice);
          },
          onModelEffort: setModelEffort,
        }}
        seed={seedFromImport || undefined}
        prefill={startPrefill}
        onClose={() => {
          // Cancel (or Escape) puts the page's model back as it was before the
          // dialog opened. The opened file's own close keeps the pick.
          const before = startDialogBefore.current;
          startDialogBefore.current = null;
          if (before && !startDialogOpened.current) {
            setModelChoice(before.model);
            setModelEffort(before.effort);
            modelChoiceTouched.current = before.touched;
          }
          setStartOpen(false);
          setSeedFromImport("");
          setStartPrefill(undefined);
          pendingSignalId.current = null;
        }}
        onOpened={(id, run) => {
          startDialogOpened.current = true;
          // The editor's pick, for the first round: `afterOpen` issues the
          // round in this same tick, before `setModelChoice` can be read.
          const picked = run.modelChoice ? darkModelChoice(run.modelChoice) : null;
          if (picked) {
            /*
              Unit CY item 9: the dialog's Effort wins when it was touched, and
              the model's own default stands in when it was not -- the same
              resolution `DarkDialsPanel` uses a few hundred lines down
              (`onModelChoice` -> `defaultModelEffort`), so the panel and the
              round agree on what is running.
            */
            const effort = validatedModelEffort(picked, run.modelEffort) ?? defaultModelEffort(picked);
            firstRoundPick.current = { choice: picked, effort, explicit: run.modelChoiceExplicit === true };
            fileModelTouchedFor.current = id;
            fileModelExplicitFor.current = run.modelChoiceExplicit ? id : null;
            setModelChoice(picked);
            setModelEffort(effort);
          } else {
            const choice = darkDefaultModel ?? modelChoice;
            fileModelTouchedFor.current = id;
            fileModelExplicitFor.current = run.modelChoiceExplicit ? id : null;
            setModelChoice(choice);
            setModelEffort(defaultModelEffort(choice));
          }
          const signalId = pendingSignalId.current;
          pendingSignalId.current = null;
          afterOpen(id, signalId ?? undefined);
        }}
      />
      {/*
        The drawing's grid: a 320px rail of piles on the left, the open file on
        the right (desk-astra.css `.astra-split-deep`). The rail is the desk's
        index -- every file, every unopened signal -- so an editor can switch
        files without leaving the one they are reading. The columns sit beside
        each other when this content area reaches 900px; narrower areas stack.
      */}
      <div className="astra-deep-container">
      <section id="dark-settings" className="astra-settings-panel" hidden={!settingsOpen} aria-labelledby="dark-settings-title">
        <div className="astra-settings-head">
          <h2 id="dark-settings-title">Dark Desk settings</h2>
          <button type="button" className="btn quiet" onClick={() => setSettingsOpen(false)}>Close</button>
        </div>
        <div className="astra-settings-body">
          <DarkDialsPanel
            modelChoice={modelChoice}
            onModelChoice={(choice) => {
              pickModelChoice(choice);
            }}
            modelEffort={modelEffort}
            onModelEffort={setModelEffort}
            modelDisabled={digging || busyStart}
          />
          <PageWatchPanel files={investigations.data ?? []} onOpenFile={openWatchedFile} />
        </div>
      </section>
      <div className={"astra-split-deep" + (noFiles ? " astra-empty-desk" : "")}>
        <div className="astra-piles" hidden={noFiles}>
          <div className="astra-pile" hidden={!active.length && !investigations.isPending && !investigations.isError}>
            <div className="astra-pile-h">
              <span>Open files</span>
              <span>{investigations.data ? active.length : ""}</span>
            </div>
            {investigations.isError && !investigations.data ? (
              <div className="astra-pile-pad">
                <ScreenError
                  message={
                    darkDeskReadFailureReason(investigations.error)
                  }
                  onRetry={() => void investigations.refetch()}
                  retrying={investigations.isRefetching}
                />
              </div>
            ) : investigations.isPending && !active.length ? (
              <div className="astra-pile-pad">
                <ListSkeleton rows={3} />
              </div>
            ) : active.length > 0 ? (
              (expandedPiles.open ? active : active.slice(0, 5)).map((row) => (
              <DeskFileCard
                key={row.id}
                row={row}
                selected={row.id === openId}
                onOpen={() => rememberOpen(row.id)}
              />
            ))
            ) : null}
            <PileShowAll count={active.length} expanded={Boolean(expandedPiles.open)} onToggle={() => togglePile("open")} />
          </div>

          <div
            className="astra-pile"
            hidden={!inbox.length && !worth.isPending && !worth.isError && !deskPosts}
          >
            <div className="astra-pile-h">
              <span>Signals to review</span>
              <span>{inbox.length}</span>
            </div>
            {worth.isError && !worth.data ? (
              <div className="astra-pile-pad">
                <ScreenError
                  message={
                    worth.error instanceof Error
                      ? editorError(worth.error.message) || "Could not load new material."
                      : "Could not load new material."
                  }
                  onRetry={() => void worth.refetch()}
                  retrying={worth.isRefetching}
                />
              </div>
            ) : worth.isPending && !inbox.length ? (
              <div className="astra-pile-pad">
                <ListSkeleton rows={3} />
              </div>
            ) : inbox.length > 0 ? (
              (expandedPiles.signals ? inbox : inbox.slice(0, 5)).map((item, index) => (
                <WorthSelector
                  key={item.id}
                  item={item}
                  onOpen={() => chooseSignal(item)}
                  onDismiss={() => dismiss.mutate({ item, index })}
                />
              ))
            ) : null}
            <PileShowAll count={inbox.length} expanded={Boolean(expandedPiles.signals)} onToggle={() => togglePile("signals")} />
            {reddit.isPending ? (
              <div className="astra-pile-pad">
                <div className="reddit-progress">
                  <p className="worth-t">Reading {redditLabel}</p>
                  <p className="reddit-sub">
                    One read of up to 100 recent posts from the Arctic Shift archive, then comments
                    for up to three strongest threads. Every archive request stays 8 seconds apart.
                  </p>
                  <div className="busy-rule" aria-hidden />
                  <p className="reddit-elapsed" aria-hidden>
                    {elapsedLabel(redditElapsed)}
                  </p>
                  <p className="sr-only" role="status" aria-live="polite">
                    {redditAnnounce}
                  </p>
                </div>
              </div>
            ) : redditResult ? (
              <div className="astra-pile-pad">
                <RedditResultPanel
                  result={redditResult}
                  announce={redditAnnounce}
                  onDismiss={() => setRedditResult(null)}
                  onFileTip={(post) => fileTip.mutate(post)}
                  filingUrl={fileTip.isPending ? (fileTip.variables?.url ?? null) : null}
                />
              </div>
            ) : null}
            {deskPosts ? (
              <div className="astra-pile-pad">
                <RedditDeskPanel
                  posts={deskPosts}
                  picked={deskPicked}
                  filed={deskFiled}
                  notice={deskNotice}
                  filing={fileDeskPicks.isPending}
                  onToggle={(url) =>
                    setDeskPicked((prev) => (prev.includes(url) ? prev.filter((u) => u !== url) : [...prev, url]))
                  }
                  onFile={() => fileDeskPicks.mutate(deskPosts.filter((p) => deskPicked.includes(p.url)))}
                  onDismiss={() => {
                    setDeskPosts(null);
                    setDeskPicked([]);
                    setDeskFiled([]);
                    setDeskNotice("");
                  }}
                />
              </div>
            ) : null}
          </div>

          {waitingFiles.length || hasEverStartedFollowUp ? (
            <div className="astra-pile">
              <div className="astra-pile-h"><span>Waiting on an AI follow-up</span><span>{waitingFiles.length}</span></div>
              {waitingFiles.length ? (expandedPiles.waiting ? waitingFiles : waitingFiles.slice(0, 5)).map((row) => (
                <DeskFileCard key={row.id} row={row} selected={row.id === openId} onOpen={() => rememberOpen(row.id)} />
              )) : <p className="meta astra-pile-pad">Nothing waiting on AI.</p>}
              <PileShowAll count={waitingFiles.length} expanded={Boolean(expandedPiles.waiting)} onToggle={() => togglePile("waiting")} />
            </div>
          ) : null}

          {parked.length ? (
            <div className="astra-pile astra-pile-aside">
              <div className="astra-pile-h"><span>Set aside</span><span>{parked.length}</span></div>
              {(expandedPiles.aside ? parked : parked.slice(0, 5)).map((row) => (
                <SetAsideRow key={row.id} row={row} selected={row.id === openId} onOpen={() => rememberOpen(row.id)} />
              ))}
              <PileShowAll count={parked.length} expanded={Boolean(expandedPiles.aside)} onToggle={() => togglePile("aside")} />
            </div>
          ) : null}

          {/* The rail's foot holds the one desks-wide action: check the subreddit for signals. */}
          <div className="astra-piles-foot">
            <div className="astra-pile-acts">
              <InkButton
                tone="quiet"
                disabled={
                  busyStart ||
                  digging ||
                  reddit.isPending ||
                  paperGate.blocked ||
                  !tipSubreddit.data?.subreddit
                }
                onClick={() => reddit.mutate()}
              >
                {reddit.isPending
                  ? `Reading ${redditLabel}…`
                  : tipSubreddit.data?.subreddit
                    ? `Check ${redditLabel} for signals`
                    : "Reddit unavailable"}
              </InkButton>
            </div>
            {!tipSubreddit.isPending && !tipSubreddit.data?.subreddit ? (
              <p className="note" role={tipSubreddit.isError ? "alert" : "status"}>
                {redditSourceNote({
                  error: tipSubreddit.isError,
                  subreddit: tipSubreddit.data?.subreddit ?? null,
                  pausedSubreddit: tipSubreddit.data?.pausedSubreddit ?? null,
                })}{" "}
                <Link to="/desk/sources" className="inline-link">
                  Review Sources
                </Link>
              </p>
            ) : null}
          </div>
        </div>

        <div className="astra-col">
          {/*
            FB7, item 1. Every notice on this screen was `<p className="note">`
            with no role at all (FB0-REPORT.md Table B, Dark Desk: "no role
            anywhere") -- so the screen that answers most of this desk's presses
            answered a screen reader with silence. `alert` for a failure,
            `status` for an outcome: a polite region queues behind whatever is
            being read and a failure is the sentence that should not wait.
          */}
          {notice && openId == null && !redditResult ? (
            <p className={"note" + (noticeOk ? "" : " err")} role={noticeOk ? "status" : "alert"}>
              {notice}{undoDisposition ? <InkButton small tone="quiet" onClick={() => pullBack.mutate(undoDisposition.id)}>Undo</InkButton> : null}
            </p>
          ) : null}

          {darkDeskReadError ? (
            <section className="astra-panel" role="alert" aria-labelledby="dark-desk-read-error">
              <h2 id="dark-desk-read-error" className="astra-panel-h">Could not load Dark Desk</h2>
              <p className="astra-note">{darkDeskReadFailureReason(darkDeskReadError)}</p>
              <div className="astra-panel-acts">
                <Link to="/desk/ops" className="inline-link">Open Server health</Link>
                <InkButton tone="quiet" onClick={retryDarkDeskRead}>
                  {investigations.isRefetching || detail.isRefetching ? "Trying again…" : "Try again"}
                </InkButton>
              </div>
            </section>
          ) : loadingFile ? (
            <p className="astra-panel astra-note" role="status" aria-busy="true">Loading the file…</p>
          ) : null}

          {/* The no-files state follows the state table and hides the rail. */}
          {noFiles ? (
            <section className="astra-panel astra-empty" aria-label="No investigations">
              <h2 className="astra-panel-h">No investigations yet</h2>
              <p className="astra-note">Start a file with a question, or check a public page for signals.</p>
              <div className="astra-panel-acts">
                <button
                  type="button"
                  className="btn solid"
                  disabled={paperGate.blocked}
                  onClick={() => {
                    setStartPrefill(undefined);
                    setStartOpen(true);
                  }}
                >
                  + Start a file
                </button>
                <InkButton
                  tone="quiet"
                  disabled={reddit.isPending || !tipSubreddit.data?.subreddit}
                  onClick={() => reddit.mutate()}
                >
                  {reddit.isPending
                    ? `Reading ${redditLabel}…`
                    : tipSubreddit.data?.subreddit
                      ? `Check ${redditLabel} for signals`
                      : "Reddit unavailable"}
                </InkButton>
              </div>
            </section>
          ) : null}

          {openId != null && !noFiles && detail.data?.investigation.id === openId ? (
            <InvestigationWorkspace
              key={openId}
              openId={openId}
              onOpenFile={() => rememberOpen(openId)}
              detail={darkScreenData(detail.data ?? undefined)}
              canUndoDisposition={undoDisposition?.id === openId}
              pending={detail.isPending && !detail.data}
              digging={digRunning}
              keepDisabled={digRunning || !detail.data || detail.data.investigation.id !== openId}
              keepPendingLabel={keepControl.pendingLabel}
              stalled={stalled}
              darkJobError={
                detail.data?.darkJob?.status === "failed"
                  ? editorError(detail.data.darkJob.error ?? "") ||
                    "This round did not finish."
                  : null
              }
              /*
                The date the failed round finished. The sentence is a PAST
                run's, so the workspace draws it as "Past run, <date>: …" (rule
                25: history is labelled, not hidden). Null on a file whose
                latest job is not failed.
              */
              darkJobFinishedAt={
                detail.data?.darkJob?.status === "failed"
                  ? detail.data.darkJob.finishedAt
                  : null
              }
              phase={liveJobStage || cardPhase || liveLine}
              notice={noticeFor === openId ? notice : null}
              noticeOk={noticeOk}
              queuedLead={queued?.invId === openId ? queued.leadId : null}
              queuePending={toQueue.isPending}
              queueError={queueError?.invId === openId ? queueError.message : null}
              followPending={followLead.isPending}
              parkPending={park.isPending}
              // Unit U25, B4: the editor's way out of a running dig. Same
              // job-cancel the follow-ups use (see `cancelStoryJob`, which
              // checks newsroom ownership and not kind), so the queue and the
              // worker agree about what "stopped" means.
              //
              // Unit DD1, item 3: the state is derived from the press AND the
              // job, not from the request alone -- see `digStopControl`.
              stopControl={digStopControl({
                // The same `digRunning` the workspace is drawn with: a stalled
                // run has no worker left to read the flag, so it offers no
                // Stop button and cannot sit on "Stopping…" for ever.
                running: digRunning && currentDarkJob?.id != null,
                requested: stopRequestedFor != null && stopRequestedFor === currentDarkJob?.id,
                sending: stop.isPending,
              })}
              onStopDig={() => {
                if (currentDarkJob?.id == null) return;
                setNotice(null);
                setStopRequestedFor(currentDarkJob.id);
                stop.mutate(currentDarkJob.id);
              }}
              onKeepDigging={() => {
                setNotice(null);
                beginDigPhase();
                advance.mutate(openId);
              }}
              onUseSelectedModel={() => {
                if (currentDarkJob?.id == null) return;
                setNotice(null);
                restartedSelectedFor.current = null;
                setRestartOnSelectedAfterStopFor(currentDarkJob.id);
                setStopRequestedFor(currentDarkJob.id);
                stop.mutate(currentDarkJob.id);
              }}
              onQueue={(preview) => toQueue.mutate({ id: openId, preview })}
              onPark={() => park.mutate(openId)}
              onPullBack={() => pullBack.mutate(openId)}
              onCloseWithoutFinding={(note) => closeWithoutFinding.mutate({ id: openId, note })}
              closePending={closeWithoutFinding.isPending}
              onFollow={(seed) => followLead.mutate(seed)}
              onChallenge={() => challengeCase.mutate(openId)}
              challengePending={challengeCase.isPending}
              onWriteBrief={() => writeBrief.mutate(openId)}
              briefPending={writeBrief.isPending || briefWaiting}
              modelChoice={modelChoice}
              modelChoiceExplicit={fileModelExplicitFor.current === openId}
              onModelChoice={(choice) => {
                fileModelTouchedFor.current = openId;
                fileModelExplicitFor.current = openId;
                pickModelChoice(choice);
              }}
              modelEffort={modelEffort}
              onModelEffort={(effort) => {
                fileModelTouchedFor.current = openId;
                setModelEffort(effort);
              }}
            />
          ) : null}


        </div>
      </div>
      </div>
    </DeskShell>
  );
}

function DeskFileCard({
  row,
  selected,
  onOpen,
}: {
  row: InvestigationRow;
  selected: boolean;
  onOpen: () => void;
}) {
  const { formatListDateTime, formatShortDate } = usePaperDateFormatters();
  const records = Number(row.records ?? 0);
  const waitingCount = Number(row.still_open ?? 0);
  const recordProgress = waitingCount > 0
    ? `${records} of ${records + waitingCount} records`
    : `${records} records`;
  const waitingLine = row.waiting_follow_up
    ? `AI watching for ${row.waiting_follow_up}${row.waiting_since ? ` · since ${formatShortDate(row.waiting_since)}` : ""}`
    : row.waiting_watch
      ? `Watching ${row.waiting_watch}`
      : null;
  const stateLine = row.status === "closed"
    ? row.closed_kind === "queued"
      ? `Sent to the queue${row.close_note ? ` · ${row.close_note}` : ""}`
      : row.closed_kind === "no-finding"
        ? `Closed · no finding${row.close_note ? ` · ${row.close_note}` : ""}`
        : `Closed · ${formatListDateTime(row.updated_at)}`
    : waitingLine
      ? waitingLine
      : row.found_follow_up
        ? "Found an answer"
        : row.status === "investigating"
          ? `Reading · ${recordProgress}`
          : row.status === "open" && waitingCount > 0
            ? `Waiting on ${waitingCount} ${waitingCount === 1 ? "record" : "records"}`
            : row.status === "paused"
              ? `Stopped · ${recordProgress}`
              : `Case file ready · ${records} records`;
  return (
    <div className={"astra-file astra-pile-row" + (selected ? " on" : "")}>
      {/*
        The row is the control. The drawing's rail rows are selectors -- a bold
        title and one line of metadata -- so "Open file" / "Viewing above" is no
        longer a button: clicking anywhere on the row opens it, and
        `aria-current` says which file the pane on the right is showing.
      */}
      <button
        type="button"
        className="astra-file-open"
        onClick={onOpen}
        aria-current={selected ? "true" : undefined}
      >
        <span className="astra-file-t">{editorTitle(row.title) || `File ${row.id}`}</span>
        <span className="astra-file-m">{stateLine}</span>
      </button>
    </div>
  );
}

function PileShowAll({ count, expanded, onToggle }: { count: number; expanded: boolean; onToggle: () => void }) {
  if (count <= 5) return null;
  return (
    <button type="button" className="astra-show-all" aria-expanded={expanded} onClick={onToggle}>
      {expanded ? "Show fewer" : `Show all ${count}`}
    </button>
  );
}

function SetAsideRow({ row, selected, onOpen }: { row: InvestigationRow; selected: boolean; onOpen: () => void }) {
  const { formatShortDate } = usePaperDateFormatters();
  return (
    <button
      type="button"
      className={"astra-set-aside-row" + (selected ? " on" : "")}
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
    >
      <span className="astra-set-aside-title">{editorTitle(row.title) || `File ${row.id}`}</span>
      <span className="astra-set-aside-meta">Set aside {formatShortDate(row.updated_at)}</span>
    </button>
  );
}

/**
 * A list of scored posts with a "File as tip" action — shared between the
 * filed/above-threshold list and the near-misses list below it, so the two
 * read the same way even though only one of them cleared the civic line.
 */
function RedditTipRows({
  posts,
  onFileTip,
  filingUrl,
}: {
  posts: RedditScanResult["topScores"];
  onFileTip: (post: { url: string; title: string; excerpt: string; updated: string; author: string }) => void;
  filingUrl: string | null;
}) {
  return (
    <div className="tip-list">
      {posts.map((p) => {
        const canFile = p.state !== "filed";
        const filing = filingUrl === p.url;
        return (
          <div key={p.url} className="tip-row">
            <Score v={p.score} />
            <div>
              <a href={p.url} target="_blank" rel="noopener" className="inline-link tip-title">
                {p.title}
              </a>
              <span className="np-meta block">{p.updated ? `Posted ${p.updated.slice(0, 10)}` : "Posted date unknown"}{p.author ? ` · ${p.author}` : ""}{!p.autoFileEligible ? " · older/undated — manual file only" : ""}</span>
              <span className="np-meta block">
                {p.sourceAdapter === "arctic-shift"
                  ? "Read from the Arctic Shift archive"
                  : p.sourceAdapter === "redlib-html"
                    ? "Thread page read via Redlib"
                    : "RSS excerpt read"}
                {p.redditScore !== null && p.redditScore !== undefined ? ` · ${p.redditScore} Reddit point${p.redditScore === 1 ? "" : "s"}` : ""}
                {p.reportedCommentCount !== null && p.reportedCommentCount !== undefined ? ` · ${p.reportedCommentCount} comments reported` : ""}
                {p.coverage === "partial" ? " · some comments were unavailable" : ""}
              </span>
            </div>
            {/* UI1b-6: the label function's words are stored lower case
                ("filed", "already known", "below the line"); the chip is
                sentence case, and the words are given their capital here. */}
            <span className={"chip st-" + p.state}>{sentenceCase(redditPostStateLabel(p.state))}</span>
            {canFile ? (
              <InkButton
                tone="quiet"
                disabled={filing}
                onClick={() => onFileTip({ url: p.url, title: p.title, excerpt: p.excerpt, updated: p.updated, author: p.author })}
              >
                {filing ? "Filing…" : "File as tip"}
              </InkButton>
            ) : (
              <span />
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Result of a "Check r/longmont" read.
 *
 * Owner report 2026-09-05: the read takes ~60-70s and used to leave a single
 * easy-to-miss line as its only trace. This panel is the honest version of
 * "what actually happened" — every scored post (not only the ones filed),
 * which searches ran this time, the top 5 near-misses shown by default so the
 * owner can see what almost made it, a per-feed log, and a way to file a near
 * miss by hand.
 */
function RedditResultPanel({
  result,
  announce,
  onDismiss,
  onFileTip,
  filingUrl,
}: {
  result: RedditScanResult;
  announce: string;
  onDismiss: () => void;
  onFileTip: (post: { url: string; title: string; excerpt: string; updated: string; author: string }) => void;
  filingUrl: string | null;
}) {
  return (
    <div className="reddit-result">
      <p className="worth-t">Reddit read finished</p>
      <p className="reddit-headline">{redditResultHeadline(result)}</p>
      <p className="reddit-sub">{ARCTIC_SHIFT_ATTRIBUTION}</p>
      <p className="reddit-sub">Automatic filing uses dated posts from the past 30 days. Older or undated results remain available to file by hand.</p>
      <p className="reddit-sub">
        <strong>Full-thread reading:</strong> {editorError(result.enrichment.reason) || "Could not read the replies."}
      </p>
      {result.searched.length > 0 ? (
        <p className="reddit-searched">Read: {result.searched.join(" · ")}</p>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      {result.incomplete ? (
        <Notice kind="warn">
          {editorError(result.reason ?? "") || "The read stopped early."}
        </Notice>
      ) : null}
      {result.read > 0 && result.civic === 0 ? (
        <p className="reddit-empty">
          No posts qualified for automatic filing: a civic score of at least 6 and a date within
          the past 30 days are required. You can still file a listed post by hand.
        </p>
      ) : null}
      {result.topScores.length > 0 ? (
        <RedditTipRows posts={result.topScores} onFileTip={onFileTip} filingUrl={filingUrl} />
      ) : null}
      {result.nearMisses.length > 0 ? (
        <div className="reddit-near-misses">
          <p className="worth-t">Near misses — scored 3-5</p>
          <p className="reddit-sub">
            Not civic enough to file automatically, but close. Worth a glance before they scroll off
            the feed.
          </p>
          <RedditTipRows posts={result.nearMisses} onFileTip={onFileTip} filingUrl={filingUrl} />
        </div>
      ) : null}
      <details className="of-trail">
        <summary>
          What was read — {result.log.length} request{result.log.length === 1 ? "" : "s"}
        </summary>
        {result.log.map((entry, i) => {
          const status = redditFeedStatusLabel(entry);
          const bad = !entry.ok;
          return (
            <p key={i} className="feed-row">
              <span>{redditFeedLabel(entry.url, result.subreddit)}</span>
              <span className={bad ? "feed-bad" : undefined}>{status}</span>
              <span>
                {entry.posts} post{entry.posts === 1 ? "" : "s"}
              </span>
            </p>
          );
        })}
      </details>
      <div className="np-acts">
        <InkButton tone="quiet" onClick={onDismiss}>
          Dismiss
        </InkButton>
      </div>
    </div>
  );
}

/**
 * Posts handed over by the "Send to Desk" Chrome button.
 *
 * Same card language as the Reddit read panel above -- `reddit-result`,
 * `tip-list`, `tip-row`, the `chip` states -- because this is the same kind of
 * thing: Reddit posts the editor may want as tips. Every field the extension
 * sent is rendered as text; the title link is the only thing that is markup,
 * and its href was rebuilt from the validated permalink, so nothing from the
 * page can arrive as HTML.
 */
function RedditDeskPanel({
  posts,
  picked,
  filed,
  notice,
  filing,
  onToggle,
  onFile,
  onDismiss,
}: {
  posts: DeskPost[];
  picked: string[];
  filed: string[];
  notice: string;
  filing: boolean;
  onToggle: (url: string) => void;
  onFile: () => void;
  onDismiss: () => void;
}) {
  const open = posts.filter((p) => !filed.includes(p.url)).length;
  return (
    <div className="reddit-result">
      <p className="worth-t">Sent from Reddit</p>
      <p className="reddit-headline">
        {posts.length} post{posts.length === 1 ? "" : "s"} read from the page you had open.
      </p>
      <p className="reddit-sub">
        Tick the posts you want and file them as tips. Nothing is filed until you press the button.
      </p>
      {notice ? (
        <p className="reddit-sub" role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}
      <div className="tip-list">
        {posts.map((p) => {
          const isFiled = filed.includes(p.url);
          return (
            <div key={p.url} className="tip-row">
              <input
                type="checkbox"
                checked={isFiled || picked.includes(p.url)}
                disabled={isFiled}
                onChange={() => onToggle(p.url)}
                aria-label={`Select ${p.title}`}
              />
              <div>
                <a href={p.url} target="_blank" rel="noopener" className="inline-link tip-title">
                  {p.title}
                </a>
                <span className="np-meta block">
                  {p.time ? `Posted ${p.time.slice(0, 10)}` : "Posted date unknown"}
                  {p.author ? ` · ${p.author}` : ""}
                </span>
                {p.excerpt ? <span className="np-meta block">{excerptForEditor(p.excerpt)}</span> : null}
              </div>
              <span className={"chip " + (isFiled ? "st-filed" : "st-new")}>
                {isFiled ? "Filed" : "Ready to file"}
              </span>
              <span />
            </div>
          );
        })}
      </div>
      <div className="np-acts">
        <InkButton disabled={!picked.length || filing} onClick={onFile}>
          {filing ? "Filing…" : picked.length ? `File ${picked.length} as tip${picked.length === 1 ? "" : "s"}` : "File as tip"}
        </InkButton>
        <InkButton tone="quiet" onClick={onDismiss}>
          Dismiss
        </InkButton>
      </div>
      {open === 0 ? (
        <p className="reddit-sub">Every post in this list is on the desk.</p>
      ) : null}
    </div>
  );
}

function WorthSelector({
  item,
  onOpen,
  onDismiss,
}: {
  item: WorthSeed;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const meta = item.kind === "reddit-tip"
    ? "1 post · unverified"
    : `${item.badge || editorKindLabel(item.kind)} · unverified`.toLowerCase();
  /*
    Dismiss is a SIBLING of the open button, not a button inside it: nested
    buttons are invalid markup, and the structural split is also what keeps a
    Dismiss press from reaching `onOpen` and opening the start-a-file dialog.
    Both are real buttons, so both are keyboard reachable.
  */
  return (
    <div className="astra-file">
      <button
        type="button"
        className="astra-file-open astra-signal-open"
        onClick={onOpen}
      >
        <span className="astra-file-t">{editorTitle(item.title)}</span>
        <span className="astra-file-m">{meta}</span>
      </button>
      <div className="astra-file-acts">
        {/*
          The control the 0.8.4 notes promised. "Open the file" was only ever
          the dialog's primary button, reachable by pressing the card's body --
          a walk of Dec 5 2026 searched every button on this screen and found
          none by that name. It is an explicit button now, and it does what the
          notes say: it opens the file with this signal's own question filled
          in (`chooseSignal` prefills question and tip, never a model's words).
        */}
        <InkButton
          small
          tone="ghost"
          onClick={onOpen}
          ariaLabel={`Open the file: ${editorTitle(item.title)}`}
        >
          Open the file
        </InkButton>
        <InkButton
          small
          tone="quiet"
          onClick={onDismiss}
          ariaLabel={`Dismiss ${editorTitle(item.title)}`}
        >
          Dismiss
        </InkButton>
      </div>
    </div>
  );
}

function InvestigationWorkspace({
  openId,
  onOpenFile,
  detail,
  canUndoDisposition,
  pending,
  digging,
  keepDisabled,
  keepPendingLabel,
  stalled,
  darkJobError,
  darkJobFinishedAt,
  phase,
  notice,
  noticeOk,
  queuedLead,
  queuePending,
  queueError,
  followPending,
  parkPending,
  stopControl,
  onStopDig,
  onKeepDigging,
  onUseSelectedModel,
  onQueue,
  onCloseWithoutFinding,
  closePending,
  onPark,
  onPullBack,
  onFollow,
  onChallenge,
  challengePending,
  onWriteBrief,
  briefPending,
  modelChoice,
  modelChoiceExplicit,
  onModelChoice,
  modelEffort,
  onModelEffort,
}: {
  openId: number;
  onOpenFile: () => void;
  detail: Awaited<ReturnType<typeof getInvestigation>> | undefined;
  canUndoDisposition: boolean;
  pending: boolean;
  digging: boolean;
  keepDisabled: boolean;
  keepPendingLabel: string | null;
  stalled: boolean;
  darkJobError: string | null;
  /**
   * When the failed round finished, so the saved error can be stamped as
   * history ("Past run, Sep 2 2026: …"). Null when there is no failed job.
   */
  darkJobFinishedAt?: string | null;
  phase: string;
  notice: string | null;
  noticeOk: boolean;
  queuedLead: number | null;
  queuePending: boolean;
  queueError: string | null;
  followPending: boolean;
  parkPending: boolean;
  stopControl: { visible: boolean; label: string; disabled: boolean; line: string | null };
  onStopDig: () => void;
  onKeepDigging: () => void;
  onUseSelectedModel: () => void;
  onQueue: (preview: InvestigationQueuePacket) => void;
  onCloseWithoutFinding: (note: string) => void;
  closePending: boolean;
  onPark: () => void;
  onPullBack: () => void;
  onFollow: (seed: { paste: string; title: string }) => void;
  onChallenge: () => void;
  challengePending: boolean;
  onWriteBrief: () => void;
  briefPending: boolean;
  modelChoice: StoryModelChoice;
  modelChoiceExplicit: boolean;
  onModelChoice: (choice: StoryModelChoice) => void;
  modelEffort: ModelEffort | null;
  onModelEffort: (effort: ModelEffort | null) => void;
}) {
  const { formatListDateTime, formatListDate, formatClockTime, formatShortDate } = usePaperDateFormatters();
  const qc = useQueryClient();
  const [frN, setFrN] = useState(6);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [followUpNotice, setFollowUpNotice] = useState("");
  const [watchOpen, setWatchOpen] = useState(false);
  const [watchPageIds, setWatchPageIds] = useState<number[]>([]);
  const [watchNotice, setWatchNotice] = useState("");
  const [queuePreviewOpen, setQueuePreviewOpen] = useState(false);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeNote, setCloseNote] = useState("");
  useEffect(() => {
    setFrN(6);
  }, [openId]);
  /*
    FB7, item 2. THE JOB CARDS IN CONTEXT.

    A dig round, a brief rewrite and a PDF read are all long jobs this file
    owns, and until now none of them drew a card on the screen they run from:
    the dig showed a `Busy` line, the brief a `Busy` line, the PDF read a
    sentence and a `stage`. FB0-REPORT.md Table B called all three "LAZY BAR".

    The card for each comes from the desk's one job query -- same reader, same
    Cancel, same stall rule as every other card in the product -- and the
    `subjectId` match is what keeps it honest: a `dark` or `brief` job's
    subject is an INVESTIGATION, an `artifact-ocr` job's is an ARTIFACT, and
    drawing the newsroom's open dig on whichever file happened to be open is
    the plausible-looking wrong answer `job-progress.ts` warns about.

    Running and queued only. Done and failed are already reported in place, in
    one sentence each, right where the press was -- `darkJobError` above the
    Decide strip, the brief card's own line, and the PDF reader's two
    `role="alert"` lines. A second statement of the same failure is how a
    screen starts contradicting itself (the same rule `StoryJobProgress`
    keeps).
  */
  const jobs = useDeskJobs();
  const activityQuery = useQuery({
    queryKey: ["investigation-activity", openId],
    queryFn: () => investigationActivity({ data: openId }),
    refetchInterval: digging ? 2000 : false,
  });
  const followUpLeads = useQuery({
    queryKey: ["follow-up-story-options"],
    queryFn: () => listFollowUpStoryOptions(),
    enabled: followUpOpen,
  });
  const queuePacketQuery = useQuery({
    queryKey: ["dark-queue-packet", openId],
    queryFn: () => queuePacket({ data: openId }),
    enabled: queuePreviewOpen,
  });
  const createFileFollowUp = useMutation({
    mutationFn: (input: FollowUpDialogInput) => createAiFollowUp({
      data: {
        investigationId: openId,
        what: input.what,
        agentKind: input.agentKind,
        schedule: input.schedule,
        targets: input.targets,
        leadId: input.leadId,
        modelChoice: input.modelChoice,
        modelChoiceExplicit: input.modelChoiceExplicit,
          modelEffort: input.modelEffort,
      },
    }),
    onSuccess: (result) => {
      if (!result.ok) return;
      setFollowUpOpen(false);
      setFollowUpNotice("AI follow-up started. This file is now waiting on its next check.");
      void qc.invalidateQueries({ queryKey: ["follow-ups"] });
      void qc.invalidateQueries({ queryKey: ["investigations"] });
      void qc.invalidateQueries({ queryKey: ["investigation", openId] });
    },
  });
  const createFileWatches = useMutation({
    mutationFn: async (pages: { id: number; title: string; url: string }[]) => {
      const saved: string[] = [];
      const failed: string[] = [];
      for (const page of pages) {
        try {
          const result = await createPageWatch({ data: {
            url: page.url,
            name: page.title.slice(0, 200),
            reason: `Watch for changes relevant to: ${detail?.investigation.title ?? "this file"}`,
            investigationId: openId,
          } });
          if (!result.ok) {
            failed.push(page.title);
            continue;
          }
          if (!result.alreadyExists) await checkPageWatch({ data: result.id });
          saved.push(page.title);
        } catch {
          failed.push(page.title);
        }
      }
      return { saved, failed };
    },
    onSuccess: (result) => {
      if (result.saved.length) {
        setWatchNotice(result.failed.length
          ? `Watching ${result.saved.length} ${result.saved.length === 1 ? "page" : "pages"}; ${result.failed.length} could not be added.`
          : `Watching ${result.saved.length} ${result.saved.length === 1 ? "page" : "pages"}.`);
        void qc.invalidateQueries({ queryKey: ["page-watches"] });
        void qc.invalidateQueries({ queryKey: ["investigations"] });
        void qc.invalidateQueries({ queryKey: ["investigation", openId] });
        void qc.invalidateQueries({ queryKey: ["investigation-activity", openId] });
      }
      if (!result.failed.length) setWatchOpen(false);
    },
  });
  const fileJob = (kind: "dark" | "brief" | "artifact-ocr" | "challenge", subjectId: number | null) =>
    subjectId == null
      ? null
      : ((jobs.data ?? []).find(
          (row) =>
            row.kind === kind &&
            row.subjectId === subjectId &&
            (row.status === "queued" || row.status === "running"),
        ) ?? null);
  const darkResearchJob = (jobs.data ?? []).find((row) => row.kind === "dark" && row.subjectId === openId) ?? null;
  const digJob = darkResearchJob && (darkResearchJob.status === "queued" || darkResearchJob.status === "running") ? darkResearchJob : null;
  const failedDarkJob = darkResearchJob?.status === "failed" ? darkResearchJob : null;
  const briefJob = fileJob("brief", openId);
  const challengeJob = fileJob("challenge", openId);
  const inv = detail?.investigation;
  const detailReady = inv?.id === openId;
  const allArtifacts = detail?.artifacts ?? [];
  const artifacts = allArtifacts.filter((a) => !a.url.startsWith("editor://"));
  const watchPages = artifacts
    .filter((artifact) => /^https?:\/\//i.test(artifact.url))
    .map((artifact) => {
      const title = editorTitle(plainEditorText(artifact.title));
      return { id: artifact.id, title: title && !/^https?:\/\//i.test(title) ? title : headlineFromUrl(artifact.url), url: artifact.url };
    });
  const foundAnswer = detail?.investigationFollowUps?.find((followUp) => followUp.lastState === "found") ?? null;
  const pasteArt = allArtifacts.find((a) => a.url.startsWith("editor://"));
  // Real-vs-blocked, not raw row counts: a mostly-blocked dig must not look
  // identical to a working one (Dark Desk F6).
  const captureStats = captureBatchStats(
    artifacts.map((a) => ({
      text: a.excerpt ?? "",
      status: a.fetch_status,
      outcome: a.fetch_outcome,
      title: a.title,
      extractionMethod: a.extraction_method,
    })),
  );
  /*
    Unit DD1, item 6. The line's counts come from the whole file, and from the
    same query the rail row is counted with -- not from the sixty rows this page
    happens to have loaded. See dark-counters.ts: the rail and this line used to
    disagree by one (the editor's pasted tip) and, on a long file, by more.
  */
  const captureCounts = detail?.captureCounts ?? { captures: 0, readable: 0, unreadable: 0 };
  const readableCountBadge =
    captureCounts.captures === 0
      ? 0
      : captureCounts.readable >= captureCounts.captures
        ? captureCounts.captures
        : `${captureCounts.readable}/${captureCounts.captures}`;
  const showBlockedBanner = captureStats.total >= 3 && captureStats.blockedRatio > 0.6;
  const claims = detail?.claims ?? [];
  const hyps = detail?.hypotheses ?? [];
  const searches = detail?.searches ?? [];
  const frontier = detail?.frontier ?? [];
  const deadEnds = detail?.deadEnds ?? [];
  const anomalies = detail?.anomalies ?? [];
  const entities = detail?.entities ?? [];
  const signals = detail?.signals ?? [];
  const brief = detail?.brief ?? null;
  const sourceCaptures = detail?.sourceCaptures ?? [];
  /*
    FB7, item 5 (A2c X3). Five rounds that each recorded the same sentence left
    five `claims` rows -- `investigate.ts` inserts one per planned claim per
    round and nothing dedupes the body -- so WHAT WE KNOW printed the same line
    five times. Deduped on the way OUT (`dark-fact-lines.ts`), not at the
    insert: the rows are the file's own record of what each round found, and
    merging them on write would rewrite that record.

    `factLinesDropped` is what lets the section say how many echoes it folded,
    rather than the list quietly shrinking.
  */
  const facts = dedupeFactLines(claims.filter((c) => /FACT|OBSERVATION/i.test(c.kind)));
  const factsFolded = factLinesDropped(claims.filter((c) => /FACT|OBSERVATION/i.test(c.kind)));
  const questions = openQuestionsFrom(detail);
  // Grade each "On the record" line by whether it ties to a captured
  // source (a URL, or a claim with evidence/a version), so the list reads
  // as findings-with-strength instead of one undifferentiated pile
  // (Dark Desk F6).
  const findings: { text: string; sourceNote: string | null }[] = [
    ...signals
      .map((s) => ({
        text: plainEditorText(`${s.name}: ${s.observation}`),
        sourceNote: null,
      }))
      .filter((f) => f.text),
    ...anomalies
      .map((a) => ({
        text: plainFinding(a.summary, a.url),
        sourceNote: a.url ? organizationFromUrl(a.url) || a.url : null,
      }))
      .filter((f) => f.text),
    ...entities
      .map((e) => ({
        text: plainEditorText(`${e.name} — ${e.why}`),
        sourceNote: null,
      }))
      .filter((f) => f.text),
    ...claims
      .filter((c) => /FINDING|PATTERN/i.test(c.kind))
      .map((c) => ({
        text: plainEditorText(c.body),
        sourceNote: c.evidence ? plainEditorText(c.evidence).slice(0, 160) : null,
      }))
      .filter((f) => f.text),
  ];
  const tests = hyps.map((h) => plainEditorText(h.body)).filter(Boolean);
  // Deferred means "saved for a later run," not rejected. Keep those leads
  // visible so a frontier cap never looks like the desk threw them away.
  const next = frontier.filter((f) =>
    ["open", "investigating", "reopened", "deferred"].includes(f.status),
  );
  // The raw row list can hold the same lead under several labels; dedupe by
  // its displayed text so the pile shows what's actually left to open, not
  // duplicate rows counted as separate work (Dark Desk F6).
  const nextDeduped = (() => {
    const seen = new Set<string>();
    const out: typeof next = [];
    for (const f of next) {
      const key = humanFrontierLabel(f.label).trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
    return out;
  })();
  const leftover = nextDeduped.length;
  const totalOpen = Math.max(Number(inv?.still_open ?? 0), leftover);
  const parentTitle = detailReady ? fullFileQuestion(inv!.title, pasteArt?.excerpt ?? "") : "";
  const decide = darkDecidePanelChoice(inv?.status);

  const activityAll = darkScreenData(activityQuery.data ?? []).map((entry) => ({
    ...entry, text: darkStoredDates(entry.text, formatListDateTime, formatListDate),
  }));
  const activityRows = activityAll.slice(-5);
  const earlierActivity = activityAll.slice(0, activityAll.length - activityRows.length);

  // The saved scope is file-specific; the newsroom place supplies only its
  // human-readable jurisdiction names.
  const dialsQ = useQuery({ queryKey: ["dark-dials"], queryFn: () => getDarkDials() });
  const savedScope = (() => {
    try {
      const scope = (JSON.parse(inv?.scope_json || "{}") as { scope?: unknown }).scope;
      return ["city", "county", "region", "adjacent"].includes(String(scope))
        ? (scope as DarkScope)
        : "city";
    } catch {
      return "city";
    }
  })();
  const scopeLabel = dialsQ.data ? scopeLabelsFor(dialsQ.data.place)[savedScope] : "City scope";
  const limit = DARK_LIMITS.find((row) => row.key === inv?.limit_key) ?? DARK_LIMITS[1];
  const limitMinutes = Number(inv?.limit_minutes ?? limit.minutes);
  const limitTimeLabel = limitMinutes % 60 === 0
    ? `${limitMinutes / 60} hour${limitMinutes === 60 ? "" : "s"}`
    : `${limitMinutes} minutes`;
  const explanation = inv?.ordinary_explanation?.trim();
  const sourceByCapture = new Map(sourceCaptures.map((capture) => [capture.id, capture]));
  const normalizedSupport = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const sourcedFindings = claims
    .filter((claim) => claim.capture_event_id != null && /FINDING|PATTERN|FACT|OBSERVATION/i.test(claim.kind))
    .map((claim) => {
      const source = sourceByCapture.get(claim.capture_event_id!);
      const text = plainEditorText(claim.body);
      const normalized = normalizedSupport(text);
      const rank = (brief?.supports ?? []).findIndex((support) => {
        const supportText = normalizedSupport(support);
        return supportText && (normalized.includes(supportText) || supportText.includes(normalized));
      });
      return { text, source, confidence: Number(claim.confidence ?? 0), rank };
    })
    .filter((finding) => finding.text && finding.source && /^https?:\/\//i.test(finding.source.url))
    .sort((a, b) => (a.rank < 0 ? Number.MAX_SAFE_INTEGER : a.rank) - (b.rank < 0 ? Number.MAX_SAFE_INTEGER : b.rank) || b.confidence - a.confidence);
  const contradictions = brief?.contradictions ?? [];
  const hasChallengeMaterial = sourcedFindings.length > 0 || contradictions.length > 0 || Boolean(brief?.supports.length);
  const unanswered = questions.map((question) => plainEditorText(question)).filter(Boolean);
  const linkedFollowUps = (detail?.investigationFollowUps ?? []).filter((followUp) => ["active", "paused"].includes(followUp.status) || followUp.lastState === "found");
  const sourceLink = (captureId: number) => {
    const source = sourceByCapture.get(captureId);
    if (!source || !/^https?:\/\//i.test(source.url)) return null;
    const title = editorTitle(plainEditorText(source.title));
    const label = title && !/^https?:\/\//i.test(title) ? title : headlineFromUrl(source.url);
    return <a className="inline-link astra-citation" href={source.url} target="_blank" rel="noreferrer">{label}</a>;
  };
  const renderCompactCaseText = (value: string, key: string) => {
    const full = plainEditorText(value).replace(/\s+/g, " ").trim();
    return <p key={key} className="side-item astra-case-v">{full}</p>;
  };
  const renderCaseList = <T,>(items: T[], text: (item: T) => string, render: (item: T, key: string) => ReactNode, empty: string, key: string) => {
    if (!items.length) return <p className="side-item">{empty}</p>;
    const full = plainEditorText(text(items[0]!)).replace(/\s+/g, " ").trim();
    const preview = full.length > 64 ? full.slice(0, 64).trimEnd() + "…" : full;
    return <details className="of-trail astra-case-compact">
      <summary><span className="side-item astra-case-v">{preview}</span><span className="meta">More</span></summary>
      <div className="astra-case-list">{items.map((item, i) => render(item, key + "-" + i))}</div>
    </details>;
  };
  const renderFinding = (finding: (typeof sourcedFindings)[number], key: string) => (
    <div key={key} className="astra-case">
      {renderCompactCaseText(finding.text, `${key}-text`)}
      <span className="meta">— {sourceLink(finding.source!.id)}</span>
    </div>
  );
  const renderQuestion = (question: string, key: string) => <div key={key} className="astra-case">{renderCompactCaseText(question, `${key}-text`)}</div>;
  const renderContradiction = (pair: (typeof contradictions)[number], key: string) => (
    <div key={key} className="astra-case">
      {renderCompactCaseText(`${plainEditorText(pair.first.text)}; another record says ${plainEditorText(pair.second.text)}`, `${key}-text`)}
      <span className="meta">— {sourceLink(pair.first.captureId)}; {sourceLink(pair.second.captureId)}</span>
    </div>
  );
  const renderFollowUp = (followUp: (typeof linkedFollowUps)[number], key: string) => (
    <div key={key} className="astra-case">
      <p className="side-item astra-case-v"><span className="meta">{followUp.lastState === "found" ? "Found an answer" : followUp.status === "paused" ? "Paused" : "Watching"}</span></p>
      {renderCompactCaseText(followUp.what, `${key}-what`)}
      <Link to="/desk/follow-ups" className="inline-link">{followUp.lastState === "found" ? "Review finding" : "Open follow-up"}</Link>
    </div>
  );

  return (
    <section
      id="investigation-workspace"
      className="astra-col astra-deep-file"
      tabIndex={-1}
      aria-label="Investigation workspace"
    >
      {/*
        The question the file is: the largest voice on the screen, and
        everything below it is evidence about this one line.
      */}
      <div className="astra-file-head">
        <div>
          <p className="astra-label">The question</p>
          <h2 className="astra-question" title={parentTitle}>{parentTitle}</h2>
        </div>
        <details
          className="astra-more-file-actions of-trail"
          onKeyDown={(event) => {
            // DLG-5: Escape closes this panel and puts focus back on its summary.
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }}
        >
          <summary>More file actions</summary>
          <div className="astra-panel-acts">
            <InkButton tone="quiet" disabled={keepDisabled || parkPending || inv?.status === "closed"} pending={parkPending} pendingLabel="Setting aside…" onClick={onPark}>Set aside</InkButton>
            {decide.pullBackLabel ? <InkButton tone="quiet" disabled={keepDisabled} onClick={onPullBack}>{decide.pullBackLabel}</InkButton> : null}
            {foundAnswer ? <InkButton tone="quiet" disabled={keepDisabled || createFileFollowUp.isPending} onClick={() => { setFollowUpNotice(""); setFollowUpOpen(true); }}>Start another AI follow-up</InkButton> : null}
          </div>
        </details>
      </div>
      {explanation ? (
        <div>
          <p className="astra-label">Ordinary explanation to rule out</p>
          <p className="astra-serif">{explanation}</p>
        </div>
      ) : null}

      {digJob || failedDarkJob ? (
        <DarkResearchCard
          job={digJob ?? failedDarkJob!}
          onStop={onStopDig}
          onOpen={onOpenFile}
          stopDisabled={stopControl.disabled}
          modelChoice={modelChoice}
          modelEffort={modelEffort}
          modelChoiceExplicit={modelChoiceExplicit}
          stalled={stalled}
        />
      ) : null}

      {/* Status, in the order it matters: stopped, failed, running, then the rest. */}
      <div className="astra-notices">
        {stalled && !digJob && darkRestartNoteVisible(stalled, detail?.run?.stopReason, detail?.darkJob?.status) ? (
          <p className="note err" role="status">
            {stalledRunCopy("dark")}
          </p>
        ) : null}
        {/*
          Old error shown as current (walk note, Oct 31 2026; rule 25). This
          line draws the SAVED error of the latest dark job, which can be from a
          round that finished days ago -- the code that produced the Sep 2 2026
          "Refusing to pass 11961 characters" message was fixed that day, and
          the old sentence was still reading as a live failure. The error is
          kept (rule 25: never hide it), but stamped with the round's own date
          and the words "Past run", so it reads as history rather than as
          something that just happened.
        */}
        {darkJobError && !failedDarkJob ? (
          <p className="note err" role="alert">
            {darkJobFinishedAt
              ? `Past run, ${formatShortDate(darkJobFinishedAt)}: `
              : "Past run: "}
            {darkJobError}
          </p>
        ) : null}
        {digging && !digJob ? <Busy label={phase || "Searching records…"} /> : null}
        {/*
          Unit DD1, item 3. The acknowledgement belongs here, above the notice
          line, and NOT inside it: the notice line is suppressed while a run is
          live, and the editor presses Stop precisely while a run is live. The
          walkthrough measured 102 seconds of a desk that had accepted the stop
          and said nothing about it.
        */}
        {stopControl.line && !digJob ? (
          <p className="note" role="status">
            {stopControl.line}
          </p>
        ) : null}
        {/* The same live region as the one above the file pane -- see the note
            there. This is the copy of the notice line the editor sees while a
            file is open, which is when most of these presses happen. */}
        {notice && !digging && stopControl.line == null ? (
          <p className={"note" + (noticeOk ? "" : " err")} role={noticeOk ? "status" : "alert"}>
            {notice}{canUndoDisposition ? <InkButton small tone="quiet" onClick={onPullBack}>Undo</InkButton> : null}
          </p>
        ) : null}
        {
          /*
            Persistent, not a fleeting toast: this banner stays mounted for as
            long as the queue state it describes is true, independent of the
            transient `notice` line above (which other actions on this file
            clear). An editor who queues a lead and then keeps digging must
            still be able to answer "where did it go?" without hunting --
            especially since a queued lead can later be drafted and drop out of
            the editor's default Queue view (0.6.16).
          */
          queueError != null ? (
            <Notice kind="err">
              Could not send to the queue: {queueError}
            </Notice>
          ) : queuedLead != null ? (
            <Notice kind="ok">
              Filed to the Queue ·{" "}
              <Link
                to="/desk/story/$leadId"
                params={{ leadId: String(queuedLead) }}
                className="inline-link"
              >
                Open the lead →
              </Link>
              {canUndoDisposition ? <InkButton small tone="quiet" onClick={onPullBack}>Undo</InkButton> : null}
            </Notice>
          ) : null
        }
        {pending ? <p className="meta">Getting this ready…</p> : null}
        {inv?.status === "paused" && inv.pause_reason && !digging ? (
          <p className={"of-stop" + (editorPauseIsPageFailure(inv.pause_reason) ? " fail" : "")} role="status">
            {editorPauseReason(inv.pause_reason, captureStats) ?? "Could not finish — retry."}
            {looksLikeProviderAuthFailure(inv.pause_reason) ? <ProviderSignInButton detail={inv.pause_reason} /> : null}
          </p>
        ) : null}
        {showBlockedBanner ? (
          <p className="of-stop err" role="status">
            <b>Mostly blocked:</b> {blockedDigBannerText(captureStats)}
          </p>
        ) : null}
      </div>

      {/*
        Decide sits right under the question and its notices, ABOVE the
        file's model picker, the Scope/Depth/Limit row and the Activity / Case
        file pair. With Text: Large at 1280x900 and a production file, Decide
        started at 821px and its last buttons ended at 1053px, below the first
        screen (walk r389-1113 L1, Nov 13 2026). In the CI fixture (4-line
        question, 5-line "Mostly blocked" notice) the ~320px model picker
        alone still pushed the last button to 1130px of 1000. The picker sets
        the model for the next dig, so it follows the decision. Moving the
        boxes in the page (not only in CSS) keeps the reading and Tab order
        the same as what is drawn.
      */}
      {/* The five editor decisions stay on the file. */}
      <div className="astra-panel decide">
        <div className="astra-case-h">
          <p className="astra-label">Decide</p>
        </div>
        {digging ? <p className="astra-note" role="status">Decide when this round ends.</p> : null}
        <div className="astra-panel-acts" aria-label="File decisions">
          <div className="astra-decision-keep">
            <InkButton tone="ghost" disabled={keepDisabled || decide.keepDisabled} pending={keepPendingLabel != null} pendingLabel={keepPendingLabel ?? "Reading…"} onClick={onKeepDigging}>
              Keep investigating
            </InkButton>
            {decide.keepNote ? <p className="astra-decision-why">{decide.keepNote}</p> : null}
          </div>
          {digging && inv ? <InkButton tone="ghost" onClick={onUseSelectedModel}>Use selected model</InkButton> : null}
          <InkButton tone="solid" disabled={keepDisabled || createFileFollowUp.isPending} onClick={() => { setFollowUpNotice(""); setFollowUpOpen(true); }}>
            Start an AI follow-up
          </InkButton>
          <InkButton tone="ghost" disabled={keepDisabled} onClick={() => { setWatchNotice(""); setWatchPageIds(watchPages.map((page) => page.id)); setWatchOpen(true); }}>
            Wait and watch
          </InkButton>
          <InkButton tone="ghost" disabled={keepDisabled || queuePending} onClick={() => setQueuePreviewOpen(true)}>
            {queuePending ? "Sending…" : "Send to the queue"}
          </InkButton>
          <InkButton tone="quiet" disabled={keepDisabled || decide.closeDisabled || closePending} onClick={() => { setCloseNote(""); setCloseDialogOpen(true); }}>
            {decide.closeLabel}
          </InkButton>
        </div>
        {followUpNotice ? <p className="note" role="status">{followUpNotice}</p> : null}
        {watchNotice ? <p className="note" role="status">{watchNotice}</p> : null}
        <p className="astra-note">
          Nothing here prints. "Send to the queue" files a lead for you to review.
        </p>
      </div>

      <ModelPicker
        scope="dark"
        label="Digging model for this file"
        layout="stacked"
        value={modelChoice}
        onChange={onModelChoice}
        effort={modelEffort}
        onEffortChange={onModelEffort}
        disabled={!inv}
        compact
      />

      {/* Each boundary is the value saved on this file when it was opened. */}
      <div className="astra-bounds">
        <div className="astra-bound">
          <p className="astra-bound-k">Scope</p>
          <p className="astra-bound-v">{scopeLabel ?? "Not recorded yet"}</p>
        </div>
        <div className="astra-bound">
          <p className="astra-bound-k">Depth</p>
          <p className="astra-bound-v">{limit.label.split(",")[0]}</p>
        </div>
        <div className="astra-bound">
          <p className="astra-bound-k">Limit</p>
          <p className="astra-bound-v">{limitTimeLabel}</p>
        </div>
      </div>

      {/*
        Activity beside the Case file. The log is built from the run's own call
        record, so it is what the desk actually did and not a summary of it; it
        never prints a raw search string (the wording is the same safe wording
        the search trail uses), so the log cannot leak a query nobody meant to
        publish.
      */}
      <div className="astra-pair">
        <div>
          <div className="astra-case-h">
            <p className="astra-label">Activity</p>
          </div>
          {activityQuery.isError ? (
            <div className="astra-note" role="alert">
              <p>Could not load the activity</p>
              <InkButton tone="quiet" onClick={() => void activityQuery.refetch()}>Try again</InkButton>
            </div>
          ) : activityRows.length === 0 ? (
            <p className="astra-note">
              {activityQuery.isPending ? "Loading activity…" : "No activity recorded yet."}
            </p>
          ) : (
            activityRows.map((a) => (
              <div key={a.id} className="astra-log">
                <time className="astra-log-t" dateTime={a.occurredAt}>{formatClockTime(a.occurredAt)}</time>
                <span
                  className={
                    "astra-log-e" + (a.tone === "failure" ? " fail" : a.tone === "finding" ? " find" : "")
                  }
                >
                  {a.text}
                </span>
              </div>
            ))
          )}
          {earlierActivity.length ? (
            <details className="of-trail">
              <summary>Show earlier</summary>
              {earlierActivity.map((a) => (
                <div key={a.id} className="astra-log">
                  <time className="astra-log-t" dateTime={a.occurredAt}>{formatClockTime(a.occurredAt)}</time>
                  <span className={"astra-log-e" + (a.tone === "failure" ? " fail" : a.tone === "finding" ? " find" : "")}>{a.text}</span>
                </div>
              ))}
            </details>
          ) : null}
        </div>
        <div>
          <div className="astra-case-h">
            <p className="astra-label">Case file</p>
          </div>
          {challengeJob ? <div className="dark-job-card"><DeskJobCard job={challengeJob} /></div> : null}
          {briefJob ? <div className="dark-job-card"><DeskJobCard job={briefJob} /></div> : null}
          {brief || detail?.latestChallenge ? (
            <details className="of-trail">
              <summary>More</summary>
              {brief ? <InvestigationBriefCard brief={brief} onRefresh={onWriteBrief} refreshing={briefPending} /> : null}
              {detail?.latestChallenge ? <p className="meta">Challenged {formatListDateTime(detail.latestChallenge.createdAt)}: {plainEditorText(detail.latestChallenge.summary)}</p> : null}
            </details>
          ) : null}
          <div className="of-block">
            <p className="side-label">Findings</p>
            {renderCaseList(sourcedFindings, (finding) => finding.text, renderFinding, "No sourced findings yet.", "finding")}
          </div>
          <div className="of-block">
            <p className="side-label">Contradictions</p>
            {renderCaseList(contradictions, (pair) => `${pair.first.text}; another record says ${pair.second.text}`, renderContradiction, "No captured records disagree yet.", "contradiction")}
          </div>
          <div className="of-block">
            <p className="side-label">Unanswered</p>
            {renderCaseList(unanswered, (question) => question, renderQuestion, "No unanswered questions listed yet.", "question")}
          </div>
          <div className="of-block">
            <p className="side-label">AI follow-ups running</p>
            {renderCaseList(linkedFollowUps, (followUp) => followUp.what, renderFollowUp, "No AI follow-ups are running.", "follow-up")}
          </div>
          <div className="astra-panel-acts">
            <InkButton tone="ghost" disabled={keepDisabled || challengePending || Boolean(challengeJob) || !hasChallengeMaterial} pending={challengePending} pendingLabel="Challenging…" onClick={onChallenge}>Challenge the case</InkButton>
          </div>
        </div>
      </div>

      {followUpOpen && detailReady ? (
        <FollowUpDialog
          leads={followUpLeads.data ?? []}
          initial={{
            what: parentTitle,
            agentKind: watchPages.length ? "recheck" : "search",
            targets: watchPages.slice(0, 3).map((page) => page.url).join("\n"),
            leadId: null,
            leadHeadline: null,
            modelChoice: "auto",
          }}
          onClose={() => setFollowUpOpen(false)}
          onSubmit={(input) => createFileFollowUp.mutate(input)}
          pending={createFileFollowUp.isPending}
          error={createFileFollowUp.error instanceof Error
            ? editorError(createFileFollowUp.error.message) || "Could not start the AI follow-up."
            : createFileFollowUp.data?.ok === false
              ? editorError(createFileFollowUp.data.error ?? "") || "Could not start the AI follow-up."
              : null}
        />
      ) : null}

      <Dialog
        open={watchOpen}
        onClose={() => setWatchOpen(false)}
        title="Wait and watch"
        subtitle="Choose public pages already in this file. Their watches stay linked to the file."
        primaryLabel="Start watching"
        primaryPendingLabel="Saving watches…"
        pending={createFileWatches.isPending}
        primaryDisabled={!watchPageIds.length || createFileWatches.isPending}
        onPrimary={() => createFileWatches.mutate(watchPages.filter((page) => watchPageIds.includes(page.id)))}
        footNote="The file moves to Waiting while its pages are watched."
      >
        {watchPages.length ? (
          <div className="fu-form">
            {watchPages.map((page) => (
              <label key={page.id} className="fu-field">
                <span className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={watchPageIds.includes(page.id)}
                    onChange={(event) => setWatchPageIds((current) => event.target.checked
                      ? [...current, page.id]
                      : current.filter((id) => id !== page.id))}
                  />
                  <span><b>{page.title}</b><br /><span className="meta astra-case-v">{page.url}</span></span>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <p role="status">No captured public pages are ready to watch. Keep investigating to add pages to this file.</p>
        )}
        {createFileWatches.error instanceof Error ? <p className="fu-err" role="alert">{editorError(createFileWatches.error.message) || "Could not start watching these pages."}</p> : null}
        {createFileWatches.data?.failed.length ? <p className="fu-err" role="alert">Some pages could not be added. Retry the remaining pages or close this window.</p> : null}
      </Dialog>

      <Dialog
        open={queuePreviewOpen}
        onClose={() => setQueuePreviewOpen(false)}
        title="Send to the queue"
        subtitle="Review the AI-prepared packet before you hand this file to the reporting queue."
        primaryLabel="Send to the queue"
        primaryPendingLabel="Sending…"
        pending={queuePending}
        primaryDisabled={!queuePacketQuery.data || queuePending}
        onPrimary={() => { if (queuePacketQuery.data) { setQueuePreviewOpen(false); onQueue(queuePacketQuery.data); } }}
        footNote="Publication remains an editorial decision."
      >
        {queuePacketQuery.isPending ? <p role="status">Preparing the file packet…</p> : null}
        {queuePacketQuery.isError ? <p className="fu-err" role="alert">Could not prepare the queue packet. Close this window and try again.</p> : null}
        {queuePacketQuery.data ? <QueuePacketPreview packet={queuePacketQuery.data} /> : null}
      </Dialog>

      <Dialog
        open={closeDialogOpen}
        onClose={() => setCloseDialogOpen(false)}
        title="Close: no finding"
        subtitle="The file stays readable in Set aside. Add a reason if there is one."
        primaryLabel={closeNote.trim() ? "Close the file" : "Close, no reason"}
        primaryPendingLabel="Closing file…"
        pending={closePending}
        onPrimary={() => { onCloseWithoutFinding(closeNote.trim()); setCloseDialogOpen(false); }}
        altLabel={closeNote.trim() ? "Close, no reason" : undefined}
        altDisabled={closePending}
        onAlt={() => { onCloseWithoutFinding(""); setCloseDialogOpen(false); }}
        footNote="This records a no-finding decision and keeps the research available."
      >
        <label className="fu-field">
          <span>Reason (optional)</span>
          <textarea className="fu-input" maxLength={500} value={closeNote} onChange={(event) => setCloseNote(event.target.value)} />
        </label>
      </Dialog>

      <details className="of-trail astra-records">
        <summary>The file's records ▸</summary>
        <p className="astra-note">Run history is on the <Link to="/desk/ops" className="inline-link">Server</Link>.</p>
      <div>
        <SecHead
          title="What to read"
          count={readableCountBadge}
          sub="Click a title. The captured page opens below — that is the file."
        />
        {artifacts.length > 0 ? (
          <OpenedRecords
            artifacts={artifacts}
            modelChoice={modelChoice}
            modelEffort={modelEffort}
          />
        ) : digging ? (
          <p className="meta">Opening pages now. They land on the file as they are read…</p>
        ) : (
          <p className="meta">Nothing captured yet. Keep digging starts the first round.</p>
        )}
      </div>

      {nextDeduped.length > 0 ? (
        <div>
          <SecHead
            title="Still to pursue"
            count={nextDeduped.length}
            sub="Open and deferred trails stay visible here. Displayed duplicates are folded in."
          />
          <div className="of-frontier">
            {nextDeduped.slice(0, frN).map((f) => (
              <div key={f.id} className="fr-item">
                <p className="fr-label">{humanFrontierLabel(f.label)}</p>
                {f.status === "deferred" ? (
                  <p className="meta">Saved for a later run; this lead was not rejected.</p>
                ) : null}
                {f.offSubjectNote ? (
                  <p className="meta fr-off-subject">{f.offSubjectNote}</p>
                ) : null}
                {f.why ? <p className="fr-why">{plainEditorText(f.why)}</p> : null}
                <InkButton
                  tone="quiet"
                  disabled={keepDisabled || followPending}
                  onClick={() =>
                    onFollow({
                      paste: `Followed from the “${parentTitle}” file: ${plainEditorText(f.why) || humanFrontierLabel(f.label)}.\n\n${f.label}\n${f.why}`,
                      title: humanFrontierLabel(f.label),
                    })
                  }
                >
                  {followPending ? "Following…" : "Follow this lead"}
                </InkButton>
              </div>
            ))}
          </div>
          {nextDeduped.length > frN ? (
            <InkButton tone="quiet" onClick={() => setFrN((n) => n + 10)}>
              Next 10 — {nextDeduped.length - frN} more
            </InkButton>
          ) : null}
          {totalOpen > nextDeduped.length ? (
            <p className="meta">
              This view shows a limited, deduplicated subset of {totalOpen} open follow-up
              entries. Keep digging works from the full list.
            </p>
          ) : null}
        </div>
      ) : null}

      {signals.length > 0 ? (
        <div>
          <SecHead
            title="Signals"
            count={signals.length}
            sub="Stage one asks the question. Stage two runs the adversarial searches and answers the four gates. Completing all four records protocol completion; the editor still verifies the underlying facts."
          />
          {signals.map((s) => (
            <div key={s.id} className="side-item sig-card">
              <p>
                <b>{s.name}</b> <span className="chip">{s.stageChip}</span>
              </p>
              <p className="meta">{s.stageSentence}</p>
              {s.newsworthiness ? <p className="meta">{s.newsworthiness}</p> : null}
              {s.adversarial.length > 0 ? (
                <details className="of-trail">
                  <summary>
                    Searches this round — {s.adversarial.length} run against this signal
                  </summary>
                  {s.adversarial.map((a, i) => (
                    <SearchTrailEntry key={i} record={a} />
                  ))}
                </details>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div>
        <details className="of-trail">
          <summary>Searches this round — {searches.length}</summary>
          {searches.length ? (
        searches.map((s, i) => (
          <SearchTrailEntry
            key={`${s.hop}-${i}`}
            record={{ ...s, query: plainEditorText(s.query).replace(/https?:\/\/[^\s<>"']+/gi, (url) => headlineFromUrl(url)) }}
          />
        ))
          ) : (
            <p className="side-item">No searches logged yet.</p>
          )}
        </details>
      {deadEnds.length > 0 ? (
        <details className="of-trail">
          <summary>Dead ends — {deadEnds.length}</summary>
            {deadEnds.map((d, i) => (
              <p key={i} className="side-item">
                <b>{d.hypothesis}</b> — {plainEditorText(d.dismissed_because)}
              </p>
          ))}
        </details>
      ) : null}
      {tests.length > 0 ? (
        <details className="of-trail">
          <summary>Questions the AI tested — {tests.length}</summary>
          {tests.map((question, i) => <p key={i} className="side-item">{question}</p>)}
        </details>
      ) : null}
      {findings.length > 0 ? (
        <details className="of-trail">
          <summary>Other research notes — {findings.length}</summary>
          {findings.map((finding, i) => (
            <p key={i} className="side-item">{finding.text}{finding.sourceNote ? <span className="meta"> — {finding.sourceNote}</span> : <span className="meta evidence-weak"> — pattern-level, not tied to one source</span>}</p>
          ))}
        </details>
      ) : null}
      </div>
      {facts.length > 0 ? (
        <div className="of-block">
          <p className="side-label">What we know</p>
          <SectionTldr text={brief?.sections?.known ?? ""} />
          {facts.map((claim, i) => (
            <p key={i} className="side-item">{plainEditorText(claim.body)}{claim.evidence ? <span className="meta"> — {plainEditorText(claim.evidence).slice(0, 160)}</span> : null}</p>
          ))}
          {factsFolded > 0 ? <p className="meta">{factsFolded} repeated records folded into the lines above.</p> : null}
        </div>
      ) : null}
      </details>
    </section>
  );
}

/**
 * Only worth a line when the capture went through OCR (read, or still
 * blocked on it) -- an ordinary html/unpdf/primegov capture's method is not
 * something an editor needs to see on every row.
 */
function ocrStatusLine(method: string | null | undefined): string | null {
  const refusal = captureRefusalLabel(method);
  if (refusal) return refusal;
  const raw = (method ?? "").trim();
  if (!/^(?:ocr(?:-pages(?:-partial)?)?|needs-ocr):/.test(raw)) return null;
  return describeExtractionMethod(raw);
}

function DarkResearchCard({
  job,
  onStop,
  onOpen,
  stopDisabled,
  modelChoice,
  modelEffort,
  modelChoiceExplicit,
  stalled,
}: {
  job: JobProgressView;
  onStop: () => void;
  onOpen: () => void;
  stopDisabled: boolean;
  modelChoice: StoryModelChoice;
  modelEffort: ModelEffort | null;
  modelChoiceExplicit: boolean;
  stalled: boolean;
}) {
  const qc = useQueryClient();
  const [retryNote, setRetryNote] = useState("");
  const [retryAfterStop, setRetryAfterStop] = useState<{ modelChoice: StoryModelChoice | null } | null>(null);
  const retryPreview = useQuery({
    queryKey: ["retry-next-model", "dark", job.id],
    queryFn: () => previewNextDarkRoundModel({ data: { jobId: job.id } }),
    enabled: job.status === "failed" || (job.status === "running" && stalled),
    staleTime: 30_000,
    retry: false,
  });
  const retry = useMutation({
    mutationFn: (request: { nextModel: boolean; modelChoice?: StoryModelChoice; modelEffort?: ModelEffort | null }) => retryDarkRound({
      data: {
        jobId: job.id,
        nextModel: request.nextModel,
        modelChoice: request.modelChoice ?? modelChoice,
        modelEffort: request.modelEffort === undefined ? modelEffort : request.modelEffort,
        modelChoiceExplicit,
      },
    }),
    onSuccess: (result) => {
      if (!result.ok) {
        setRetryNote(editorError(result.error ?? "") || "Could not retry this round.");
        return;
      }
      setRetryNote(`Retry queued on ${result.model}.`);
      invalidateDeskJobs(qc);
      void qc.invalidateQueries({ queryKey: ["investigation", job.subjectId] });
      void qc.invalidateQueries({ queryKey: ["investigations"] });
    },
    onError: (error) => setRetryNote(editorError(error instanceof Error ? error.message : "") || "Could not retry this round."),
  });
  const retryRound = retry.mutate;
  useEffect(() => {
    if (!retryAfterStop || job.status !== "failed") return;
    const request = retryAfterStop;
    setRetryAfterStop(null);
    retryRound(request.modelChoice
      ? { nextModel: false, modelChoice: request.modelChoice, modelEffort: null }
      : { nextModel: true });
  }, [retryAfterStop, job.status, job.id, retryRound]);
  const displayJob: JobProgressView = {
    ...job,
    stages: ["Question", "Gather", "Case file", "Challenge"],
    stageIndex: job.status === "queued" ? 0 : Math.min(3, Math.max(1, (job.stageIndex ?? 0) + 1)),
    step: darkJobStepLine(job.step),
    /* FC26: keep the job view's own done line when the round could not finish. */
    doneText: job.doneText.startsWith("Could not finish") ? job.doneText : "Case file ready for your decision",
    openLabel: "Open file",
    error: job.status === "failed"
      ? /cancel(?:led|ed)? by the editor/i.test(job.error ?? "")
        ? "Stopped at the editor's request. What was found remains saved."
        : editorError(job.error ?? "") || "Could not finish — retry."
      : job.error,
    cancelRequested: job.cancelRequested || stopDisabled,
    canRetry: false,
  };
  const retryOnNextModel = () => {
    if (stopDisabled || retryAfterStop) return;
    setRetryAfterStop({ modelChoice: retryPreview.data?.modelChoice ?? null });
    setRetryNote("Stopping this run before retrying on another model.");
    onStop();
  };
  const retryNextLabel = retryPreview.data?.label
    ? `Retry on next model (${retryPreview.data.label})`
    : "Retry on next model";
  return (
    <div>
      <JobCard
        job={displayJob}
        cancelLabel="Stop"
        onCancel={onStop}
        onOpen={onOpen}
        onRetryNext={job.status === "running" ? retryOnNextModel : undefined}
        nextModelLabel={retryPreview.data?.label}
      />
      {job.status === "failed" ? (
        <div className="astra-panel-acts">
          <InkButton pending={retry.isPending} pendingLabel="Retrying…" onClick={() => retry.mutate({ nextModel: false })}>Retry</InkButton>
          <InkButton
            tone="quiet"
            pending={retry.isPending}
            pendingLabel="Retrying…"
            onClick={() => retryPreview.data
              ? retry.mutate({ nextModel: false, modelChoice: retryPreview.data.modelChoice, modelEffort: null })
              : retry.mutate({ nextModel: true })}
          >
            {retryNextLabel}
          </InkButton>
        </div>
      ) : null}
      {retryNote ? <p className="meta" role="status">{retryNote}</p> : null}
    </div>
  );
}

function QueuePacketPreview({ packet }: { packet: InvestigationQueuePacket }) {
  const safeSource = (url: string | null) => /^https?:\/\//i.test(url ?? "")
    ? <a className="inline-link" href={url!} target="_blank" rel="noreferrer">{organizationFromUrl(url!) || "Source record"}</a>
    : <span className="meta">Source record</span>;
  return (
    <div className="fu-form">
      <section>
        <p className="side-label">Suggested headline</p>
        <p>{plainEditorText(packet.suggestedHeadline)}</p>
      </section>
      <section>
        <p className="side-label">Evidence</p>
        {packet.evidence.length ? packet.evidence.map((item, index) => (
          <p key={`evidence-${index}`} className="side-item">{plainEditorText(item.text)} — {safeSource(item.source)}</p>
        )) : <p className="meta">No sourced evidence is attached yet.</p>}
      </section>
      <section>
        <p className="side-label">Uncertainties</p>
        {packet.uncertainties.length ? packet.uncertainties.map((item, index) => <p key={`uncertainty-${index}`} className="side-item">{plainEditorText(item)}</p>) : <p className="meta">None listed.</p>}
      </section>
      <section>
        <p className="side-label">Contradictions</p>
        {packet.contradictions.length ? packet.contradictions.map((item, index) => (
          <p key={`contradiction-${index}`} className="side-item">
            {plainEditorText(item.first.text)}; another record says {plainEditorText(item.second.text)}
          </p>
        )) : <p className="meta">No captured records disagree yet.</p>}
      </section>
      <section>
        <p className="side-label">What would kill the story</p>
        {packet.whatWouldDisproveIt.length ? packet.whatWouldDisproveIt.map((item, index) => <p key={`disprove-${index}`} className="side-item">{plainEditorText(item)}</p>) : <p className="meta">No disconfirming fact is listed yet.</p>}
      </section>
    </div>
  );
}

function isPdfCapture(record: {
  url: string;
  retained_pdf?: boolean;
  extraction_method?: string | null;
}): boolean {
  return Boolean(record.retained_pdf) || recordKindFromUrl(record.url) === "PDF" ||
    /^(?:unpdf|tj-regex|ocr(?:-pages(?:-partial)?)?:|needs-ocr:)/.test(record.extraction_method ?? "");
}

function OpenedRecords({
  artifacts,
  modelChoice,
  modelEffort,
}: {
  artifacts: {
    id: number;
    url: string;
    title: string;
    classification: string;
    fetch_status: number | null;
    fetch_outcome: string | null;
    version_id: number | null;
    created_at: string;
    excerpt?: string;
    extraction_method?: string | null;
    retained_pdf?: boolean;
  }[];
  modelChoice: StoryModelChoice;
  modelEffort: ModelEffort | null;
}) {
  const qc = useQueryClient();
  const { formatShortDate } = usePaperDateFormatters();
  const ordered = artifacts.slice().reverse();
  function previewOf(a: (typeof ordered)[number]) {
    return readableCapture({
      text: a.excerpt ?? "",
      status: a.fetch_status,
      outcome: a.fetch_outcome,
      title: a.title,
      extractionMethod: a.extraction_method,
    });
  }
  function firstReadableId(list: typeof ordered) {
    return list.find((a) => previewOf(a).kind === "ok")?.id ?? list[0]?.id ?? null;
  }
  const [openId, setOpenId] = useState<number | null>(() => firstReadableId(ordered));
  const idKey = ordered.map((a) => a.id).join(",");
  useEffect(() => {
    const list = ordered;
    if (openId != null && list.some((a) => a.id === openId)) return;
    setOpenId(firstReadableId(list));
    // ordered is derived from artifacts; idKey is the stable fingerprint
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idKey, openId]);

  const selected = ordered.find((a) => a.id === openId) ?? ordered[0];
  const idx = selected ? ordered.findIndex((a) => a.id === selected.id) : -1;
  /*
    The reader has its own picker, but its default is the open file's picker.
    Until the editor touches the reader, follow that file choice and effort as
    the file screen hydrates. A text-only file model is named in the fallback
    warning, while the picker and job receipt show Automatic, which is the
    model path that actually runs.
  */
  const [readerPick, setReaderPick] = useState<{
    choice: StoryModelChoice;
    effort: ModelEffort | null;
  }>(() => ({ choice: modelChoice, effort: modelEffort }));
  const readerTouchedFor = useRef<number | null>(null);
  useEffect(() => {
    if (readerTouchedFor.current === selected?.id) return;
    setReaderPick({ choice: modelChoice, effort: modelEffort });
  }, [selected?.id, modelChoice, modelEffort]);
  const readerModel = ocrReaderModelChoice(readerPick.choice);
  const ocrModelChoice = readerModel.choice;
  const ocrModelEffort = readerModel.choice === readerPick.choice
    ? readerPick.effort
    : defaultModelEffort(readerModel.choice);
  /*
    FB7, item 2. The retained-PDF read's own card, for THIS capture.

    An `artifact-ocr` job's subject is the ARTIFACT, not the file, so this is
    matched on the record the editor is looking at rather than on the open
    investigation. Table B called these two presses "LAZY BAR -- 1.5s poll,
    `stage` text only, no cancel, despite `dark.ts:2660` honouring it": the
    worker honours a cancel the screen never offered. The card offers it.
  */
  const jobs = useDeskJobs();
  const ocrJob =
    selected == null
      ? null
      : ((jobs.data ?? []).find(
          (row) =>
            row.kind === "artifact-ocr" &&
            row.subjectId === selected.id &&
            (row.status === "queued" || row.status === "running"),
        ) ?? null);
  const body = useQuery({
    queryKey: ["artifact", selected?.id ?? 0],
    queryFn: () => getArtifact({ data: { id: selected!.id } }),
    enabled: selected != null,
  });
  const [pageStart, setPageStart] = useState("1");
  const [pageEnd, setPageEnd] = useState("1");
  useEffect(() => {
    setPageStart("1");
    setPageEnd("1");
  }, [selected?.id]);
  const pageRead = useQuery({
    queryKey: ["artifact-ocr-job", selected?.id ?? 0],
    queryFn: () => getArtifactOcrJob({ data: selected!.id }),
    enabled: selected != null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "queued" || status === "running" ? 1500 : false;
    },
  });
  const requestPageRead = useMutation({
    mutationFn: async (mode: "range" | "complete") => {
      const queued = await queueArtifactOcr({
        data: {
          artifactId: selected!.id,
          start: Number(pageStart),
          end: Number(pageEnd),
          modelChoice,
          modelEffort,
          mode,
        },
      });
      if (!queued.ok) throw new Error(queued.error);
      return queued;
    },
    onSuccess: () => void pageRead.refetch(),
  });
  useEffect(() => {
    if (pageRead.data?.status !== "completed") return;
    void qc.invalidateQueries({ queryKey: ["artifact", selected?.id ?? 0] });
    void qc.invalidateQueries({ queryKey: ["investigation"] });
  }, [pageRead.data?.status, qc, selected?.id]);

  if (!ordered.length) return null;

  function go(delta: number) {
    const next = idx + delta;
    if (next < 0 || next >= ordered.length) return;
    setOpenId(ordered[next]!.id);
  }

  const cap = selected
    ? readableCapture({
        text: body.data?.full_text ?? selected.excerpt ?? "",
        status: body.data?.fetch_status ?? selected.fetch_status,
        outcome: body.data?.fetch_outcome ?? selected.fetch_outcome,
        title: selected.title,
        extractionMethod: selected.extraction_method,
      })
    : null;
  const title = selected
    ? cap?.kind === "blocked"
      ? (captureRefusalLabel(selected.extraction_method) ??
        (selected.fetch_status === 429
          ? "Too many requests — not the article"
          : "Capture failed — not the article"))
      : selected.title && !/^https?:/i.test(selected.title)
        ? selected.title
        : headlineFromUrl(selected.url) || selected.title || selected.url
    : "";
  const kind = selected ? recordKindFromUrl(selected.url) : "";
  const org = selected ? organizationFromUrl(selected.url) : "";

  return (
    <div className="reader">
      <div className="reader-index" role="group" aria-label="Saved records">
        {ordered.map((a, i) => {
          const preview = previewOf(a);
          const rowTitle =
            preview.kind === "blocked"
              ? (captureRefusalLabel(a.extraction_method) ??
                (a.fetch_status === 429
                  ? "Too many requests — not the article"
                  : `Capture failed${a.fetch_status ? ` (${a.fetch_status})` : ""} — not the article`))
              : a.title && !/^https?:/i.test(a.title)
                ? a.title
                : headlineFromUrl(a.url) || a.title || a.url;
          const rowOrg = organizationFromUrl(a.url);
          return (
            <button
              key={a.id}
              type="button"
              className={
                "reader-row" +
                (a.id === selected?.id ? " on" : "") +
                (preview.kind === "blocked" ? " blocked" : "")
              }
              aria-current={a.id === selected?.id ? "true" : undefined}
              onClick={() => setOpenId(a.id)}
            >
              <span className="read-kind">
                {i + 1} · {preview.kind === "blocked" ? "Blocked" : recordKindFromUrl(a.url)}
                {rowOrg ? ` · ${rowOrg}` : ""}
              </span>
              <span className="read-title">{rowTitle || "Captured page"}</span>
              {ocrStatusLine(a.extraction_method) ? (
                <span className="np-meta">{ocrStatusLine(a.extraction_method)}</span>
              ) : preview.kind === "ok" && preview.body && isPdfCapture(a) ? (
                <span className="np-meta">PDF — select to read</span>
              ) : preview.kind === "ok" && preview.body ? (
                <span className="np-meta">{excerptForEditor(preview.body, 140)}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {selected ? (
        <article className="reader-doc">
          <p className="read-kind">
            Reading {idx + 1} of {ordered.length} · {cap?.kind === "blocked" ? "Blocked" : kind}
            {org ? ` · ${org}` : ""}
            {selected.created_at ? ` · captured ${formatShortDate(selected.created_at)}` : ""}
          </p>
          <h3 className="read-doc-title">{title || "Captured page"}</h3>
          <p className="read-acts">
            {selected.url.startsWith("http") ? (
              <a href={selected.url} className="inline-link" target="_blank" rel="noreferrer">
                Open original
              </a>
            ) : null}
            <button
              type="button"
              className="inline-link"
              disabled={idx <= 0}
              onClick={() => go(-1)}
            >
              Previous
            </button>
            <button
              type="button"
              className="inline-link"
              disabled={idx >= ordered.length - 1}
              onClick={() => go(1)}
            >
              Next
            </button>
          </p>
          {body.data?.retained_pdf ? <>
          <ModelPicker
            scope="ocr"
            label="PDF reader model"
            layout="stacked"
            value={ocrModelChoice}
            onChange={(choice) => {
              readerTouchedFor.current = selected.id;
              setReaderPick({ choice, effort: defaultModelEffort(choice) });
            }}
            effort={ocrModelEffort}
            onEffortChange={(effort) => {
              readerTouchedFor.current = selected.id;
              setReaderPick((current) => ({ ...current, effort }));
            }}
            showSelectedValue
          />
          {readerModel.note ? <p className="note" role="status">{readerModel.note}</p> : null}
          <form
            className="read-acts"
            onSubmit={(event) => {
              event.preventDefault();
              requestPageRead.mutate("range");
            }}
          >
            <label>
              Read PDF pages
              <input
                type="number"
                min="1"
                value={pageStart}
                onChange={(event) => setPageStart(event.target.value)}
                disabled={requestPageRead.isPending || pageRead.data?.status === "queued" || pageRead.data?.status === "running"}
              />
            </label>
            <span>through</span>
            <label>
              <span className="sr-only">Last PDF page</span>
              <input
                type="number"
                min="1"
                value={pageEnd}
                onChange={(event) => setPageEnd(event.target.value)}
                disabled={requestPageRead.isPending || pageRead.data?.status === "queued" || pageRead.data?.status === "running"}
              />
            </label>
            <button type="submit" className="inline-link" disabled={requestPageRead.isPending || pageRead.data?.status === "queued" || pageRead.data?.status === "running"}>
              {pageRead.data?.status === "queued" || pageRead.data?.status === "running" ? "Reading retained PDF…" : "Read selected pages"}
            </button>
            <button
              type="button"
              className="inline-link"
              disabled={requestPageRead.isPending || pageRead.data?.status === "queued" || pageRead.data?.status === "running"}
              onClick={() => requestPageRead.mutate("complete")}
            >
              Read entire PDF
            </button>
            <span className="np-meta">Uses {modelChoiceLabel(ocrModelChoice, "ocr")} · the entire packet is saved in batches of up to 12 pages · original retained PDF only</span>
          </form>
          </> : null}
          {ocrJob ? (
            <div className="dark-job-card">
              <DeskJobCard job={ocrJob} />
            </div>
          ) : null}
          {/* FB7, item 1: the PDF reader's two failures, announced. `Read
              selected pages`/`Read entire PDF` are the two presses on this
              screen that spend the most, and both of their error sentences
              were drawn without a role -- silent to a screen reader. */}
          {requestPageRead.error ? (
            <p className="note err" role="alert">
              {editorError(requestPageRead.error.message) || "Could not read these pages."}
            </p>
          ) : null}
          {pageRead.data?.error ? (
            <p className="note err" role="alert">
              {editorError(pageRead.data.error) || "Could not read these pages."}
            </p>
          ) : null}
          {pageRead.data?.stage && (pageRead.data.status === "queued" || pageRead.data.status === "running") ? (
            <p className="meta">{pageRead.data.stage}</p>
          ) : null}
          {(() => {
            const result = pageRead.data?.result as
              | { mode?: "range" | "complete"; start?: number; end?: number; provider?: string; reason?: string | null; pages?: { page: number; text: string }[]; pagesRead?: number; pagesTotal?: number; batchesCompleted?: number; batchesTotal?: number; unreadPages?: number[]; modelCalls?: number; budgetPaused?: boolean }
              | undefined;
            if (!result?.pages?.length && !result?.reason && result?.pagesTotal == null) return null;
            return (
              <section className="read-full">
                <p className="meta">
                  {result.mode === "complete"
                    ? `Entire PDF · ${result.pagesRead ?? 0} of ${result.pagesTotal ?? "?"} pages saved${result.batchesTotal ? ` · batch ${result.batchesCompleted ?? 0} of ${result.batchesTotal}` : ""}`
                    : `Requested PDF pages ${result.start}-${result.end}`}
                  {` · ${result.provider ?? modelChoiceLabel(modelChoice)}`}
                </p>
                {result.pages?.map((page) => <p key={page.page}><strong>Page {page.page}</strong> saved to the captured reader above.</p>)}
                {result.reason ? <p className="meta">{editorError(result.reason) || "The page read stopped early."}</p> : null}
                {result.unreadPages?.length ? <p className="note err">Still unread: {result.unreadPages.slice(0, 16).join(", ")}{result.unreadPages.length > 16 ? `, and ${result.unreadPages.length - 16} more` : ""}. Run Read entire PDF again to retry only these pages.</p> : null}
              </section>
            );
          })()}
          {selected.url.startsWith("http") ? <p className="read-url">{darkScreenText(selected.url)}</p> : null}
          {ocrStatusLine(selected.extraction_method) ? (
            <p className="meta">{ocrStatusLine(selected.extraction_method)}</p>
          ) : null}
          {body.isPending && !body.data ? (
            <p className="meta">Opening the captured copy…</p>
          ) : body.isError && isPdfCapture({
            url: selected.url,
            retained_pdf: body.data?.retained_pdf ?? selected.retained_pdf,
            extraction_method: selected.extraction_method,
          }) ? (
            <ReadMoreText
              key={selected.id}
              text=""
              totalCharacters={0}
              readError={body.error}
              onReadRest={async () => ""}
            />
          ) : cap?.kind === "blocked" ? (
            <p className="note err">{cap.note}</p>
          ) : cap?.kind === "empty" ? (
            <p className="read-ex">
              {selected.extraction_method?.startsWith("needs-ocr") && body.data?.retained_pdf
                ? "This PDF needs OCR. Choose a model above, then read selected pages or the entire PDF."
                : cap.note}
            </p>
          ) : cap?.body && isPdfCapture({
            url: selected.url,
            retained_pdf: body.data?.retained_pdf ?? selected.retained_pdf,
            extraction_method: selected.extraction_method,
          }) ? (
            <ReadMoreText
              key={selected.id}
              text={darkScreenText(body.data?.full_text ?? cap.body)}
              totalCharacters={body.data?.total_characters ?? Array.from(cap.body).length}
              onReadRest={async (offset) => {
                const next = await getArtifact({ data: { id: selected.id, offset } });
                if (!next) throw new Error("No saved document was returned");
                return darkScreenText(next.full_text);
              }}
            />
          ) : cap?.body ? (
            <div className="read-full">{darkScreenText(cap.body)}</div>
          ) : (
            <p className="read-ex">
              Opened, but no readable text was extracted. Use Open original to read the live page.
            </p>
          )}
        </article>
      ) : null}
    </div>
  );
}

function openQuestionsFrom(
  detail: Awaited<ReturnType<typeof getInvestigation>> | undefined,
): string[] {
  if (!detail) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const t = raw.trim();
    if (t.length < 8) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  for (const c of detail.claims) {
    if (/QUESTION|UNKNOWN|GAP/i.test(c.kind)) push(c.body);
  }
  for (const s of detail.searches) {
    try {
      const g = JSON.parse(s.generated_json || "{}") as { questions?: unknown };
      if (Array.isArray(g.questions)) for (const q of g.questions) push(String(q));
    } catch {
      /* ignore */
    }
  }
  return out.slice(0, 16);
}
