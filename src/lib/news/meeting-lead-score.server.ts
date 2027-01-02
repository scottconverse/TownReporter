import { throwIfJobAborted } from "./job-abort.ts";
import type { Sql } from "../db.ts";
import { grokChat, type EffectiveProviderChoice, type LocalModelOverride } from "./ai.ts";
import { chatWithOperatorBackup } from "./automatic-failover.ts";
import { readModelAssignments } from "./model-assignments-store.ts";
import { resolveJobModel, type ModelAssignmentRow } from "./model-assignments.ts";
import { resolveLocalModelChoice } from "./provider-settings.ts";
import { parseScore, scorePrompt } from "./editor-dialog-logic.ts";
import { scoreTotal, type ScoreParts } from "./lead-score.ts";
import { meetingScoreFloor, meetingScoreText, unscoredMeetingScore } from "./meeting-lead-score.ts";
import { storableText } from "./storable-text.ts";

/**
 * Score a captured meeting lead, in the same code path "Research and score it"
 * uses (./editor-dialog-logic.ts `scorePrompt` / `parseScore`, ./lead-score.ts
 * four parts), resolved for the `lead-score` job exactly as that dialog does.
 *
 * This runs AFTER the capture transaction commits, on the pool connection, so
 * a slow model cannot hold the meeting's revision lock and the lead row is
 * visible to it. A model that is not reachable is not an error: the lead still
 * gets a real score (`unscoredMeetingScore`), because 0 / NULL is what sent 34
 * of 40 meeting leads to the kill pile.
 */
export type MeetingLeadScoreInput = {
  newsroomId: number;
  leadId: number;
  title: string;
  meetingDate: string | null;
  items: { item: string; title: string }[];
  votes: { item: string; established: boolean; motion: string | null; tally: string | null; result: string | null }[];
};

export type MeetingLeadScoreDeps = {
  chat: typeof grokChat;
  readAssignments: (newsroomId?: number) => Promise<ModelAssignmentRow[]>;
  resolveLocalModel: (newsroomId: number) => Promise<LocalModelOverride | null>;
  now: () => Date;
};

function defaultDeps(): MeetingLeadScoreDeps {
  return {
    chat: grokChat,
    readAssignments: readModelAssignments,
    resolveLocalModel: async (newsroomId) => (await resolveLocalModelChoice(newsroomId, "scan")).override,
    now: () => new Date(),
  };
}

export type MeetingLeadScoreResult = {
  score: number;
  parts: ScoreParts;
  /** False when the score is the no-model answer rather than the model's. */
  scored: boolean;
};

export async function scoreMeetingLead(
  sql: Sql,
  input: MeetingLeadScoreInput,
  overrides: Partial<MeetingLeadScoreDeps> = {},
): Promise<MeetingLeadScoreResult> {
  const deps: MeetingLeadScoreDeps = { ...defaultDeps(), ...overrides };
  const now = deps.now();

  let parts: ScoreParts | null = null;
  let reason = "";
  try {
    const assignments = await deps.readAssignments(input.newsroomId).catch(() => []);
    const resolution = resolveJobModel({ jobKey: "lead-score", explicit: null, assignments, exactModel: null });
    const localModel = resolution.providerId === "local-model"
      ? (await deps.resolveLocalModel(input.newsroomId)) ?? undefined
      : undefined;
    const prompt = scorePrompt({
      headline: input.title,
      text: meetingScoreText(input),
    });
    const got = await chatWithOperatorBackup(deps.chat, prompt.system, prompt.user, 700, {
      choice: resolution.providerId as EffectiveProviderChoice,
      newsroomId: input.newsroomId,
      reasoningEffort: resolution.effort,
      localModel,
    });
    if (got.ok) {
      const parsed = parseScore(got.text);
      if (parsed?.parts) {
        parts = parsed.parts;
        reason = parsed.reason;
      }
    }
  } catch (error) {
    throwIfJobAborted();
    // A model failure is the no-model path, not a capture failure. The capture
    // run has already reported the lead; the desk will see why the parts say so.
    console.warn(`[desk] meeting lead ${input.leadId} could not be scored by a model`, error);
  }

  const scored = parts !== null;
  const finalParts = parts
    ? meetingScoreFloor({ parts, bodyName: input.title, meetingDate: input.meetingDate, now })
    : unscoredMeetingScore({ bodyName: input.title, meetingDate: input.meetingDate, now });

  await sql.query(
    `update leads set newsworthiness=$1, score_parts=$2, evidence=$3 where id=$4 and newsroom_id=$5`,
    [
      scoreTotal(finalParts),
      JSON.stringify(finalParts),
      scored ? storableText(reason) || null : null,
      input.leadId,
      input.newsroomId,
    ],
  );

  return { score: scoreTotal(finalParts), parts: finalParts, scored };
}
