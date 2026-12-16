/**
 * The Scan half of the one-shot Automatic failover Draft has (see
 * `automatic-failover.ts` and `failOverAndRetry` in desk.ts). Pulled out of
 * `performScanWork` into its own relative-imports-only module for two
 * reasons: `desk.ts` imports `@/lib/db`, which only resolves under the Vite
 * alias config and cannot be loaded by a plain `node --test` process, so the
 * retry decision could not be unit tested where it lived; and `desk.ts`
 * itself has to stay `createServerOnlyFn`-wrapped end to end (see the
 * comment on `performScanWork`), so a smaller, hermetic piece is easier to
 * reason about in isolation.
 */
import type { EffectiveProviderChoice, ProviderProbe, LocalModelOverride, grokChat } from "./ai.ts";
import { AUTOMATIC_LADDER, providerBudget, readableReplyOrRetry } from "./ai.ts";
import {
  FORCED_FAILOVER_LADDER,
  isAutomaticRungId,
  modelEffort as validatedModelEffort,
  type ModelEffort,
  type ProviderOverrides,
} from "./provider-registry.ts";
import { effectiveStoryModelChoice, modelChoiceLabel } from "./model-choice.ts";
import {
  planAutomaticFailover,
  failoverReasonPhrase,
  failoverNoteSentence,
} from "./automatic-failover.ts";

/**
 * The scan's one AI read used to hardcode 90s regardless of provider, while
 * Story drafts size every call with `providerBudget(choice).callMs` (150s on
 * the Claude Code / Codex CLIs, which reload a ~25k-token preamble per call
 * and routinely land in the 60-90s range on a full 31-source read). 2026-09-02
 * production timeout (desk_jobs 46 / scan_runs 5): 31 sources fetched clean in
 * ~35s, then the single AI read died at "timed out after 90s, 0 bytes out"
 * even though past successful scans took 1:43-2:29 end to end. Floor stays at
 * 90s so the configured-gateway path (150s wall budget, smaller callMs) is
 * never made worse than it already was.
 */
export function scanCallTimeoutMs(choice: string, overrides?: ProviderOverrides | null): number {
  return Math.max(90_000, providerBudget(choice, overrides).callMs);
}

/**
 * The same function, bound to one paper's stored overrides, in the shape
 * `runScanChatWithFailover` wants: `(choice) => ms`, re-evaluated per attempt
 * so a mid-run failover is sized by the rung it actually moved to.
 */
export function scanCallTimeoutFor(
  overrides?: ProviderOverrides | null,
): (choice: string) => number {
  return (choice: string) => scanCallTimeoutMs(choice, overrides);
}

type GrokResult = Awaited<ReturnType<typeof grokChat>>;
type GrokChatFn = (
  system: string,
  user: string,
  maxTokens: number,
  opts?: {
    timeoutMs?: number;
    model?: string;
    choice?: EffectiveProviderChoice;
    newsroomId?: number;
    localModel?: LocalModelOverride | null;
    reasoningEffort?: ModelEffort | null;
  },
) => Promise<GrokResult>;

export type ScanJobForFailover = {
  id: number;
  model_choice: string;
  model_choice_source: "editor" | "auto" | "scheduled";
};

export type RunScanChatWithFailoverInput = {
  job: ScanJobForFailover;
  /** Authenticated scope used only when the pinned choice is custom:<UUID>. */
  newsroomId?: number;
  localModel?: LocalModelOverride | null;
  system: string;
  user: string;
  maxTokens: number;
  modelEffort?: ModelEffort | null;
  /**
   * Sized per attempt, not once up front: when Automatic fails over mid-run
   * to a later ladder rung, the retry runs on THAT rung's own budget (a CLI
   * rung gets far longer than the configured-gateway path). Callers that
   * really do want one fixed number for every attempt can pass `() => ms`.
   */
  timeoutMs: (choice: string) => number;
  grokChat: GrokChatFn;
  /**
   * Says whether a SUCCESSFUL reply is the JSON the scan asked for.
   *
   * 0.6.63, Unit Y item 3. A reply the desk cannot read is not a success even
   * though the transport called it one: given this validator, such a reply is
   * retried once on the same rung and then reported unreadable, which makes it
   * an ordinary `!ai.ok` failure for the one-hop failover below -- so a model
   * that stutters twice moves the batch to the next rung instead of ending the
   * scan. Omitted, a successful reply is taken at its word (the pre-0.6.63
   * behaviour, kept for callers whose reply is not JSON).
   */
  read?: (text: string) => boolean;
  probe: (choice: string) => Promise<ProviderProbe>;
  setModelChoice: (id: number, choice: string) => Promise<void>;
  setStage: (id: number, stage: string) => Promise<void>;
  setFailoverNote?: (id: number, note: string) => Promise<void>;
  onSwitch?: (receipt: {
    previousChoice: string;
    nextChoice: string;
    previousLabel: string;
    nextLabel: string;
    nextEffort: ModelEffort | null;
    reason: import("./automatic-failover.ts").AutomaticFailoverReason;
    switchReason: string;
    switchNote: string;
  }) => Promise<void>;
};

/**
 * The models a scan may move to, in the order the Models page shows for
 * "Daily scan & lead filing".
 *
 * A run that Automatic resolved sits on one of Automatic's own rungs, so it
 * keeps walking that ladder (DeepSeek, Local model, Codex Sol, Claude Sonnet).
 * A hand pick has no rung position: it walks the editor's scheduled fallbacks
 * (resolved before the job was queued) and then FORCED_FAILOVER_LADDER, which
 * is Codex Sol and then Claude Sonnet. It must never be handed to one of
 * Automatic's internal rungs on the way -- the Dec 8 2026 run did exactly that
 * and died on the same missing program it had just left.
 */
function scanFailoverLadder(current: string): readonly string[] {
  return isAutomaticRungId(current) ? AUTOMATIC_LADDER : FORCED_FAILOVER_LADDER;
}

/**
 * Run the scan's one AI read on the job's pinned model. If it fails and the
 * job has a technical failure (missing program, unavailable, auth, quota,
 * timeout, unreadable reply), move the unfinished read to the next model in
 * the scan's hierarchy and keep going until one answers or the list runs out.
 * The SAME `system`/`user` text is reused, and sources are never re-fetched. A
 * content refusal ends the run (automatic-failover.ts's `planAutomaticFailover`
 * owns exactly what counts, and the owner's rule that a refusal is final).
 */
export async function runScanChatWithFailover(
  input: RunScanChatWithFailoverInput,
): Promise<GrokResult> {
  const {
    job,
    system,
    user,
    maxTokens,
    timeoutMs,
    grokChat: chat,
    probe,
    setModelChoice,
    setStage,
  } = input;
  const firstChoice = effectiveStoryModelChoice(job.model_choice);
  const firstEffort = input.modelEffort == null
    ? null
    : validatedModelEffort(firstChoice, input.modelEffort);
  const runOn = (choice: EffectiveProviderChoice, effort: ModelEffort | null) =>
    chat(system, user, maxTokens, {
      timeoutMs: timeoutMs(choice),
      choice,
      newsroomId: input.newsroomId,
      ...(input.localModel ? { localModel: input.localModel } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
    });

  /*
    The retry the desk owes a malformed reply, taken from the shared helper so
    there is one implementation of it: `read` returning null means this reply
    is no use, and the helper asks the SAME rung once more before it reports
    the reply unreadable. Everything after this treats that report like any
    other provider failure, which is what lets the hop below happen.
  */
  const reply = await readableReplyOrRetry({
    attempt: () => runOn(firstChoice, firstEffort),
    read: (text) => (input.read && !input.read(text) ? null : text),
    label: modelChoiceLabel(firstChoice),
  });
  let ai: GrokResult = reply.ok
    ? { ok: true, text: reply.value, ...(reply.meta ? { meta: reply.meta } : {}) }
    : { ok: false, error: reply.error, ...(reply.meta ? { meta: reply.meta } : {}) };
  if (ai.ok) return ai;

  /*
    Walk down the list, one model at a time, until one answers. A single hop
    was the Dec 8 2026 bug: the batch moved local-model -> deepseek-flash, that
    rung failed on the same missing Claude program, and the run stopped with
    Codex -- signed in the whole time -- never tried. `tried` keeps the walk
    finite even when the list wraps for a hand pick.
  */
  const tried = new Set<string>([effectiveStoryModelChoice(job.model_choice)]);
  let current = job.model_choice;
  for (;;) {
    const plan = await planAutomaticFailover({
      source: job.model_choice_source ?? "editor",
      current,
      error: ai.error,
      probe,
      ladder: scanFailoverLadder(current),
      /*
        D159 (Scott, Oct 19 2026, "a"): the SCHEDULED daily scan may leave a
        hand-picked Local model mid-run. On Oct 11 the scan's "Local model" was
        DeepSeek on Ollama's cloud; its monthly limit failed the whole morning's
        scan because Local was never switched. An editor's own Local pick still
        stays put.
      */
      allowExplicitLocalFailover: job.model_choice_source === "scheduled",
    });
    if (!plan || tried.has(plan.next)) return ai;
    // An editor's "Local model" pick stops at the operator's backup.
    if (firstChoice === "local-model" && job.model_choice_source === "editor" && current === "qwen-local") return ai;
    tried.add(plan.next);

    const previousLabel = modelChoiceLabel(current);
    const nextEffort = input.modelEffort == null
      ? null
      : validatedModelEffort(plan.next, input.modelEffort);
    const switchReason = failoverReasonPhrase(previousLabel, plan.reason);
    const switchNote = failoverNoteSentence(plan.label, previousLabel, plan.reason);
    await input.onSwitch?.({
      previousChoice: current,
      nextChoice: plan.next,
      previousLabel,
      nextLabel: plan.label,
      nextEffort,
      reason: plan.reason,
      switchReason,
      switchNote,
    });
    await setModelChoice(job.id, plan.next);
    await setStage(job.id, `Switched to ${plan.label}: ${switchReason}`);
    await input.setFailoverNote?.(job.id, switchNote);
    current = plan.next;
    /*
      The rung the hop landed on gets the same one second ask (Unit Y item 3). A
      stutter is about the model, not about the position in the ladder, and a
      batch reported as a success whose text is not JSON is the one outcome the
      caller's parse cannot use.
    */
    const hop = await readableReplyOrRetry({
      attempt: () => runOn(plan.next as EffectiveProviderChoice, nextEffort),
      read: (text) => (input.read && !input.read(text) ? null : text),
      label: plan.label,
    });
    if (hop.ok) {
      return { ok: true, text: hop.value, ...(hop.meta ? { meta: hop.meta } : {}) };
    }
    ai = { ok: false, error: hop.error, ...(hop.meta ? { meta: hop.meta } : {}) };
  }
}
