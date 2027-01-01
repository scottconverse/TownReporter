import { resolveRequestedJobModel } from "./job-model-runtime.server.ts";
import { loadMeetingTranscriptChoices } from "./meeting-transcript-choice.server.ts";
import { ensureSchemaOnce, getSql } from "../db.ts";
import { siteUrl } from "../paper.ts";
import { probeProvider } from "./ai.ts";
import { assertHttpUrl } from "./url-guard.ts";
import { sanitizeJsonLeaves, storableText } from "./storable-text.ts";
import { assertRate, checkRate, recordDeskRun, audit } from "./ops.ts";
import { enqueueJob, findOpenJob, kickJobs, requestJobCancel, setJobFailoverNote, setJobStage ,
} from "./jobs.ts";
import { readinessFailureMessage, writerReadinessWarning } from "./writer-bar.ts";
import { scanPreflight } from "./preflight.ts";
import { checkOpinionReadiness } from "./opinion-readiness.ts";
import {
  effectiveStoryModelChoice,
  modelChoiceLabel,
  opinionRunLadder,
  storyModelChoice,
  type OpinionModelChoice,
  type StoryModelChoice,
} from "./model-choice.ts";
import { parseWriteStoryInput } from "./write-story.ts";
import { usesWholeMeetingWriter } from "./meeting-whole.ts";
import { isMeetingStoryLead } from "./meeting-lead-kind.ts";
import { automaticLadder, recordedModelEffort, storyLadder, type ModelEffort } from "./provider-registry.ts";
import { initialModelRuntimeReceipt } from "./model-runtime-receipt.ts";
import { appendScratch, packNotes, parseNotes } from "./notes.ts";
import { sectionScanSnapshot, ensureSectionsSchema, getSections, readTopicSections, resolvedSectionKey ,
} from "./sections.server.ts";
import {
  meetingTranscriptRunConflict,
  meetingTranscriptSelectionRefused,
  noMeetingTranscriptToChoose,
  type TopicSection,
} from "./desk-copy.ts";
import {
  defaultMeetingTranscriptArtifactId} from "./meeting-transcript-choice.ts";
import { failoverNoteSentence, failoverReasonPhrase, planAutomaticFailover ,
} from "./automatic-failover.ts";
import { paperSetupWarning } from "./paper-settings.ts";
import { editorWarning, type EditorWarningResult } from "./editor-override.ts";
import { auditOverrides, checkOverride } from "./override.ts";


export const OPINION_OVERRIDE_KEYS = {
  documentsOver20: "opinion:documents-over-20",
  materialOver20Million: "opinion:material-over-20-million",
} as const;

/** The number of documents Opinion suggests, and the length it suggests for material. */
export const OPINION_DOCUMENT_WARN = 20;
export const OPINION_MATERIAL_WARN = 20_000_000;

/*
  SG1b finding 1: enforce "refuse until set up" at the SHARED COMMIT BOUNDARY.

  The gate used to live in `draftLead` alone (desk.ts). Every other user-facing
  way to start paid drafting went straight past it -- the New story "Write
  draft" box (`writeStoryFromInput` -> `writeStoryForAuthenticatedEditor`),
  Retry on a failed draft (`retryStoryJob`), and Add lead with "then: draft"
  (the editor dialog injects `commitStoryDraftForAuthenticatedEditor`) -- and on
  a fresh install each queued model work against the shipped fallback town.
  Gating each caller is how this rots again: the next caller forgets.

  So the refusal lives here, in the one function every one of those paths
  reaches. It is the same `paperSetUpRefusal` the rest of the desk uses (`ONE
  CHECK, ONE PLACE`, paper-settings.ts) and it returns the same sentence, as a
  RESULT rather than a throw: every function in this file already reports a
  refusal by returning `{ ok: false, error }`, and `job-progress.ts`,
  `editor-dialog-actions.server.ts` and the desk's forms all read it that way.
  Nothing is enqueued, no rate unit is charged and no provider is probed before
  this line.
*/
async function paperSetupRefusalFor(context: AuthenticatedEditorContext, action: string, override?: readonly string[],
) {
  const refusal = await paperSetupWarning(context, override, action);
  if (refusal === null) return null;
  /*
    The same fields the other refusals beside it carry, so a caller that reads
    `detail`/`retryable` off `ok: false` (desk.scan.tsx) needs no special case.
    `retryable: true` is honest: press it again once setup is finished.
  */
  return {
    ...refusal,
    detail: "",
    retryable: true,
    // Present-and-undefined so the union keeps the shape every caller narrows
    // against (model-request-commit.test.ts reads `kind`/`jobId` off these).
    kind: undefined,
    modelChoice: undefined,
    jobId: undefined,
    pending: undefined,
  };
}

function commitWarning(warning: EditorWarningResult, kind?: "model-conflict", modelChoice?: ReturnType<typeof effectiveStoryModelChoice>, jobId?: number,
) {
  return { ...warning, kind, modelChoice, jobId, pending: undefined, detail: "", retryable: true };
}

async function resolveTechnicalPreflight(
  requested: StoryModelChoice,
  newsroomId: number,
  probe: typeof probeProvider,
  allowExplicitFailover = true,
  acknowledgedUnavailable = false,
  requestedLabel = modelChoiceLabel(requested),
) {
  const first = await probe(requested, newsroomId);
  if (first.ok) return { probe: first, switchReceipt: null };
  // An explicit pick must pass its own readiness check. Only a run already
  // admitted on that provider may fail over after a technical runtime failure.
  if (requested !== "auto" && !allowExplicitFailover) return { probe: first, switchReceipt: null };
  const plan = await planAutomaticFailover({
    source: requested === "auto" ? "auto" : "editor",
    current: requested,
    allowExplicitLocalFailover: acknowledgedUnavailable,
    error: acknowledgedUnavailable ? `${first.error} ${requestedLabel} is unavailable.` : first.error,
    probe: (choice) => probe(choice, newsroomId),
  });
  if (!plan) return { probe: first, switchReceipt: null };
  const resolved = await probe(plan.next, newsroomId);
  if (!resolved.ok) return { probe: first, switchReceipt: null };
  const previousLabel = requestedLabel;
  return {
    probe: resolved,
    switchReceipt: {
      requested,
      resolved: plan.next,
      reason: plan.reason,
      note: acknowledgedUnavailable ? `${previousLabel}: ${readinessFailureMessage(requested, previousLabel, first.error)} -> ${plan.label}` : failoverNoteSentence(plan.label, previousLabel, plan.reason),
      stage: `Switched to ${plan.label}: ${failoverReasonPhrase(previousLabel, plan.reason)}`,
    },
  };
}

export type AuthenticatedEditorContext = {
  userId: string;
  newsroomId: number;
};

async function prepareStoryWriter(
  context: AuthenticatedEditorContext,
  modelChoice: StoryModelChoice,
  override: string[] | undefined,
  sql: Awaited<ReturnType<typeof getSql>>,
  deps: StoryDraftCommitDeps,
  target: { kind: "lead" | "newsroom"; id: number },
  order = storyLadder(),
) {
  // Identity is public metadata; retain it even when the saved key is unreadable.
  let customModelLabel: string | undefined;
  if (modelChoice.startsWith("custom:")) {
    const { ensureCustomAiConnectionsSchema, currentProviderModelId } = await import("./custom-ai-connections.server.ts");
    await ensureCustomAiConnectionsSchema();
    const [connection] = await sql<{ name: string; base_url: string; model_id: string | null }>`
      select name,base_url,model_id from custom_ai_connections
      where id=${modelChoice.slice(7)} and newsroom_id=${context.newsroomId}
    `;
    if (connection) customModelLabel = modelChoiceLabel(modelChoice, "story", { name: connection.name, modelId: connection.model_id && currentProviderModelId(connection.base_url, connection.model_id),
      });
  }
  const requestedLabel = customModelLabel ?? modelChoiceLabel(modelChoice);
  const scopedProbe: typeof probeProvider = deps.probeProvider ?? ((choice, newsroomId) => probeProvider(choice, newsroomId, undefined, "story", undefined, order));
  let preflight = await resolveTechnicalPreflight(modelChoice, context.newsroomId, scopedProbe, false, false, requestedLabel,
  );
  if (!preflight.probe.ok && modelChoice !== "auto") {
    const reason = readinessFailureMessage(modelChoice, requestedLabel, preflight.probe.error);
    const warning = await editorWarning(context, override, "writer-not-ready", writerReadinessWarning(reason), target,
    );
    if (warning) return commitWarning(warning);
    preflight = await resolveTechnicalPreflight(modelChoice, context.newsroomId, scopedProbe, true, true, requestedLabel,
    );
  }
  const providerProbe = preflight.probe;
  const ready = scanPreflight(providerProbe, modelChoice);
  if (!ready.ok) {
    return {
      ok: false as const,
      kind: ready.kind,
      error: ready.guidance,
      detail: ready.detail,
      retryable: ready.retryable,
    };
  }

  const effectiveChoice = providerProbe.ok ? providerProbe.choice : modelChoice;
  if (effectiveChoice === "local-model" && (!providerProbe.ok || !providerProbe.localModel)) {
    return {
      ok: false as const,
      kind: "not-ready" as const,
      error: "The selected local model could not be pinned to its exact server and model before enqueueing.",
      detail: "Refresh the Local model list and try again. No draft job was started.",
      retryable: true,
    };
  }
  return { ok: true as const, preflight, customModelLabel, effectiveChoice };
}

/** Claude picker choices that may run the meeting writer, but are untested for it. */
const MEETING_WRITER_CLAUDE_CHOICES = new Set([
  "claude-fable",
  "claude-sonnet",
  "claude-haiku",
  "claude-frontier",
]);

export type StoryDraftCommitDeps = {
  /** Trusted server preflight for a composite file-and-draft action. */
  ratePreflight?: boolean;
  /** Trusted composite-call admission, never supplied by a client. */
  writerPreflight?: Extract<Awaited<ReturnType<typeof prepareStoryWriter>>, { ok: true }>;
  probeProvider?: typeof probeProvider;
  getSql?: typeof getSql;
  assertRate?: typeof assertRate;
  enqueueJob?: typeof enqueueJob;
  findOpenJob?: typeof findOpenJob;
};

/**
 * The Story commit boundary after deskMiddleware has authenticated the caller.
 * Provider readiness is intentionally checked before rate accounting or enqueue.
 */
export async function commitStoryDraftForAuthenticatedEditor(
  input: {
    context: AuthenticatedEditorContext;
    override?: string[];
    leadId: number;
    modelChoice: StoryModelChoice;
    modelChoiceExplicit?: boolean;
    modelEffort?: ModelEffort | null;
    researchScope?: "public" | "supplied";
    meetingArtifactId?: number;
    /**
     * Rewrite from ledger: the queued draft job reuses the ledger already stored
     * for this lead instead of reading the tape again. Carried in the job's
     * `result_json` -- the only free-form column `desk_jobs` has -- so the worker
     * reads it when the job runs, not now.
     */
    reuseLedger?: boolean;
  },
  deps: StoryDraftCommitDeps = {},
) {
  const refusal = await paperSetupRefusalFor(input.context, "draft this story", input.override);
  if (refusal) return refusal;
  /*
    MS-WIRE W4: what the editor actually picked, before the saved assignment
    rewrites it. "Automatic" is a pick in its own right -- and for the meeting
    writer Automatic means DeepSeek v4.1 Flash 1214 (D202), whatever the
    general Story assignment says.
  */
  const requestedChoice = input.modelChoice;
  const assignment = await resolveRequestedJobModel(
    input.context.newsroomId,
    "story-draft",
    input.modelChoice,
    input.modelEffort,
    input.modelChoiceExplicit,
  );
  input = {
    ...input,
    modelChoice: assignment.providerId as typeof input.modelChoice,
    modelEffort: assignment.effort,
  };
  const sql = await (deps.getSql ?? getSql)();
  const leads = await sql<{
    id: number; status: string; notes_json?: string; meeting_video_id: string | null;
    meeting_artifact_id: number | null; meeting_lead_purpose: string | null;
  }>`
    select id, status, to_jsonb(leads)->>'notes_json' as notes_json,
           meeting_video_id,meeting_artifact_id,meeting_lead_purpose from leads
    where id = ${input.leadId} and newsroom_id = ${input.context.newsroomId}
    limit 1
  `;
  if (!leads[0]) return { ok: false as const, error: "Lead not found" };
  if (leads[0].status === "killed") {
    const warning = await editorWarning(input.context, input.override, "lead-killed-draft", "This lead was killed. Drafting it will put it back on the desk.", { kind: "lead", id: input.leadId },
    );
    if (warning) return commitWarning(warning);
  }

  let meetingArtifactId: number | null = null;
  let meetingVideoId: string | null = null;
  if (leads[0].meeting_lead_purpose === "transcript-story" && leads[0].meeting_video_id) {
    const choices = await loadMeetingTranscriptChoices(sql, input.context.newsroomId, leads[0].meeting_video_id,
    );
    const requestedArtifactId = input.meetingArtifactId ?? defaultMeetingTranscriptArtifactId(choices)
      ?? (leads[0].meeting_artifact_id == null ? null : Number(leads[0].meeting_artifact_id));
    if (requestedArtifactId != null && !choices.some((choice) => choice.artifactId === requestedArtifactId)) {
      const [artifact] = await sql<{ id: number; video_id: string ;
      }>`select id,video_id from meeting_transcript_artifacts where id=${requestedArtifactId} and newsroom_id=${input.context.newsroomId} and artifact_type='transcript'`;
      if (!artifact) return { ok: false as const, error: "That transcript is not in this newsroom." };
      const warning = await editorWarning(input.context, input.override, "transcript-selection-mismatch", meetingTranscriptSelectionRefused, { kind: "lead", id: input.leadId },
      );
      if (warning) return commitWarning(warning);
      meetingVideoId = artifact.video_id;
    }
    meetingArtifactId = requestedArtifactId;
  } else if (input.meetingArtifactId != null) {
    const [artifact] = await sql<{ id: number; video_id: string ;
    }>`select id,video_id from meeting_transcript_artifacts where id=${input.meetingArtifactId} and newsroom_id=${input.context.newsroomId} and artifact_type='transcript'`;
    if (!artifact) return { ok: false as const, error: "That transcript is not in this newsroom." };
    const warning = await editorWarning(input.context, input.override, "transcript-selection-mismatch", noMeetingTranscriptToChoose, { kind: "lead", id: input.leadId },
    );
    if (warning) return commitWarning(warning);
    meetingArtifactId = input.meetingArtifactId;
    meetingVideoId = artifact.video_id;
  }

  /*
    MS-WIRE W4 (D202, Scott B1): WHICH MODEL MAY RUN THE MEETING WRITER.

    A whole-meeting lead is drafted by the report-local-news skill run as an
    agent with tools. Two things follow, and both are told to the editor BEFORE
    anything is queued:

      - a Claude pick is a tool-using CLI agent but has not been tested for
        this writer, so it warns and, on "Run anyway", runs on that CLI model;
      - Codex, Gemini, Local model and a custom connection cannot drive the
        writer at all, so they warn and, on "Run anyway", the run uses DeepSeek
        v4.1 Flash 1214 -- the tested model -- and both the job's failover note
        and the run stats say so.

    Automatic and DeepSeek itself are the tested path and warn about nothing.
    This is a WARNING, never a wall: an editor who reads it can go ahead.
  */
  const editorialAssignment = parseNotes(leads[0].notes_json).editorialAssignment?.text ?? null;
  const wholeMeetingLead = usesWholeMeetingWriter({
    hasMeetingMaterial: Boolean(
      leads[0].meeting_lead_purpose === "transcript-story" && leads[0].meeting_video_id,
    ),
    editorialAssignment,
  });
  let writerRedirect: { requested: StoryModelChoice; automatic?: boolean } | null = null;
  if (wholeMeetingLead) {
    // Automatic IS the tested path for this writer: it means DeepSeek here.
    const writerTarget = requestedChoice === "auto" ? "deepseek-flash" : requestedChoice;
    if (MEETING_WRITER_CLAUDE_CHOICES.has(writerTarget)) {
      const warning = await editorWarning(
        input.context,
        input.override,
        "meeting-writer-model-unproven",
        "This model has not been tested with the meeting writer yet. DeepSeek v4.1 Flash 1214 has.",
        { kind: "lead", id: input.leadId },
      );
      if (warning) return commitWarning(warning);
    } else if (writerTarget !== "deepseek-flash") {
      const warning = await editorWarning(
        input.context,
        input.override,
        "meeting-writer-model-unproven",
        "This model cannot run the meeting writer, which needs a tool-using agent. Run anyway uses DeepSeek v4.1 Flash 1214.",
        { kind: "lead", id: input.leadId },
      );
      if (warning) return commitWarning(warning);
      // The editor read the sentence and pressed "Run anyway": the run uses
      // the tested model, and `writerRedirect` keeps the pick for the receipt.
      writerRedirect = { requested: writerTarget };
      input = { ...input, modelChoice: "deepseek-flash", modelEffort: null };
    } else if (input.modelChoice !== "deepseek-flash") {
      /*
        Automatic reached some other rung (a saved Story assignment) -- e.g.
        Codex. The editor picked nothing wrong, so there is no warning to
        read; the run still uses the tested model, and the job records it.
      */
      writerRedirect = { requested: requestedChoice, automatic: true };
      input = { ...input, modelChoice: "deepseek-flash", modelEffort: null };
    }
  }

  const researchScope = input.researchScope ?? parseNotes(leads[0].notes_json).researchScope ?? "public";
  const writer = deps.writerPreflight ?? (await prepareStoryWriter(
    input.context, input.modelChoice, input.override, sql, deps, { kind: "lead", id: input.leadId ,
    }, isMeetingStoryLead(leads[0]) ? automaticLadder() : undefined));
  if (!writer.ok) return writer;
  const { preflight, customModelLabel, effectiveChoice } = writer;
  const providerProbe = preflight.probe;
  // Validate the admitted result at the enqueue boundary without probing again.
  const ready = scanPreflight(providerProbe, input.modelChoice);
  if (!ready.ok) return {
    ok: false as const, kind: ready.kind, error: ready.guidance,
    detail: ready.detail, retryable: ready.retryable,
  };
  const effectiveEffort = recordedModelEffort(effectiveChoice, input.modelEffort, providerProbe.ok ? providerProbe.localModel?.id : undefined);
  const open = await (deps.findOpenJob ?? findOpenJob)({
    newsroomId: input.context.newsroomId,
    kind: "draft",
    subjectId: input.leadId,
  });
  if (open) {
    const persistedChoice = effectiveStoryModelChoice(open.model_choice);
    let restart = false;
    if (persistedChoice !== effectiveChoice || (open.research_scope ?? "public") !== researchScope) {
      const warning = await editorWarning(input.context, input.override, "model-change-running", `This lead is already drafting with ${modelChoiceLabel(persistedChoice)}. Stop and restart with ${modelChoiceLabel(effectiveChoice)}.`, { kind: "job", id: open.id },
      );
      if (warning) return commitWarning(warning, "model-conflict", persistedChoice, open.id);
      restart = true;
    }
    if (meetingArtifactId != null) {
      let openArtifactId: number | null = null;
      try { openArtifactId = JSON.parse(open.result_json || "{}").meetingArtifactId ?? null; } catch { /* older receipt */ }
      if (openArtifactId !== meetingArtifactId) {
        const warning = await editorWarning(input.context, input.override, "transcript-run-conflict", meetingTranscriptRunConflict, { kind: "job", id: open.id },
        );
        if (warning) return commitWarning(warning);
        restart = true;
      }
    }
    if (!restart) return { ok: true as const, pending: true as const, jobId: open.id, modelChoice: persistedChoice ,
      };
  }
  if (deps.assertRate) await deps.assertRate(input.context.userId, "draft", input.context.newsroomId);
  else if (!deps.ratePreflight) {
    const rate = await checkRate(input.context.userId, "draft", input.context.newsroomId, input.override, { record: false },
    );
    if (rate) return commitWarning(rate);
  }
  if (open) await requestJobCancel(open.id);
  const job = await (deps.enqueueJob ?? enqueueJob)({
    userId: input.context.userId,
    newsroomId: input.context.newsroomId,
    kind: "draft",
    subjectId: input.leadId,
    modelChoice: effectiveChoice,
    researchScope,
    modelChoiceSource: input.modelChoice === "auto" ? "auto" : "editor",
    resultJson: JSON.stringify({
      ...initialModelRuntimeReceipt({
        // MS-WIRE W4: the receipt names the model the editor PICKED even when
        // the meeting writer runs on DeepSeek instead (see `writerRedirect`).
        requestedRuntime: writerRedirect?.requested ?? input.modelChoice,
        requestedEffort: recordedModelEffort(input.modelChoice, input.modelEffort, providerProbe.ok ? providerProbe.localModel?.id : undefined),
        actualRuntime: effectiveChoice,
        actualEffort: effectiveEffort,
        localModel: providerProbe.ok ? providerProbe.localModel : undefined,
        skippedRungs: providerProbe.skippedRungs,
        preflightFailover: preflight.switchReceipt,
      }),
      ...(customModelLabel ? { requestedCustomModelLabel: customModelLabel, ...(effectiveChoice === input.modelChoice ? { customModelLabel } : {}) ,
          } : {}),
      ...(leads[0].status === "killed" ? { allowKilledLead: true } : {}),
      ...(meetingVideoId ? { meetingVideoId } : {}),
      ...(input.reuseLedger ? { reuseLedger: true } : {}),
      ...(meetingArtifactId != null ? { meetingArtifactId } : {}),
    }),
  });
  if (!deps.assertRate) await recordDeskRun(input.context.userId, "draft", input.context.newsroomId);
  if (preflight.switchReceipt) {
    await setJobStage(job.id, preflight.switchReceipt.stage);
    await setJobFailoverNote(job.id, preflight.switchReceipt.note);
  }
  /*
    MS-WIRE W4: a pick that cannot run the meeting writer leaves a durable
    record, not just a dialog the editor clicked past. The stage line is what
    the card shows while the run works; the failover note is what the Done card
    keeps saying afterwards.
  */
  if (writerRedirect) {
    const sentence = writerRedirect.automatic
      ? "Meeting writer: Automatic uses DeepSeek v4.1 Flash 1214 here."
      : `Meeting writer: ${modelChoiceLabel(writerRedirect.requested)} cannot run it, so this run uses DeepSeek v4.1 Flash 1214.`;
    await setJobStage(job.id, sentence);
    await setJobFailoverNote(job.id, sentence);
  }
  const persistedChoice = effectiveStoryModelChoice(job.model_choice);
  if (persistedChoice !== effectiveChoice || (job.research_scope ?? "public") !== researchScope) {
    return {
      ok: false as const,
      kind: "model-conflict" as const,
      error: `This lead is already drafting with ${modelChoiceLabel(persistedChoice)}. Open it to watch that run finish before changing the model or drafting scope.`,
      modelChoice: persistedChoice,
      jobId: job.id,
    };
  }
  return {
    ok: true as const,
    pending: true as const,
    jobId: job.id,
    modelChoice: persistedChoice,
  };
}

export type ScanCommitDeps = {
  probeProvider?: typeof probeProvider;
  getSql?: typeof getSql;
  assertRate?: typeof assertRate;
  enqueueJob?: typeof enqueueJob;
  findOpenJob?: typeof findOpenJob;
  kickJobs?: typeof kickJobs;
};

/**
 * The Scan commit boundary after deskMiddleware has authenticated the caller.
 * Same shape as `commitStoryDraftForAuthenticatedEditor`: readiness is
 * checked before a scan_runs row, rate accounting, or a job exist. A scan
 * already open for this newsroom on a different model reports the same
 * `model-conflict` guidance Story gives for a lead already drafting.
 */
export async function commitScanForAuthenticatedEditor(
  input: {
    context: AuthenticatedEditorContext;
    override?: string[];
    modelChoice: StoryModelChoice;
    modelChoiceExplicit?: boolean;
    modelEffort?: ModelEffort | null;
    sectionKey?: string;
    daily?: boolean;
    /** P0-1: explicit accepted source IDs for a Custom scan. */
    customSourceIds?: number[];
    /** P0-2: saved pack to resolve at run time instead of a fixed ID list. */
    packId?: number;
  },
  deps: ScanCommitDeps = {},
) {
  const refusal = await paperSetupRefusalFor(input.context, "start the scan", input.override);
  if (refusal) return refusal;
  const assignment = await resolveRequestedJobModel(
    input.context.newsroomId,
    "scan",
    input.modelChoice,
    input.modelEffort,
    input.modelChoiceExplicit,
  );
  input = {
    ...input,
    modelChoice: assignment.providerId as typeof input.modelChoice,
    modelEffort: assignment.effort,
  };
  const scopedProbe: typeof probeProvider = deps.probeProvider ?? ((choice, newsroomId) => probeProvider(choice, newsroomId, undefined, "scan"));
  const preflight = await resolveTechnicalPreflight(input.modelChoice, input.context.newsroomId, scopedProbe,
  );
  const providerProbe = preflight.probe;
  const ready = scanPreflight(providerProbe, input.modelChoice);
  if (!ready.ok) {
    return {
      ok: false as const,
      kind: ready.kind,
      error: ready.guidance,
      detail: ready.detail,
      retryable: ready.retryable,
    };
  }

  const effectiveChoice = providerProbe.ok ? providerProbe.choice : input.modelChoice;
  if (effectiveChoice === "local-model" && (!providerProbe.ok || !providerProbe.localModel)) {
    return {
      ok: false as const,
      kind: "not-ready" as const,
      error: "The selected local model could not be pinned to its exact server and model before enqueueing.",
      detail: "Refresh the Local model list and try again. No scan job was started.",
      retryable: true,
    };
  }
  const effectiveEffort = recordedModelEffort(effectiveChoice, input.modelEffort, providerProbe.ok ? providerProbe.localModel?.id : undefined);
  let sectionSnapshot;
  try {sectionSnapshot=await sectionScanSnapshot(input.context.newsroomId,input.sectionKey);}
  catch(error) {return {ok:false as const,error:error instanceof Error?error.message:"Invalid section.",detail:"Open Paper setup to review the section and its assigned sources.",retryable:true,
    };}
  /*
    P0-1/P0-2: a Custom scan persists the exact accepted source set BEFORE any
    fetch begins. A pack is resolved to its CURRENT accepted membership here,
    so running a pack always uses today's accepted sources and later editing a
    pack never changes a run that already started. Custom scope is mutually
    exclusive with a section scope.
  */
  let customSnapshot: import("./section-types.ts").CustomScanSnapshot | null = null;
  if (input.customSourceIds || input.packId) {
    const { resolveCustomScanSnapshot } = await import("./scan-source-packs.server.ts");
    try {
      customSnapshot = await resolveCustomScanSnapshot({
        newsroomId: input.context.newsroomId,
        sourceIds: input.customSourceIds,
        packId: input.packId,
      });
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : "Those sources could not be selected.",
        detail: "Review the Custom sources selection and try again.",
        retryable: true,
      };
    }
    if (sectionSnapshot) {
      return {
        ok: false as const,
        error: "Choose either a section scan or a custom source set, not both.",
        retryable: true,
      };
    }
  }
  if (input.daily && (customSnapshot || sectionSnapshot))
    return { ok: false as const, error: "Choose the daily scan or a separate source scope.", retryable: true ,
    };
  const scopeSnapshot = customSnapshot ?? sectionSnapshot;
  await ensureSectionsSchema();
  const open = await (deps.findOpenJob ?? findOpenJob)({
    newsroomId: input.context.newsroomId,
    kind: "scan",
  });
  if (open) {
    const scanSql=await (deps.getSql??getSql)();
    const [existing]=await scanSql<{section_snapshot:string|null;policy_snapshot:string|null;
    }>`select section_snapshot,policy_snapshot from scan_runs where id=${open.subject_id} and newsroom_id=${input.context.newsroomId}`;
    const existingKey=existing?.section_snapshot?(JSON.parse(existing.section_snapshot).key??null):null;
    if(Boolean(existing?.policy_snapshot && JSON.parse(existing.policy_snapshot).daily)!==Boolean(input.daily) || existingKey!==(sectionSnapshot?.key??null)) return {ok:false as const,error:"A scan with a different section scope or daily source policy is already running. Wait for it to finish before starting this scan.",detail:"Open the current scan below.",retryable:true,
      };
    const persistedChoice = effectiveStoryModelChoice(open.model_choice);
    if (persistedChoice !== effectiveChoice) {
      const warning = await editorWarning(input.context, input.override, "model-change-running", `A scan is already running with ${modelChoiceLabel(persistedChoice)}. Stop and restart with ${modelChoiceLabel(effectiveChoice)}.`, { kind: "job", id: open.id },
      );
      if (warning) return commitWarning(warning, "model-conflict", persistedChoice, open.id);
    } else {
      (deps.kickJobs ?? kickJobs)();
      return { ok: true as const, pending: true as const, jobId: open.id, modelChoice: persistedChoice ,
      };
    }
  }

  const sql = await (deps.getSql ?? getSql)();
  let dailyPlan;
  if (input.daily) {
    const { dailyScanPlan } = await import("./daily-scan-plan.server.ts");
    try { dailyPlan = await dailyScanPlan(sql, input.context.newsroomId, undefined, true); }
    catch (error) { return { ok: false as const, error: error instanceof Error ? error.message : "The daily scan could not be planned.", retryable: true ,
      }; }
  }
  if (deps.assertRate) await deps.assertRate(input.context.userId, "scan", input.context.newsroomId);
  else {
    const rate = await checkRate(input.context.userId, "scan", input.context.newsroomId, input.override, { record: false },
    );
    if (rate) return commitWarning(rate);
  }
  if (open) {
      await requestJobCancel(open.id);
      const runSql = await (deps.getSql ?? getSql)();
      await runSql`update scan_runs set finished_at=now(),error='Stopped for an editor model restart.' where id=${open.subject_id} and newsroom_id=${input.context.newsroomId} and finished_at is null`;
  }
  const runRows = await sql<{ id: number }>`
    insert into scan_runs (user_id, newsroom_id, section_snapshot, source_snapshot, policy_snapshot, source_coverage)
    values (${input.context.userId}, ${input.context.newsroomId}, ${scopeSnapshot ? JSON.stringify(scopeSnapshot) : null},
      ${dailyPlan ? JSON.stringify(dailyPlan.prioritySources) : null}, ${dailyPlan ? JSON.stringify(dailyPlan.policy) : null},
      ${JSON.stringify(dailyPlan?.coverage ?? [])}::jsonb) returning id
  `;
  const runId = runRows[0]!.id;
  const job = await (deps.enqueueJob ?? enqueueJob)({
    userId: input.context.userId,
    newsroomId: input.context.newsroomId,
    kind: "scan",
    subjectId: runId,
    modelChoice: effectiveChoice,
    modelChoiceSource: input.modelChoice === "auto" ? "auto" : "editor",
    resultJson: JSON.stringify(initialModelRuntimeReceipt({
      requestedRuntime: input.modelChoice,
      requestedEffort: recordedModelEffort(input.modelChoice, input.modelEffort, providerProbe.ok ? providerProbe.localModel?.id : undefined),
      actualRuntime: effectiveChoice,
      actualEffort: effectiveEffort,
      localModel: providerProbe.ok ? providerProbe.localModel : undefined,
      skippedRungs: providerProbe.skippedRungs,
      preflightFailover: preflight.switchReceipt,
    }),
    ),
  });
  if (!deps.assertRate) await recordDeskRun(input.context.userId, "scan", input.context.newsroomId);
  if (preflight.switchReceipt) {
    await setJobStage(job.id, preflight.switchReceipt.stage);
    await setJobFailoverNote(job.id, preflight.switchReceipt.note);
  }
  if (job.subject_id !== runId) {
    await sql`update scan_runs set finished_at=now(),error='Another scan was queued first. This request did not run.' where id=${runId} and newsroom_id=${input.context.newsroomId}`;
    const [existing]=await sql<{section_snapshot:string|null;policy_snapshot:string|null;
    }>`select section_snapshot,policy_snapshot from scan_runs where id=${job.subject_id} and newsroom_id=${input.context.newsroomId}`;
    const existingKey=existing?.section_snapshot?(JSON.parse(existing.section_snapshot).key??null):null;
    if(Boolean(existing?.policy_snapshot && JSON.parse(existing.policy_snapshot).daily)!==Boolean(input.daily) || existingKey!==(sectionSnapshot?.key??null)) return {ok:false as const,error:"A scan with a different section scope or daily source policy was queued first. Wait for it to finish before starting this scan.",detail:"Your requested section scan did not run.",retryable:true,
      };
  }
  const persistedChoice = effectiveStoryModelChoice(job.model_choice);
  if (persistedChoice !== effectiveChoice) {
    return {
      ok: false as const,
      kind: "model-conflict" as const,
      error: `A scan is already running with ${modelChoiceLabel(persistedChoice)}. Open the scan page to watch that run finish before choosing another model.`,
      modelChoice: persistedChoice,
      jobId: job.id,
    };
  }
  return {
    ok: true as const,
    pending: true as const,
    jobId: job.id,
    modelChoice: persistedChoice,
  };
}

export type OpinionCommitDeps = {
  checkReadiness?: typeof checkOpinionReadiness;
  ensureEditorialRequestSchema?: () => Promise<void>;
  getSql?: typeof getSql;
  assertRate?: typeof assertRate;
  enqueueJob?: typeof enqueueJob;
  findOpenJob?: typeof findOpenJob;
  audit?: typeof audit;
};

async function ensureEditorialRequestSchemaDefault() {
  const { ensureEditorialRequestSchema } = await import("./editorial.server.ts");
  await ensureEditorialRequestSchema();
}

/**
 * ACCESS EXCLUSIVE on `leads` when it runs, so once per database rather than
 * once per commit; see `paper-settings-read-lock.test.ts`.
 */
export async function ensureModelRequestLeadMemoSchema(): Promise<void> {
  const sql = await getSql();
  await ensureSchemaOnce(sql, "model-request-lead-memo-column", [
    "alter table leads add column if not exists notes_json text not null default '{}'",
  ]);
}

/**
 * The Opinion commit boundary after deskMiddleware has authenticated the caller.
 * A request row, rate entry, audit entry, or job may only exist after readiness.
 */
export async function commitOpinionForAuthenticatedEditor(
  input: {
    context: AuthenticatedEditorContext;
    override?: string[];
    subject: string;
    askedFor?: string;
    articleSlug?: string;
    documentIds?: string[];
    retryRequestId?: number;
    modelChoice: OpinionModelChoice;
    modelChoiceExplicit?: boolean;
    modelEffort?: ModelEffort | null;
    voiceMode?: "paper" | "neutral";
    researchScope?: "public" | "supplied";

  },
  deps: OpinionCommitDeps = {},
) {
  const refusal = await paperSetupRefusalFor(input.context, "start an editorial", input.override);
  if (refusal) return refusal;
  const assignment = await resolveRequestedJobModel(
    input.context.newsroomId,
    "opinion",
    input.modelChoice,
    input.modelEffort,
    input.modelChoiceExplicit,
  );
  input = {
    ...input,
    modelChoice: assignment.providerId as typeof input.modelChoice,
    modelEffort: assignment.effort,
  };
  /*
    A repeated document is a boundary, not a size the editor may step over: the
    same file cannot be attached twice.
  */
  if (new Set(input.documentIds ?? []).size !== (input.documentIds?.length ?? 0)) {
    return { ok: false as const, error: "Choose up to 20 different documents." };
  }
  const sourceText = String(input.subject ?? "").trim();
  const askedFor = String(input.askedFor ?? "").trim();

  const overrideKeys: string[] = [];
  if ((input.documentIds?.length ?? 0) > OPINION_DOCUMENT_WARN) {
    const warning = checkOverride(
      input,
      OPINION_OVERRIDE_KEYS.documentsOver20,
      `Opinion attaches up to ${OPINION_DOCUMENT_WARN} documents. Start with these anyway?`,
    );
    if (warning) return warning;
    overrideKeys.push(OPINION_OVERRIDE_KEYS.documentsOver20);
  }
  if (sourceText.length > OPINION_MATERIAL_WARN || askedFor.length > OPINION_MATERIAL_WARN) {
    const warning = checkOverride(
      input,
      OPINION_OVERRIDE_KEYS.materialOver20Million,
      "Opinion material is over 20 million characters. Start with it whole anyway?",
    );
    if (warning) return warning;
    overrideKeys.push(OPINION_OVERRIDE_KEYS.materialOver20Million);
  }
  if (sourceText.length < 6 && !input.documentIds?.length && !input.retryRequestId) {
    return { ok: false as const, error: "Give it a subject, a URL, or a sentence to work from." };
  }
  // Keep the card/list label compact without confusing it with the source.
  // The complete editor-authored material lives in source_text below.
  const subject = (sourceText.split(/\r?\n/).find((line) => line.trim())?.trim() || "Editorial from attached documents").slice(0, 400);

  const checkReadiness = deps.checkReadiness ?? checkOpinionReadiness;
  const readinessOptions = { requireVoice: input.voiceMode !== "neutral" };
  let readiness = await checkReadiness(input.modelChoice, {}, input.context.newsroomId, readinessOptions,
  );
  let opinionPreflight: null | { requested: string; resolved: string; reason: string; note: string; stage: string ;
  } = null;
  if (!readiness.ready) {
    const plan = await planAutomaticFailover({
      source: input.modelChoice === "auto" ? "auto" : "editor",
      current: input.modelChoice,
      error: readiness.why,
      ladder: opinionRunLadder(),
      probe: async (choice) => {
        const candidate = await checkReadiness(choice as OpinionModelChoice, {}, input.context.newsroomId, readinessOptions,
        );
        return candidate.ready
          ? { ok: true as const, choice: candidate.effectiveChoice, label: modelChoiceLabel(candidate.effectiveChoice) ,
            }
          : { ok: false as const, error: candidate.why };
      },
    });
    if (!plan) return { ok: false as const, error: readiness.why };
    readiness = await checkReadiness(plan.next as OpinionModelChoice, {}, input.context.newsroomId, readinessOptions,
    );
    if (!readiness.ready) return { ok: false as const, error: readiness.why };
    const previousLabel = modelChoiceLabel(input.modelChoice);
    opinionPreflight = {
      requested: input.modelChoice,
      resolved: readiness.effectiveChoice,
      reason: failoverReasonPhrase(previousLabel, plan.reason),
      note: failoverNoteSentence(modelChoiceLabel(readiness.effectiveChoice), previousLabel, plan.reason,
      ),
      stage: `Switched to ${modelChoiceLabel(readiness.effectiveChoice)}: ${failoverReasonPhrase(previousLabel, plan.reason)}`,
    };
  }
  const effectiveChoice = readiness.effectiveChoice;
  if (effectiveChoice === "local-model" && !readiness.localModel) {
    return {
      ok: false as const,
      error: "The selected local model could not be pinned to its exact server and model before enqueueing. Refresh the Local model list and try again.",
    };
  }
  const effectiveEffort = recordedModelEffort(effectiveChoice, input.modelEffort, readiness.localModel?.id);

  // OAuth is checked before schema setup or a database handle is requested.
  // A signed-out provider therefore cannot mutate even database metadata, let
  // alone spend rate budget, insert a request, write an audit row, or enqueue.
  await (deps.ensureEditorialRequestSchema ?? ensureEditorialRequestSchemaDefault)();
  const sql = await (deps.getSql ?? getSql)();
  if (input.retryRequestId) {
    const retryable = await sql.query(
      `select old.id from editorial_requests old
       where old.id=$1 and old.newsroom_id=$2 and old.user_id=$3
         and old.finished_at is not null and old.error is not null and old.draft_id is null
         and exists (select 1 from story_documents d where d.editorial_request_id=old.id
           and d.newsroom_id=old.newsroom_id and d.user_id=old.user_id)
       limit 1`,
      [input.retryRequestId, input.context.newsroomId, input.context.userId],
    );
    if (!retryable.length) {
      return { ok: false as const, error: "That failed request has no retained attachments to restore." ,
      };
    }
  }
  const pointers: { what: string; url?: string }[] = [];
  let ourStory: { headline: string; url: string; dek?: string } | undefined;
  let sourceKind = "paste";
  let sourceRef = "pasted into the Opinion desk";

  for (const match of sourceText.matchAll(/https?:\/\/\S+/g)) {
    try {
      pointers.push({ what: "pasted by the editor", url: assertHttpUrl(match[0]).toString() });
    } catch {
      /* not a usable URL */
    }
  }

  if (input.articleSlug) {
    const article = await sql<{ headline: string; dek: string; source_urls: string }>`
      select headline, dek, source_urls from articles
      where slug = ${input.articleSlug} and newsroom_id = ${input.context.newsroomId}
        and status = 'published'
      limit 1
    `;
    if (article[0]) {
      sourceKind = "article";
      sourceRef = input.articleSlug;
      ourStory = {
        headline: article[0].headline,
        dek: article[0].dek,
        url: siteUrl(`/articles/${input.articleSlug}`),
      };
      try {
        for (const url of JSON.parse(article[0].source_urls) as string[]) {
          pointers.push({ what: "cited by our story", url });
        }
      } catch {
        /* no usable source list */
      }
    }
  }

  await (deps.assertRate ?? assertRate)(input.context.userId, "editorial");

  const rows = await sql<{ id: number }>`
    insert into editorial_requests
      (user_id, newsroom_id, subject, source_text, source_kind, source_ref, asked_for,
       pointers_json, our_story_json, model_choice, voice_mode, research_scope)
    values (${input.context.userId}, ${input.context.newsroomId}, ${subject}, ${sourceText}, ${sourceKind},
            ${sourceRef}, ${askedFor},
            ${JSON.stringify(pointers)},
            ${ourStory ? JSON.stringify(ourStory) : null}, ${effectiveChoice}, ${input.voiceMode === "neutral" ? "neutral" : "paper"}, ${input.researchScope === "supplied" ? "supplied" : "public"})
    returning id
  `;
  const requestId = rows[0]!.id;
  const documentIds = [...(input.documentIds ?? [])];
  let generatedPasteId: string | undefined;
  if (sourceKind === "paste" && sourceText) {
    const { storeStoryDocument } = await import("./story-documents.server.ts");
    const pasted = await storeStoryDocument(input.context.newsroomId, input.context.userId,
      "Opinion desk pasted material.txt", "text/plain", new TextEncoder().encode(sourceText),
    );
    documentIds.push(pasted.id);
    generatedPasteId = pasted.id;
  }
  if (documentIds.length) {
    const { linkEditorialDocuments } = await import("./story-documents.server.ts");
    try {
      await linkEditorialDocuments(sql, input.context.newsroomId, input.context.userId, requestId, documentIds,
      );
    } catch (error) {
      if (generatedPasteId) await sql`delete from story_documents where id=${generatedPasteId} and newsroom_id=${input.context.newsroomId} and user_id=${input.context.userId} and lead_id is null and editorial_request_id is null`;
      await sql`delete from editorial_requests where id=${requestId} and newsroom_id=${input.context.newsroomId}`;
      return { ok: false as const, error: error instanceof Error ? error.message : "Documents could not be attached." ,
      };
    }
  }
  if (input.retryRequestId) {
    const moved = await sql.query(
      `update story_documents set editorial_request_id=$1 where editorial_request_id=$2
       and newsroom_id=$3 and user_id=$4 and exists (
         select 1 from editorial_requests old where old.id=$2 and old.newsroom_id=$3
           and old.user_id=$4 and old.finished_at is not null and old.error is not null and old.draft_id is null
       ) and not (
         filename = 'Opinion desk pasted material.txt' and mime = 'text/plain'
         and original = convert_to((select old.source_text from editorial_requests old where old.id=$2), 'UTF8')
       ) returning id`,
      [requestId, input.retryRequestId, input.context.newsroomId, input.context.userId],
    );
    if (!moved.length && !generatedPasteId) {
      await sql`delete from editorial_requests where id=${requestId} and newsroom_id=${input.context.newsroomId}`;
      return { ok: false as const, error: "The saved attachments could not be restored. Open the failed request and restore them again." ,
      };
    }
  }
  let job: Awaited<ReturnType<typeof enqueueJob>>;
  try {
    job = await (deps.enqueueJob ?? enqueueJob)({
      userId: input.context.userId,
      newsroomId: input.context.newsroomId,
      kind: "editorial",
      subjectId: requestId,
      modelChoice: effectiveChoice,
      resultJson: JSON.stringify(initialModelRuntimeReceipt({
        requestedRuntime: input.modelChoice,
        requestedEffort: recordedModelEffort(input.modelChoice, input.modelEffort, readiness.localModel?.id),
        actualRuntime: effectiveChoice,
        actualEffort: effectiveEffort,
        localModel: readiness.localModel,
        preflightFailover: opinionPreflight,
      }),
      ),
    });
    if (opinionPreflight) {
      await setJobStage(job.id, opinionPreflight.stage);
      await setJobFailoverNote(job.id, opinionPreflight.note);
    }
  } catch (error) {
    // If enqueue committed and only its return path failed, recover the real
    // open job rather than turning live work into an orphan. Otherwise leave
    // the request terminal and visible, never pretending it is still writing.
    const recovered = await (deps.findOpenJob ?? findOpenJob)({
      newsroomId: input.context.newsroomId,
      kind: "editorial",
      subjectId: requestId,
    }).catch(() => null);
    if (recovered) {
      job = recovered;
    } else {
      const detail = error instanceof Error ? error.message : String(error);
      const stored = `Editorial could not be queued: ${detail}`.slice(0, 800);
      await sql`
        update editorial_requests set error = ${stored}, finished_at = now()
        where id = ${requestId} and newsroom_id = ${input.context.newsroomId}
      `;
      return {
        ok: false as const,
        error: "That editorial could not be queued. Nothing is writing; try again.",
      };
    }
  }
  try {
    await (deps.audit ?? audit)(
      input.context.userId,
      "editorial",
      `request ${requestId} from ${sourceKind}`,
    );
  } catch (error) {
    // The job is already durable. Reporting the request as failed here would
    // invite a duplicate paid run, so audit is explicitly best-effort.
    console.error("[opinion] queued request but could not write audit event", error);
  }
  /*
    Audit item 21: only AFTER the request and its job are durable, one
    `override` audit row per accepted key, naming the limit stepped over and the
    request it was about. A warned-but-not-accepted call returned above.
  */
  if (overrideKeys.length) {
    try {
      await auditOverrides(
        { userId: input.context.userId, newsroomId: input.context.newsroomId },
        overrideKeys,
        { kind: "editorial", id: requestId },
      );
    } catch (error) {
      // Same stance as the audit above: durable work is not reported as failed.
      console.error("[opinion] queued request but could not write override audit event", error);
    }
  }
  return { ok: true as const, requestId, jobId: job.id, modelChoice: effectiveChoice };
}

export type WriteStoryCommitDeps = StoryDraftCommitDeps & {
  audit?: typeof audit;
  getSections?: typeof getSections;
};

/**
 * "Write a story" — the one-box path on the Desk landing page. Parses free
 * text into a lead (see `write-story.ts`), files it with the pasted text kept
 * as Reporting notes scratch so the draft reads it as evidence, then hands
 * off to `commitStoryDraftForAuthenticatedEditor` so a provider refusal comes
 * back structured and nothing is spent. A lead, its draft row and an audit
 * entry may only exist once the text has parsed into something fileable —
 * same ordering discipline as the other commit boundaries in this file.
 *
 * Deliberately last in the file: `scripts/model-preflight.test.mjs` slices
 * each `export async function` from its own marker to the NEXT one, and a
 * function placed ahead of `ScanCommitDeps` (which spells out `enqueueJob`
 * in its own type) would have that literal text folded into its slice and
 * get misread as an unguarded spender. This function never calls
 * `enqueueJob` itself -- it delegates to `commitStoryDraftForAuthenticatedEditor`,
 * which already carries its own preflight -- exactly the same shape
 * `draftLead` in desk.ts already has, and that tripwire correctly leaves
 * `draftLead` alone for the same reason.
 */
export async function writeStoryForAuthenticatedEditor(
  input: {
    context: AuthenticatedEditorContext;
    override?: string[];
    text: string;
    documentIds?: string[];
    researchScope?: "public" | "supplied";
    modelChoice?: string;
    modelChoiceExplicit?: boolean;
    modelEffort?: ModelEffort | null;
    sectionKey?: string;
  },
  deps: WriteStoryCommitDeps = {},
) {
  /*
    The gate comes FIRST, before the lead and its draft row are filed. The
    commit it delegates to refuses too, but by then a lead would already be on
    the Queue for a draft that can never start -- a dead row the editor never
    asked for. One refusal, one sentence, and nothing written.
  */
  const refusal = await paperSetupRefusalFor(input.context, "draft this story", input.override);
  if (refusal) return refusal;
  const assignment = await resolveRequestedJobModel(
    input.context.newsroomId,
    "story-draft",
    input.modelChoice,
    input.modelEffort,
    input.modelChoiceExplicit,
  );
  input = {
    ...input,
    modelChoice: assignment.providerId as typeof input.modelChoice,
    modelEffort: assignment.effort,
  };
  if ((input.documentIds?.length??0)>20 || new Set(input.documentIds??[]).size!==(input.documentIds?.length??0)) return {ok:false as const,error:"Choose up to 20 different documents."};
  if (input.text.length > 20_000_000) return {ok:false as const,error:"Pasted text exceeds 20 million characters. Attach it in separate volumes.",
    };
  /*
    The text is read against THIS newsroom's sections: `topicFromText` prefers
    their names and reporting briefs over its shipped vocabulary, and reports
    when the text named none of them (Unit P item 2). An explicit sectionKey --
    the editor choosing on the form -- overrides both and is never "unchosen".

    `readTopicSections` is the light reader: it answers with the newsroom's own
    rows and never installs the sections schema or seeds a newsroom, so a
    newsroom that cannot be read here costs nothing -- the shipped vocabulary
    decides rather than the write being refused. When the editor DID name a
    section, the same read is how it is validated, and there a failure IS a
    refusal, because filing under a section nobody checked is worse.
  */
  let sections: TopicSection[] | undefined;
  try {
    sections = deps.getSections
      ? (await deps.getSections(input.context.newsroomId)).sections
      : await readTopicSections(input.context.newsroomId);
  } catch {
    sections = undefined;
  }
  const parsed = parseWriteStoryInput(
    input.text || (input.documentIds?.length ? "Write a story from the attached documents." : ""),
    sections,
    true,
  );
  if (!parsed.ok) return { ok: false as const, error: parsed.error };
  const { headline: rawHeadline, why: rawWhy, urls, scratch, editorialAssignment } = parsed.value;
  /*
    The write-story prompt's own words. `headline` and `why` are parsed out of
    the editor's brief (or pasted text) and go into the lead AND the draft it
    seeds, both `text` columns, so a U+0000 in the brief fails both statements.
    `scratch` and `editorialAssignment` reach `notes_json` two lines below, and
    that column is read back through `::jsonb` by `meeting-activity.ts` -- so
    the notes object is walked with `sanitizeJsonLeaves` rather than trusted to
    `packNotes`, whose `JSON.stringify` would keep the byte as an escape.
  */
  const headline = storableText(rawHeadline);
  const why = storableText(rawWhy);
  if (headline.length < 8) {
    const warning = await editorWarning(input.context, input.override, "lead-short-headline", "This headline is shorter than 8 characters.", { kind: "newsroom", id: input.context.newsroomId },
    );
    if (warning) return commitWarning(warning);
  }
  let topic = parsed.value.topic;
  let topicUnchosen = parsed.value.topicUnchosen;
  if (input.sectionKey !== undefined) {
    try {
      if (typeof input.sectionKey !== "string" || !input.sectionKey.trim()) throw new Error("Choose an active reporting section.");
      if (!sections) throw new Error("Could not read this newsroom's sections. Reload and retry.");
      const key = resolvedSectionKey(sections, input.sectionKey);
      if (key !== input.sectionKey) throw new Error("Choose an active reporting section.");
      if (key === "about" || key === "opinion") {
        const warning = await editorWarning(input.context, input.override, "lead-publication-section", `This lead will be filed into ${key === "about" ? "About" : "Opinion"}.`, { kind: "newsroom", id: input.context.newsroomId },
        );
        if (warning) return { ...commitWarning(warning), leadId: undefined };
      }
      topic = key;
      topicUnchosen = false;
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "Could not validate the selected section. Reload sections and retry." ,
      };
    }
  }

  const sql = await (deps.getSql ?? getSql)();
  await ensureModelRequestLeadMemoSchema();
  if(input.documentIds?.length){
    const {ensureStoryDocuments}=await import("./story-documents.server.ts");await ensureStoryDocuments(sql);
    const available=await sql.query("select id from story_documents where id=any($1) and newsroom_id=$2 and user_id=$3 and lead_id is null and editorial_request_id is null and status='uploaded'",[input.documentIds,input.context.newsroomId,input.context.userId],
    );
    if(available.length!==input.documentIds.length)return {ok:false as const,error:"One of these uploads is incomplete or already attached. Select it again before writing.",
      };
  }
  if (!deps.assertRate) {
    const rate = await checkRate(input.context.userId, "draft", input.context.newsroomId, input.override, { record: false },
    );
    if (rate) return commitWarning(rate);
  }
  // A consent retry repeats this whole action. Admit the writer before filing
  // anything so waiting or cancelling cannot leave an empty story behind.
  const modelChoice = storyModelChoice(input.modelChoice);
  const writerPreflight = await prepareStoryWriter(
    input.context, modelChoice, input.override, sql, deps,
    { kind: "newsroom", id: input.context.newsroomId },
  );
  if (!writerPreflight.ok) return { ...writerPreflight, leadId: undefined };
  const notesJson = packNotes(sanitizeJsonLeaves({ ...appendScratch(parseNotes(null), scratch), editorialAssignment, suppliedUrls: urls, researchScope: input.researchScope === "supplied" ? "supplied" : "public" ,
    }),
  );
  const urlsJson = JSON.stringify(urls);
  const rows = await sql<{ id: number }>`
    insert into leads (user_id, newsroom_id, headline, why, topic, source_urls, evidence, newsworthiness, status, notes_json, topic_unchosen)
    values (
      ${input.context.userId}, ${input.context.newsroomId}, ${headline}, ${why}, ${storableText(topic)},
      ${urlsJson}, ${why.slice(0, 400)}, 0, 'new', ${notesJson}, ${topicUnchosen}
    )
    returning id
  `;
  const leadId = rows[0]?.id;
  if (!leadId) return { ok: false as const, error: "Could not file that lead." };
  /*
    Same reason `fileLead` writes both rows: `publishLead` reads the DRAFT's
    source_urls, not the lead's, so a story filed here without this row would
    print with no sources section at all.
  */
  await sql`
    insert into drafts (user_id, newsroom_id, lead_id, headline, dek, body, topic, source_urls)
    values (
      ${input.context.userId}, ${input.context.newsroomId}, ${leadId}, ${headline}, ${why.slice(0, 220)}, '', ${storableText(topic)}, ${urlsJson}
    )
  `;
  await (deps.audit ?? audit)(
    input.context.userId,
    "lead",
    `filed ${leadId}`,
    input.context.newsroomId,
  );

  const {linkStoryDocuments,storeStoryDocument}=await import("./story-documents.server.ts");
  const documentIds=[...(input.documentIds??[])];
  if(input.text.length>4000){
    const stored=await storeStoryDocument(input.context.newsroomId,input.context.userId,"Pasted source text.txt","text/plain",new TextEncoder().encode(input.text),
    );
    documentIds.push(stored.id);
  }
  if(urls.length){
    const links=await storeStoryDocument(input.context.newsroomId,input.context.userId,"Supplied source links.txt","application/x-townreporter-source-links",new TextEncoder().encode(urls.join("\n")),
    );
    documentIds.push(links.id);
  }
  await linkStoryDocuments(sql,input.context.newsroomId,input.context.userId,leadId,documentIds,
  );
  const commit = await commitStoryDraftForAuthenticatedEditor(
    { context: input.context, leadId, modelChoice, modelEffort: input.modelEffort, researchScope: input.researchScope, override: input.override ,
    },
    { ...deps, ratePreflight: true, writerPreflight },
  );
  return { ...commit, leadId };
}
