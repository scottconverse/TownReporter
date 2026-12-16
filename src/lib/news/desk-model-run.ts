/**
 * The Draft half of the one-shot Automatic failover (see
 * `automatic-failover.ts` and `runScanChatWithFailover` in
 * `scan-model-run.ts`, the same pattern for Scan). Pulled out of
 * `performDraftWork`/`desk.ts` into its own relative-imports-only module for
 * the same reason `scan-model-run.ts` was split out: `desk.ts` imports
 * `@/lib/db`, which only resolves under the Vite alias config and cannot be
 * loaded by a plain `node --test` process, so `failOverAndRetry` -- the
 * exact function the 2026-09-02 production incidents hit -- had no
 * regression test, old or new (audit-lite 0.6.7 FINDING-001). Everything
 * this file imports at runtime is a relative, alias-free module already
 * proven safe under `node --test` by `scan-model-run.ts` and its tests.
 */
import type { reportAndDraft } from "./report.ts";
import type { probeProvider } from "./ai.ts";
import type { DeskJob, setJobModelChoice, setJobModelRuntime, setJobStage, setJobFailoverNote } from "./jobs.ts";
import { modelChoiceLabel } from "./model-choice.ts";
import {
  planAutomaticFailover,
  automaticFailoverReason,
  looksLikeProviderQuota,
  looksLikeContentRefusal,
  failoverReasonPhrase,
  failoverNoteSentence,
} from "./automatic-failover.ts";
import { modelEffort as validatedModelEffort } from "./provider-registry.ts";

export type ReportedDraftResult = Awaited<ReturnType<typeof reportAndDraft>>;
export type DraftInput = Omit<Parameters<typeof reportAndDraft>[0], "modelChoice">;

/** Retry one already-built model call on a technical failure. Callers keep
 * every completed research/checkpoint outside this helper and pass the exact
 * same call payload to `run`, so fallback cannot repeat earlier work. */
export async function runPinnedCallWithFailover<
  TSnapshot extends { modelChoice: string; modelLabel?: string },
  TResult extends { ok: boolean; error?: string },
>(opts: {
  snapshot: TSnapshot;
  source: "editor" | "auto" | "scheduled";
  run: (snapshot: TSnapshot) => Promise<TResult>;
  probe: typeof probeProvider;
  ladder?: readonly string[];
  /** Draft writing keeps trying ready rungs until one produces a readable draft. */
  exhaustLadder?: boolean;
  /** Rungs that already failed in this draft run. A draft passes the same set
   * to every chat call, so a retry cannot walk the ladder again (decision 3). */
  tried?: Set<string>;
  /** True once the draft run has no time for another real call (decision 2). */
  outOfTime?: () => boolean;
  resolve: (choice: Exclude<ReturnType<typeof import("./model-choice.ts").storyModelChoice>, "auto">) => Promise<TSnapshot>;
  onSwitch: (input: {
    previousLabel: string;
    nextLabel: string;
    nextChoice: string;
    reason: import("./automatic-failover.ts").AutomaticFailoverReason;
    error: string;
  }) => Promise<void>;
}): Promise<{ result: TResult; snapshot: TSnapshot }> {
  let snapshot = opts.snapshot;
  let partialText: string | undefined;
  const visited = opts.tried ?? new Set<string>();
  let trail = "";
  let cutOffSeen = false;
  let attempts = 0;
  for (;;) {
    if (visited.has(snapshot.modelChoice)) {
      return { result: { ok: false, error: "Every model in the ladder already failed on this draft; nothing was saved." } as TResult,
        snapshot };
    }
    attempts += 1;
    const attempt = await opts.run(snapshot);
    const result = attempt as TResult & { partialText?: string };
    partialText = result.partialText ?? partialText;
    if (result.ok || !result.error) return { result, snapshot };
    visited.add(snapshot.modelChoice);
    cutOffSeen ||= /reply was cut off/i.test(result.error);
    // Ordinary non-writing calls retain one hop; writers exhaust ready rungs.
    if (attempts > 1 && !cutOffSeen && !opts.exhaustLadder) {
      const error = opts.snapshot.modelChoice.startsWith("custom:")
        ? `${trail} -> ${modelChoiceLabel(snapshot.modelChoice)}: ${result.error}` : result.error;
      return {result: {...result,error},snapshot};
    }
    const plan = await planAutomaticFailover({source: opts.source, current: snapshot.modelChoice,
      error: result.error, probe: opts.probe, ladder: opts.ladder});
    if (!plan || plan.next === "auto" || visited.has(plan.next) || opts.outOfTime?.()) {
      const terminalError = snapshot.modelChoice.startsWith("custom:")
        ? `${result.error} ${looksLikeContentRefusal(result.error) ? "The desk stopped this request without switching models" : "The desk found no ready fallback"}; no draft was created.`
        : result.error;
      return { result: { ...result, ...(partialText ? { partialText } : {}),
        error: trail ? `${trail} -> ${terminalError}` : terminalError }, snapshot };
    }
    // An editor's "Local model" pick stops at the operator's backup.
    if (opts.source === "editor" && opts.snapshot.modelChoice === "local-model" && snapshot.modelChoice === "qwen-local") {
      return { result: { ...result, error: trail ? `${trail} -> ${result.error}` : result.error }, snapshot };
    }
    const next = await opts.resolve(plan.next);
    const previousLabel = snapshot.modelLabel ?? modelChoiceLabel(snapshot.modelChoice);
    const error = result.error === "reply was cut off" ? `${previousLabel}: reply was cut off` : result.error;
    await opts.onSwitch({previousLabel, nextLabel: plan.label, nextChoice: plan.next, reason: plan.reason, error});
    trail = trail ? `${trail} -> ${error}` : error;
    snapshot = next;
  }
}

/** The shortest real call a model gets. A limit below this is never sent. */
export const MIN_RUNG_MS = 6_000;

/** The message a draft shows when the run's time is gone before a model wrote (decision 2). */
export const NO_MODEL_IN_TIME = "No model finished in time; nothing was saved.";

/** A rung's own limit, capped by what the whole draft run has left. Never the
 * leftover of an earlier model: below `MIN_RUNG_MS` the call is refused. */
export function rungTimeoutMs(input: { requestedMs: number; deadlineAt: number; now: number }):
  { timeoutMs: number } | { refused: true } {
  const timeoutMs = Math.min(input.requestedMs, input.deadlineAt - input.now);
  return timeoutMs >= MIN_RUNG_MS ? { timeoutMs } : { refused: true };
}

/** The draft run's deadline after a rung change: the later of the deadline it
 * already had and this rung's own wall clock measured from the run's start.
 * desk_jobs 428: the deadline was stamped once from the first choice (Codex,
 * 900 s) and kept when the run fell back to a local rung (2,400 s), so every
 * later call was refused with no time left. A rung change can only lengthen
 * the run; it never shortens the time already granted. */
export function extendDeadlineForRung(input: {
  runStartedAt: number;
  currentDeadlineAt: number;
  rungWallMs: number;
}): number {
  return Math.max(input.currentDeadlineAt, input.runStartedAt + input.rungWallMs);
}

/** Keep terminal provider-limit errors in the Story vocabulary. The shared
 * desk renderer also serves Opinion, whose quota copy must not be shown for a
 * Story job. Deliberately avoid the renderer's quota trigger words here while
 * preserving the reset detail when the provider supplied one. */
export function storyProviderFailure(error: string): string {
  if (error.startsWith("Custom provider ") || /: (?:Google|Provider) says:/.test(error)) return error;
  if (!looksLikeProviderQuota(error) || automaticFailoverReason(error) !== "quota") return error;
  const reset = error
    .match(/resets?\s+(?:at\s+)?([^.,;]+(?:\s+[AP]M\s+[A-Z]{2,5})?)/i)?.[1]
    ?.trim();
  // Preserve the useful Automatic probe result while omitting the original
  // quota tokens that the shared Opinion renderer uses as its trigger.
  const automaticDetail = error.match(/Automatic (?:tried|retry)[\s\S]*$/i)?.[0]?.trim();
  const detail = automaticDetail ? ` ${automaticDetail}` : "";
  return reset
    ? `Story drafting is paused because the selected writing provider reached its allowance. It resets ${reset}.${detail} Your saved material was preserved; retry after that time.`
    : `Story drafting is paused because the selected writing provider reached its allowance.${detail} Your saved material was preserved; retry Story after the provider is available.`;
}

/** Run one non-draft stage (for example uploaded-document interpretation) on
 * the same Automatic failover seam as the final writer. Document reading is
 * intentionally before reportAndDraft, so wrapping only the writer leaves a
 * quota or unavailable provider error with no opportunity to move to Codex.
 * The callback receives one later rung and is never called more than once. */
export async function failOverOperationAndRetry<T>(opts: {
  job: DeskJob;
  error: string;
  operation: (choice: string) => Promise<T>;
  probe: typeof probeProvider;
  setModelChoice: typeof setJobModelChoice;
  setStage: typeof setJobStage;
  setFailoverNote: typeof setJobFailoverNote;
}): Promise<{ ok: true; value: T; choice: string } | { ok: false; error: string }> {
  const rejectedRungs: Array<{ choice: string; error: string }> = [];
  const plan = await planAutomaticFailover({
    source: opts.job.model_choice_source ?? "editor",
    current: opts.job.model_choice,
    error: opts.error,
    probe: async (choice) => {
      const result = await opts.probe(choice);
      if (!result.ok) rejectedRungs.push({ choice, error: result.error });
      return result;
    },
  });
  if (!plan) {
    const source = opts.job.model_choice_source ?? "editor";
    const rejectedRung = rejectedRungs.at(-1);
    if (source === "auto" && rejectedRung && automaticFailoverReason(opts.error)) {
      const label = modelChoiceLabel(rejectedRung.choice);
      return {
        ok: false,
        error: storyProviderFailure(
          `${opts.error} Automatic tried ${label} next, but it was not ready: ${rejectedRung.error}`,
        ),
      };
    }
    return { ok: false, error: storyProviderFailure(opts.error) };
  }

  const previousLabel = modelChoiceLabel(opts.job.model_choice);
  await opts.setModelChoice(opts.job.id, plan.next);
  await opts.setStage(
    opts.job.id,
    `Switched to ${plan.label}: ${failoverReasonPhrase(previousLabel, plan.reason)}`,
  );
  await opts.setFailoverNote(
    opts.job.id,
    failoverNoteSentence(plan.label, previousLabel, plan.reason),
  );
  try {
    return { ok: true, value: await opts.operation(plan.next), choice: plan.next };
  } catch (retryError) {
    const detail = retryError instanceof Error ? retryError.message : String(retryError);
    return {
      ok: false,
      error: storyProviderFailure(`Automatic retry on ${plan.label} failed: ${detail}`),
    };
  }
}

/** Injectable seam so a job with a real Claude/Codex 401 mid-run, and the
 * failover it triggers, can be tested without a real provider. Defaults to
 * the real functions -- the same pattern `reportAndDraft` uses for its own
 * `ReportDeps`. */
export type PerformDraftWorkDeps = {
  reportAndDraft?: typeof reportAndDraft;
  /** Fakeable provider boundary for the ordinary Story call-level fallback. */
  chat?: typeof import("./ai.ts").grokChat;
  /**
   * Test seam for the meeting writer's agent call (MS-WIRE W1). Production
   * uses `claudeCodeAgentRun`; a test injects a stub that writes the run's
   * `story.txt` and `CHECK-FIRST.txt`, so no CLI, login or network is needed.
   */
  meetingWriterRun?: import("./meeting-skill-writer.server.ts").MeetingSkillWriterRunner;
  /**
   * Test seam for the NEWS writer's agent call (D234). The same shape and the
   * same purpose as `meetingWriterRun`: production spawns the CLI, a test
   * injects a stub that writes the run's `story.txt`, so no CLI, login or
   * network is needed.
   */
  newsWriterRun?: import("./meeting-skill-writer.server.ts").MeetingSkillWriterRunner;
  /**
   * Test seam for D234 point 4, the saved copies of a news skill draft's
   * sources. Production reads each page through `pickSourceCopyIngest` below
   * (never the four-pass writer's `reportDeps.ingest`, which on a batch can
   * switch the job's model); a test injects both so no page is fetched and the
   * number of captures is countable.
   */
  newsSourceCopy?: {
    ingest?: (url: string) => Promise<import("./report.ts").FetchedDoc>;
    capture?: (
      userId: string,
      doc: import("./report.ts").FetchedDoc,
    ) => Promise<{ version_id: number | null; capture_event_id: number | null }>;
  };
  /**
   * Test seam for the packet link in the story's sources line (D217).
   * Production reads the newsroom's own PrimeGov portal; a test injects the
   * URL so the draft never reaches the network.
   */
  meetingPacketUrl?: import("./meeting-skill-writer.server.ts").MeetingPacketLookup;
  /** Test seam for the pre-writer uploaded-document stage. Production uses
   * readStoryDocuments; the seam keeps its provider failure at the same
   * Automatic failover boundary without requiring a live provider in tests. */
  readStoryDocuments?: typeof import("./story-documents.server.ts").readStoryDocuments;
  probe?: typeof probeProvider;
  setJobModelChoice?: typeof setJobModelChoice;
  setJobModelRuntime?: typeof setJobModelRuntime;
  setJobStage?: typeof setJobStage;
  setJobFailoverNote?: typeof setJobFailoverNote;
  batchChatAdapters?: Partial<{
    claude: (input: {
      system: string;
      user: string;
      model: string;
      timeoutMs: number;
      /** @deprecated Compatibility no-op; CLI calls always retain full tools. */
      noTools?: boolean;
      reasoningEffort?: import("./provider-registry.ts").ModelEffort | null;
    }) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    codex: (input: {
      system: string;
      user: string;
      model: string;
      timeoutMs: number;
    }) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    local: typeof import("./ai.ts").grokChat;
    custom: typeof import("./ai.ts").grokChat;
  }>;
  batchOcrAdapters?: import("./ocr.ts").OcrAdapters;
  /** Hermetic resolver for batch failover tests; production uses the shared
   * forced-runtime validator. */
  validateBatchRuntime?: typeof import("./forced-runtime.server.ts").validateForcedRuntime;
};

/**
 * D234 point 4 (fix 1): which reader saves the copies of a news skill draft's
 * source pages.
 *
 * The saved copies are made by app code with NO AI, so the reader is the
 * mechanical one: `defaultIngest` with `allowModelOcr: false`, the same flag
 * the reporting-line Pull reader passes (pull.server.ts). It must never be the
 * four-pass writer's `reportDeps.ingest` -- on a batch that reader carries an
 * OCR switch callback that calls `setModelRuntime` and moves `job.model_choice`
 * to a Codex or Claude pick, so a story the skill already wrote on DeepSeek
 * would leave a receipt naming a model that did not write it, and spend model
 * calls doing it. A page that needs OCR stays `needs-ocr` for the editor,
 * exactly as it does on Pull.
 *
 * Lives here, not in desk.ts, because desk.ts imports `@/lib/db` and cannot be
 * loaded by a plain `node --test` process (see this file's docstring). The
 * default reader is a parameter so a test can watch the options it is handed
 * without fetching a page.
 */
export function pickSourceCopyIngest(
  injected: PerformDraftWorkDeps["newsSourceCopy"] | undefined,
  newsroomId: number,
  defaultReader: (
    url: string,
    ocrOptions?: import("./ingest.ts").IngestOptions,
  ) => Promise<import("./report.ts").FetchedDoc>,
): (url: string) => Promise<import("./report.ts").FetchedDoc> {
  if (injected?.ingest) return injected.ingest;
  return (url) => defaultReader(url, { allowModelOcr: false, newsroomId: String(newsroomId) });
}

/**
 * The first attempt failed. If the job was on Automatic and the failure
 * reads as "the login is gone", "it timed out / sent nothing back", "its
 * allowance is exhausted", or "it is unavailable" (not a refusal or an
 * unknown error), try exactly one later rung of the ladder
 * and, if it is ready, run the draft again on it -- once. Anything else,
 * including a second failure on the new rung, is returned/thrown as-is by
 * the caller.
 */
export async function failOverAndRetry(opts: {
  job: DeskJob;
  error: string;
  draftInput: DraftInput;
  runReport: typeof reportAndDraft;
  probe: typeof probeProvider;
  setModelChoice: typeof setJobModelChoice;
  setStage: typeof setJobStage;
  setFailoverNote: typeof setJobFailoverNote;
}): Promise<ReportedDraftResult> {
  const { job, error, draftInput, runReport, probe, setModelChoice, setStage, setFailoverNote } =
    opts;
  const source = job.model_choice_source ?? "editor";
  const rejectedRungs: Array<{ choice: string; error: string }> = [];
  const plan = await planAutomaticFailover({
    source,
    current: job.model_choice,
    error,
    probe: async (choice) => {
      const result = await probe(choice);
      if (!result.ok) rejectedRungs.push({ choice, error: result.error });
      return result;
    },
  });
  if (!plan) {
    // Explain WHY Automatic did not move on, when it looked close: still on
    // Automatic, still an auth failure or a timeout/no-output, and a later
    // rung existed -- it just was not ready either. The original wording
    // from the first failure survives so the desk's own classifier
    // (scanPreflight) still reads it the same way it always did.
    const rejectedRung = rejectedRungs.at(-1);
    if (source === "auto" && rejectedRung && automaticFailoverReason(error)) {
      const label = modelChoiceLabel(rejectedRung.choice);
      return {
        error: storyProviderFailure(
          `${error} Automatic tried ${label} next, but it was not ready: ${rejectedRung.error}`,
        ),
      };
    }
    return { error: storyProviderFailure(error) };
  }

  const previousLabel = modelChoiceLabel(job.model_choice);
  // The effort the rung that failed ACTUALLY ran at. The job's requested effort
  // is not always that: DeepSeek v4.1 Flash runs a pick it offers and otherwise
  // runs at none (G25-EF-1), so a job that carried "medium" says "none" for it.
  const failedRungEffort =
    draftInput.modelEffort == null
      ? null
      : validatedModelEffort(job.model_choice, draftInput.modelEffort);
  const failedRungRan = failedRungEffort ? ` (${previousLabel} ran at effort ${failedRungEffort})` : "";
  await setModelChoice(job.id, plan.next);
  const switchedBecause = failoverReasonPhrase(previousLabel, plan.reason);
  await setStage(job.id, `Switched to ${plan.label}: ${switchedBecause}`);
  // Durable twin of the stage write above: `stage` gets overwritten by
  // "Done" once the job finishes, so without this the editor could see the
  // switch reason mid-run but never again once the draft landed.
  await setFailoverNote(
    job.id,
    `${failoverNoteSentence(plan.label, previousLabel, plan.reason)}${failedRungRan}`,
  );
  const retried = await runReport({
    ...draftInput,
    modelChoice: plan.next,
    modelEffort:
      draftInput.modelEffort == null
        ? null
        : validatedModelEffort(plan.next, draftInput.modelEffort),
  });
  return "error" in retried ? { error: storyProviderFailure(retried.error) } : retried;
}
