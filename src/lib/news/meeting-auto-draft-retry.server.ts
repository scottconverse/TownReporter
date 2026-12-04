import type { Sql } from "../db.ts";
import { startMeetingDraft } from "./meeting-lead-draft.server.ts";
import { isCityCouncilMeeting } from "./meeting-lead-score.ts";

/**
 * A council meeting's automatic draft gets a second chance (Dec 4 2026).
 *
 * The capture path starts the draft once, right after a meeting is filed
 * (`startMeetingDraft`). On a freshly started server that one attempt can be
 * refused before the model probe has warmed up — "AI is not available. No model
 * is set up yet" — and the story is then lost until an editor presses Draft by
 * hand. Scott's order: a refusal like that must not lose the story.
 *
 * So this runs on the unattended clock's existing hourly tick (the same one
 * that folds and prunes `location_daily`). It looks for City Council
 * transcript-story leads that are still `new`, were filed or revised in the
 * last three days, have no draft and no queued/running draft job, and have
 * fewer than three automatic attempts. For each it makes ONE more automatic
 * attempt through the SAME `startMeetingDraft` boundary the capture path uses.
 *
 * Counting attempts: each attempt writes one `audit_events` row with action
 * `meeting-auto-draft`. No migration — the table already exists and the row
 * carries the outcome so an operator can see why a lead was retried.
 *
 * It NEVER publishes (the boundary only queues a draft job), and it only ever
 * considers `status = 'new'`, so a killed or held lead is never drafted.
 */

export const MEETING_AUTO_DRAFT_ACTION = "meeting-auto-draft";
export const MEETING_AUTO_DRAFT_MAX_ATTEMPTS = 3;
export const MEETING_AUTO_DRAFT_WINDOW_HOURS = 72;

export type MeetingAutoDraftTickDeps = {
  startDraft: typeof startMeetingDraft;
  now: () => Date;
};

export type MeetingAutoDraftTickResult = {
  considered: number;
  attempted: number;
  started: number;
  refused: number;
  failed: number;
  skipped: number;
};

type CandidateLead = {
  id: number;
  newsroom_id: number;
  user_id: string;
  headline: string;
  attempts: number;
};

export async function tickMeetingAutoDrafts(
  sql: Sql,
  overrides: Partial<MeetingAutoDraftTickDeps> = {},
): Promise<MeetingAutoDraftTickResult> {
  const deps: MeetingAutoDraftTickDeps = {
    startDraft: startMeetingDraft,
    now: () => new Date(),
    ...overrides,
  };
  const result: MeetingAutoDraftTickResult = {
    considered: 0,
    attempted: 0,
    started: 0,
    refused: 0,
    failed: 0,
    skipped: 0,
  };
  const since = new Date(deps.now().getTime() - MEETING_AUTO_DRAFT_WINDOW_HOURS * 60 * 60 * 1000);

  /*
    One query for every lead that qualifies. `attempts` is the count of prior
    `meeting-auto-draft` audits on this lead — the same rows this function
    writes — so no extra column or table is needed. A lead with a draft, or
    with a queued/running draft job, is already being handled and is skipped
    here; the check is repeated inside `startMeetingDraft`, which is the real
    guard.
  */
  const candidates = await sql.query<CandidateLead>(
    `select l.id, l.newsroom_id, l.user_id, l.headline,
       (select count(*)::int from audit_events a
          where a.action = $2 and a.newsroom_id = l.newsroom_id
            and a.subject_kind = 'lead' and a.subject_id = l.id) as attempts
     from leads l
     where l.meeting_lead_purpose = 'transcript-story'
       and l.meeting_video_id is not null
       and l.meeting_artifact_id is not null
       and l.status = 'new'
       and coalesce(l.edited_at, l.created_at) >= $1
       and not exists (
         select 1 from drafts d
          where d.lead_id = l.id and d.newsroom_id = l.newsroom_id)
       and not exists (
         select 1 from desk_jobs j
          where j.kind = 'draft' and j.subject_id = l.id
            and j.newsroom_id = l.newsroom_id and j.status in ('queued','running'))
     order by l.id`,
    [since.toISOString(), MEETING_AUTO_DRAFT_ACTION],
  );

  for (const lead of candidates) {
    // Only a City Council session drafts itself; a board or commission is not
    // this clock's business even if it was filed as a transcript story.
    if (!isCityCouncilMeeting(lead.headline)) continue;
    result.considered += 1;
    if (lead.attempts >= MEETING_AUTO_DRAFT_MAX_ATTEMPTS) {
      result.skipped += 1;
      continue;
    }

    let outcome: Awaited<ReturnType<typeof startMeetingDraft>>;
    try {
      outcome = await deps.startDraft(sql, {
        newsroomId: lead.newsroom_id,
        userId: lead.user_id,
        leadId: lead.id,
        title: lead.headline,
      });
    } catch (error) {
      outcome = "failed";
      console.warn(
        `[desk] automatic meeting draft retry for lead ${lead.id} threw`,
        error,
      );
    }
    result.attempted += 1;
    if (outcome === "started") {
      result.started += 1;
      console.log(
        `[desk] automatic meeting draft retry for lead ${lead.id} started a draft job`,
      );
    } else if (outcome === "refused") {
      result.refused += 1;
      console.warn(
        `[desk] automatic meeting draft retry for lead ${lead.id} was refused; it will be retried on the next hourly tick`,
      );
    } else if (outcome === "failed") {
      result.failed += 1;
      console.warn(
        `[desk] automatic meeting draft retry for lead ${lead.id} failed; it will be retried on the next hourly tick`,
      );
    } else {
      result.skipped += 1;
    }

    /*
      The attempt is recorded AFTER the boundary answers, so the row's detail
      carries what happened. It still counts toward the three-attempt cap even
      when the answer was "skipped" — a lead that keeps being skipped has
      something else handling it, and this clock should stop looking.
    */
    try {
      await sql.query(
        `insert into audit_events (user_id, action, detail, newsroom_id, subject_kind, subject_id)
         values ($1, $2, $3, $4, 'lead', $5)`,
        [
          lead.user_id,
          MEETING_AUTO_DRAFT_ACTION,
          JSON.stringify({ outcome, attempt: lead.attempts + 1 }),
          lead.newsroom_id,
          lead.id,
        ],
      );
    } catch (error) {
      console.warn(
        `[desk] could not record the automatic meeting draft attempt for lead ${lead.id}`,
        error,
      );
    }
  }

  return result;
}
