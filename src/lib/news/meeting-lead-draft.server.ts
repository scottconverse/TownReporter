import { withTransaction, type Sql } from "../db.ts";
import { saveDraftRefusalNote } from "./draft-refusal-note.server.ts";
import { commitStoryDraftForAuthenticatedEditor } from "./model-request-commit.server.ts";
import { isCityCouncilMeeting } from "./meeting-lead-score.ts";

/**
 * A City Council meeting drafts itself (Scott's order, Dec 4 2026).
 *
 * The press is the SAME boundary "Start story" presses
 * (`commitStoryDraftForAuthenticatedEditor`), with the same `auto` pick the
 * Draft button makes when nobody chose a model, so the meeting writer and the
 * paper's Automatic ladder decide exactly as they do for a human press. The
 * only difference is that nobody presses: the capture pass starts it after the
 * lead is committed and the lead was a City Council session.
 *
 * It NEVER publishes. The commit boundary only queues a `desk_jobs` draft; the
 * draft lands in Drafts like any other. A failure (no model, quota, a setup
 * refusal) is logged the way `auto-draft.server.ts` logs one -- a warning plus
 * the refusal note on the lead -- and the lead is left exactly as filed, so the
 * editor can still press Start story.
 */
export type MeetingLeadDraftInput = {
  newsroomId: number;
  userId: string;
  leadId: number;
  title: string;
};

export type MeetingLeadDraftDeps = {
  commitDraft: typeof commitStoryDraftForAuthenticatedEditor;
  noteRefusal: (newsroomId: number, leadId: number, refusal: { text: string; at: string } | null) => Promise<void>;
  now: () => Date;
};

async function noteDraftRefusal(
  newsroomId: number,
  leadId: number,
  refusal: { text: string; at: string } | null,
): Promise<void> {
  try {
    await withTransaction((tx) => saveDraftRefusalNote(tx, newsroomId, leadId, refusal));
  } catch (error) {
    console.warn("[desk] could not record the automatic meeting draft refusal on the lead's notes", error);
  }
}

export type MeetingLeadDraftOutcome = "started" | "skipped" | "refused" | "failed";

export async function startMeetingDraft(
  sql: Sql,
  input: MeetingLeadDraftInput,
  overrides: Partial<MeetingLeadDraftDeps> = {},
): Promise<MeetingLeadDraftOutcome> {
  if (!isCityCouncilMeeting(input.title)) return "skipped";
  const deps: MeetingLeadDraftDeps = {
    commitDraft: commitStoryDraftForAuthenticatedEditor,
    noteRefusal: noteDraftRefusal,
    now: () => new Date(),
    ...overrides,
  };

  /*
    A draft already exists (written or queued): do nothing. A revision of the
    same meeting re-files the same lead, and an editor's in-flight press must
    not be duplicated by the next capture.
  */
  const existing = await sql.query<{ id: number }>(
    `select 1 as id from drafts where lead_id=$1 and newsroom_id=$2 limit 1`,
    [input.leadId, input.newsroomId],
  );
  if (existing.length > 0) return "skipped";
  const pending = await sql.query<{ id: number }>(
    `select 1 as id from desk_jobs
      where newsroom_id=$1 and kind='draft' and subject_id=$2 and status in ('queued','running')
      limit 1`,
    [input.newsroomId, input.leadId],
  );
  if (pending.length > 0) return "skipped";

  let result: Awaited<ReturnType<typeof commitStoryDraftForAuthenticatedEditor>>;
  try {
    result = await deps.commitDraft({
      context: { userId: input.userId, newsroomId: input.newsroomId },
      leadId: input.leadId,
      // The Draft button's own pick when nobody chose: the paper decides.
      modelChoice: "auto",
      modelChoiceExplicit: false,
    });
  } catch (error) {
    console.warn(`[desk] automatic meeting draft for lead ${input.leadId} could not start`, error);
    return "failed";
  }
  if (result.ok) return "started";

  console.warn(
    `[desk] automatic meeting draft for lead ${input.leadId} was refused: ${result.error ?? "unknown reason"}`,
  );
  if ("kind" in result && result.kind) {
    await deps.noteRefusal(input.newsroomId, input.leadId, {
      text: result.error ?? "",
      at: deps.now().toISOString(),
    });
  }
  return "refused";
}
