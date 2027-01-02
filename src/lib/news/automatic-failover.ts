/**
 * A run fails over to the next ready rung of the ladder when the preferred
 * provider's login lapsed mid-run, OR when it timed out / produced no
 * output.
 *
 * Live case 2026-09-02, job 41: Automatic pinned to Claude Opus, Claude Code's
 * OAuth token expired between the commit-time probe and the actual draft
 * call, and the job died with `Claude Code error (401): ... OAuth access
 * token has expired.` Codex was never tried, because by the time the job ran,
 * `desk_jobs.model_choice` held the concrete choice ("claude-frontier") and
 * nothing on the row said Automatic had picked it — see
 * `model_choice_source` in migrations/0026_model_choice_source.sql.
 *
 * Live case 2026-09-02 (second one, same day): a different Automatic draft
 * died with `Claude Code request timed out after 150s, 0 bytes out` while
 * both CLIs were signed in. That is not "the login is gone", so the
 * auth-lapse trigger correctly ignored it -- but nothing else caught it
 * either, and the editor got a silent failure instead of Codex. A timeout or
 * a zero-output response reads the same way to an editor as a dead login:
 * the paper didn't get a draft. So Automatic now treats "timed out" (and,
 * defensively, "0 bytes out" without the word "timeout" nearby, though no
 * current adapter produces that shape independently -- see `NO_OUTPUT_RE`'s
 * own comment) as a second trigger, alongside the auth lapse -- each is
 * reported back via `reason` so the caller can word the switch
 * accurately.
 *
 * This stays deliberately narrow. A content refusal or an error this desk
 * does not recognise remains terminal. An explicit or scheduled choice is a
 * preferred model, and a technical failure may move the unfinished call to a
 * ready rung unless the editor pinned a local/Ollama model. That choice fails
 * closed rather than silently handing the work to another provider. The
 * caller records any permitted switch for the editor. A hop only ever goes
 * one rung -- each caller owns a single retry.
 */

import { AUTOMATIC_LADDER, type GrokErr, type GrokOk, type ProviderProbe, type grokChat } from "./ai.ts";
import { FORCED_FAILOVER_LADDER, operatorBackupModel } from "./provider-registry.ts";
import { looksLikeProviderAuthFailure, looksLikeTimeoutText } from "./preflight.ts";
import { FAILOVER_TRAIL_SEPARATOR, modelChoiceLabel, storyModelChoice, type StoryModelChoice } from "./model-choice.ts";

export type AutomaticFailoverInput = {
  /** How the preferred model was chosen. Explicit local/Ollama choices do not fail over. */
  source: "editor" | "auto" | "scheduled";
  allowExplicitLocalFailover?: boolean;
  /** The concrete choice the job is currently running (or just failed) on. */
  current: string;
  /** The provider's own error text from the failed attempt. */
  error: string;
  /** Injectable so this stays a pure, hermetic function to test. */
  probe: (choice: string) => Promise<ProviderProbe>;
  /** Optional surface-specific ladder; Story/Scan retain the shared default. */
  ladder?: readonly string[];
  /** Models that already failed in this run; they are not offered again. */
  tried?: ReadonlySet<string>;
};

/** Why Automatic is moving on, so the caller can word the switch accurately. */
export type AutomaticFailoverReason = "auth" | "timeout" | "timeout-no-reply" | "quota" | "unavailable" | "unreadable" | "cutoff" | "empty";

export type AutomaticFailoverPlan = {
  next: StoryModelChoice;
  label: string;
  reason: AutomaticFailoverReason;
};

/**
 * The other shape the live 150s timeout took: a connection that closed
 * having sent nothing. Defensive/forward-looking today, not an independent
 * trigger in practice (audit-lite 0.6.7 FINDING-002): the only current
 * producer of "0 bytes out" text is `ai-claude-code.server.ts`'s timeout
 * message, and that message always also contains "timed out" on the same
 * line, so `TIMEOUT_RE` (imported as `looksLikeTimeoutText`, shared with
 * `preflight.ts`) already matches every real case this regex sees today.
 * It earns its keep the day some adapter reports a zero-output failure
 * without the word "timeout" in it.
 */
const NO_OUTPUT_RE = /0 bytes out|empty (?:model )?response|(?:returned|produced) no (?:model )?output|no (?:model )?output returned/i;

/** True for a timeout or a response that came back empty of actual output. */
export function looksLikeTimeoutOrNoOutput(detail: string | null | undefined): boolean {
  return looksLikeTimeoutText(detail) || (Boolean(detail) && NO_OUTPUT_RE.test(detail!));
}

/** A provider can be configured and signed in yet refuse work because its
 * allowance is exhausted. Treat that as a technical provider failure. */
export function looksLikeProviderQuota(detail: string | null | undefined): boolean {
  return (
    Boolean(detail) &&
    /\b429\b|rate limit|usage limit|session limit|quota|credits?\s+(?:are\s+)?exhausted|(?:token|spend)\s+limit/i.test(
      detail!,
    )
  );
}

/** Connection failures and unavailable provider endpoints are safe to try on
 * the next Automatic rung. Content refusals and empty successful responses do
 * not match this classifier.
 *
 * Live case 2026-10-22, production jobs 436 and 437: the draft was running on
 * the shared LM Studio model when another program on the machine unloaded it
 * ("Provider says: Model unloaded by user or API request. (400)"). That is the
 * server saying the model is gone, not the model saying no, so the ladder
 * moves on instead of ending the draft. */
export function looksLikeProviderUnavailable(detail: string | null | undefined): boolean {
  return (
    Boolean(detail) &&
    /\bunavailable\b|unreachable|connection refused|failed to connect|failed to fetch|network error|cli not found|Gemini program was not found|Gemini program could not start|program (?:was )?not found|could not (?:be )?start|not recognized as an internal or external command|enoent|connection is disabled|connection is (?:disabled, )?deleted|has no model|(?:api|http|status|error)[^\r\n]{0,20}\b5\d\d\b|\(5\d\d\)|service unavailable|model unloaded by (?:user|api)|model (?:was |has been )unloaded|no models? (?:is |are )?loaded|model is not loaded/i.test(
      detail!,
    )
  );
}

/**
 * A reply the desk could not read at all: the model answered, the transport
 * called it a success, and what came back was not the JSON the prompt asked
 * for (see `readableReplyOrRetry` in ./ai.ts, which retries the same provider
 * once before reporting this).
 *
 * 0.6.63 Unit Y item 3: the 2026-09-24 bake-off caught DeepSeek emitting JSON
 * with a missing comma, and "Draft came back unreadable. Try again." matched
 * NONE of the classifiers below -- so a stutter was terminal for the whole
 * run while a dead socket moved on. A stutter is a model failure like any
 * other and gets the same one hop.
 */
export function looksLikeUnreadableReply(detail: string | null | undefined): boolean {
  return (
    Boolean(detail) &&
    /\bunreadable\b|invalid json|malformed json|(?:not|isn't) valid json/i.test(detail!)
  );
}

export function looksLikeContentRefusal(detail: string | null | undefined): boolean {
  return (
    Boolean(detail) &&
    /\b(?:declined|refused) (?:this request|to (?:write|produce|draft|create|deliver|read|analy[sz]e|transcribe|process))\b|\b(?:i|we) (?:cannot|can't|won't|will not|am unable to|are unable to) (?:write|produce|draft|create|deliver|read|analy[sz]e|transcribe|process)\b|EDITORIAL_REFUSAL\s*:/i.test(
      detail!,
    )
  );
}

/**
 * G24-FO-3: the CLI wrote nothing at all before the clock ended. The real CLI
 * can retry a 429 quietly, so this silence is the shape a quota stop takes;
 * `ai-claude-code.server.ts`'s `cliNoReplyQuotaNote` writes the sentence.
 */
export function looksLikeSilentTimeoutQuota(detail: string | null | undefined): boolean {
  return Boolean(detail) && /\bno reply in \d+s\b/i.test(detail!) && /\bout of quota\b/i.test(detail!);
}

/**
 * G24-FO-3: a timeout that had already shown a quota sign. The Claude CLI
 * retries a 429 (usage / rate limit) quietly until the desk's clock runs out,
 * so the desk's own "timed out" text then carries the real cause after it: the
 * CLI's last stderr line, or the chat transport's "usage limit (429)" note.
 * The desk's own counters ("after 45s", "429 bytes out") are taken out first,
 * so a byte count of 429 is never read as an HTTP 429.
 */
export function timeoutShowedQuotaSign(detail: string | null | undefined): boolean {
  if (!detail || !looksLikeTimeoutOrNoOutput(detail)) return false;
  const withoutCounters = detail
    .replace(/\b\d+\s*bytes out\b/gi, "")
    .replace(/\bafter \d+(?:\.\d+)?\s*(?:s|ms|seconds?|minutes?)\b/gi, "");
  return looksLikeProviderQuota(withoutCounters);
}

export function automaticFailoverReason(
  detail: string | null | undefined,
): AutomaticFailoverReason | null {
  if (looksLikeContentRefusal(detail)) return null;
  if (/reply was cut off/i.test(detail ?? "")) return "cutoff";
  if (looksLikeUnreadableReply(detail)) return "unreadable";
  if (/returned an empty draft|^Gemini returned an empty reply/i.test(detail ?? "")) return "empty";
  // G24-FO-3: a CLI timeout that wrote nothing at all may be a quiet 429
  // retry. It is still a timeout, but the reason says what the silence may
  // mean rather than a bare "timed out".
  if (looksLikeTimeoutOrNoOutput(detail) && looksLikeSilentTimeoutQuota(detail)) return "timeout-no-reply";
  // A timeout that had already shown a 429 / usage-limit sign is a quota stop
  // (G24-FO-3); with no such sign it still reads "timed out".
  if (timeoutShowedQuotaSign(detail)) return "quota";
  if (looksLikeTimeoutOrNoOutput(detail)) return "timeout";
  if (looksLikeProviderQuota(detail)) return "quota";
  if (looksLikeProviderAuthFailure(detail)) return "auth";
  if (looksLikeProviderUnavailable(detail)
    || /^Gemini says:|^Gemini request failed|^Gemini model .+ is not available|did not list any Gemini models/i.test(detail ?? ""))
    return "unavailable";
  return null;
}

/**
 * Decide whether a run should move from its preferred model, and which one.
 *
 * Returns null unless the error reads as a provider login failure, quota,
 * unavailability, or timeout/no-output; AUTOMATIC_LADDER
 * has a rung after `current`; and that rung's probe reports ready. Only
 * rungs strictly AFTER `current` are ever tried, in ladder order, and
 * probing stops at the first one that is ready -- a single hop, never a
 * loop.
 *
 * A timeout/no-output reading takes priority over an auth-shaped one when an
 * error happens to match both (e.g. "session expired" wording inside a
 * timeout message): the plan's `reason` is "timeout" in that case, matching
 * the pre-existing rule that a timeout is never treated as a login lapse.
 */
export async function planAutomaticFailover(
  input: AutomaticFailoverInput,
): Promise<AutomaticFailoverPlan | null> {
  // A newsroom that explicitly chose a local/Ollama model must not have its
  // work silently handed to a different provider after a technical failure.
  // With the operator's backup set, a "Local model" pick moves to it first: the
  // editor asked for a local model. Every other run reaches it last.
  const backup = operatorBackupModel() !== null;
  const backupNext = backup && input.current === "local-model";
  // An explicit local pick may move to that backup, which the operator named,
  // and nowhere else.
  const onlyBackup = input.current === "local-model" && input.source !== "auto" && !input.allowExplicitLocalFailover;
  if (onlyBackup && !backupNext) return null;
  // The backup may be the second step of that local pick, so an editor's run stops there.
  if (input.current === "qwen-local" && input.source === "editor") return null;
  const reason = automaticFailoverReason(input.error);
  if (!reason && !input.current.startsWith("custom:")) return null;
  if (!reason && looksLikeContentRefusal(input.error)) return null;

  /*
    One rule for every run: the models after this one, then the ones before it,
    and the local model last. A run can start in the middle of a list (a meeting
    story on DeepSeek, an editor's own pick), so the end of the list does not
    mean that every other model had its turn. `tried` keeps the walk finite.
  */
  const ladder = input.ladder ?? AUTOMATIC_LADDER;
  const at = ladder.indexOf(input.current);
  const others = [...ladder.slice(at + 1), ...ladder.slice(0, Math.max(at, 0))]
    .filter((rung) => rung !== "qwen-local");
  // The hand-pick list leaves DeepSeek out. With a backup set, DeepSeek still goes before it.
  if (backup && !others.includes("deepseek-flash")) others.push("deepseek-flash");
  // Not when this list put the local model first: it has had its turn.
  const local = ladder.indexOf("qwen-local");
  const localHadTurn = input.source === "auto" && local >= 0 && local < at;
  const ordered = onlyBackup
    ? ["qwen-local"]
    : backupNext
      ? ["qwen-local", ...others]
      : !localHadTurn && (backup || local >= 0) ? [...others, "qwen-local"] : others;

  for (const rung of ordered) {
    if (rung === input.current || input.tried?.has(rung)) continue;
    const probed = await input.probe(rung);
    if (probed.ok) {
      return {
        next: storyModelChoice(rung),
        label: probed.label || modelChoiceLabel(rung),
        reason: reason ?? "unavailable",
      };
    }
  }
  return null;
}

/**
 * "<previous label> timed out" / "<previous label> sign-in lapsed" -- the
 * one piece of wording every failover site (desk.ts's `failOverAndRetry`,
 * dark.ts, scan-model-run.ts) builds independently for its transient
 * `stage` write. Pulled out here, pure and hermetic, so 0.6.8's durable
 * `failover_note` (desk.ts) can reuse the EXACT same wording instead of a
 * second hand-typed copy that could drift from the stage text.
 */
export function failoverReasonPhrase(
  previousLabel: string,
  reason: AutomaticFailoverReason,
): string {
  if (reason === "cutoff") return `${previousLabel}: reply was cut off`;
  if (reason === "timeout") return `${previousLabel} timed out`;
  if (reason === "timeout-no-reply") return `${previousLabel} timed out with no reply; the model may be out of quota`;
  if (reason === "auth") return `${previousLabel} sign-in lapsed`;
  if (reason === "quota") return `${previousLabel} reached its usage limit`;
  if (reason === "unreadable") return `${previousLabel} sent a reply the desk could not read`;
  if (reason === "empty") return `${previousLabel} returned an empty draft`;
  return `${previousLabel} was unavailable`;
}

/**
 * The durable sentence written to `desk_jobs.failover_note` when a run switches
 * providers: "This draft moved..." on Story, "This round moved..." on Dark
 * Desk. The surface is explicit so the card names the work the editor started.
 */
export function failoverNoteSentence(
  newLabel: string,
  previousLabel: string,
  reason: AutomaticFailoverReason,
  subject: "draft" | "round" = "draft",
): string {
  return `This ${subject} moved to ${newLabel} because ${failoverReasonPhrase(previousLabel, reason)}`;
}

/** Preserve each Story switch, accepting the durable wording from older runs. */
export function appendStoryFailoverNote(previous: string, next: string): string {
  const sep = FAILOVER_TRAIL_SEPARATOR;
  const asTrail = (note: string) => {
    const hop = /^This draft moved to (.+) because (.+)$/.exec(note);
    return hop ? `${hop[2]}${sep}${hop[1]}` : note;
  };
  const trail = asTrail(previous);
  const hop = asTrail(next);
  if (!trail) return hop;
  if (trail === hop || trail.endsWith(`${sep}${hop}`)) return trail;
  const boundary = trail.lastIndexOf(sep);
  const destination = boundary >= 0 ? trail.slice(boundary + sep.length) : "";
  return destination && hop.startsWith(`${destination} `)
    ? `${trail.slice(0, boundary)}${sep}${hop}`
    : `${trail}${sep}${hop}`;
}

/** Where a single-call job goes next, in order; the local model is last. */
const SINGLE_CALL_LADDER = ["deepseek-flash", ...FORCED_FAILOVER_LADDER, "qwen-local"] as const;

/**
 * One single-call job (lead score, duplicate check, headlines, follow-up judge,
 * Dark verification) with other models behind it when the operator has set a
 * backup. These jobs have no ladder walk of their own after the call starts.
 * With no backup set, or on any other model, or on a refusal, the first answer
 * is returned untouched. All the later models together get as long as one full
 * call, so the editor does not wait for six time limits in a row. `answeredBy`
 * names the model that stepped in, for the caller's receipt.
 */
export async function chatWithOperatorBackup(
  chat: typeof grokChat,
  system: string,
  user: string,
  maxTokens: number,
  options: NonNullable<Parameters<typeof grokChat>[3]>,
): Promise<(GrokOk | GrokErr) & { answeredBy?: (typeof SINGLE_CALL_LADDER)[number] }> {
  const first = await chat(system, user, maxTokens, options);
  const choice = options.choice ?? "auto";
  if (
    first.ok ||
    !operatorBackupModel() ||
    !["auto", "deepseek-flash", "local-model"].includes(choice) ||
    // An operator gateway answers "auto" instead of the ladder.
    (choice === "auto" && (process.env.LLM_BASE_URL?.trim() || process.env.LLM_MODEL?.trim())) ||
    !automaticFailoverReason(first.error)
  ) return first;
  const endsAt = Date.now() + (options.timeoutMs ?? 180_000);
  // A "Local model" pick stays local.
  for (const next of choice === "local-model" ? ["qwen-local" as const] : SINGLE_CALL_LADDER) {
    if (next === choice) continue;
    const left = endsAt - Date.now();
    if (left <= 0) break;
    const reply = await chat(system, user, maxTokens, {
      ...options,
      choice: next,
      localModel: undefined,
      reasoningEffort: null,
      timeoutMs: left,
    });
    if (reply.ok) return { ...reply, answeredBy: next };
    // A refusal is an answer about the material; asking around it is not failover.
    // Any other failure, such as a model that is switched off, moves on.
    if (looksLikeContentRefusal(reply.error)) return first;
  }
  return first;
}
