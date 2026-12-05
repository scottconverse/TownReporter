import { runOncePerDatabase, type Sql } from "../db.ts";
import { meetingLeadCopy } from "./meeting-lead.ts";
import { unscoredMeetingScore } from "./meeting-lead-score.ts";
import { scoreTotal } from "./lead-score.ts";

/**
 * The one-time repair of meeting leads filed before 0.8.4.
 *
 * Since 0.8.4 a captured meeting lead is scored (./meeting-lead-score.server.ts)
 * and titled from the item the meeting actually covered (./meeting-lead.ts).
 * Leads filed earlier still carry `newsworthiness` 0, empty `score_parts`, and
 * the old picker's headline ("City Council …: item 2 ROLL CALL - PLEDGE OF
 * ALLEGIANCE"). The walk of Dec 5 2026 found six of them (1765, 1801, 1390,
 * 1326, 1090, 1033) still on the desk.
 *
 * This runs once at boot (`runOncePerDatabase`, the marker table
 * `ensureSchemaOnce` uses) and re-runs the SAME two pure decisions from the
 * stored capture:
 *
 *   - the score: `unscoredMeetingScore` + the council floor. It is the
 *     no-model branch on purpose -- a boot backfill must never call a model.
 *     It is still never 0 (every part is 2, and a City Council session inside
 *     its window is floored at impact 4 / immediacy 4).
 *   - the headline: `meetingLeadCopy` over the chunks and structured votes the
 *     capture already stored (`meeting_agenda_chunks`,
 *     `meeting_structured_votes`). When that data is not there the headline is
 *     left exactly as it is and the report counts the lead as "no capture".
 *
 * Only transcript-story leads in `new` or `held` with `newsworthiness` 0 and no
 * `killed_at` are read. Nothing is published, no lead status changes, and a
 * killed or published lead cannot match the WHERE clause.
 */

export type MeetingLeadBackfillReport = {
  /** False when the marker says this database has already been through it. */
  ran: boolean;
  /** Rows that matched the one condition and had their score rewritten. */
  scored: number;
  /** Rows whose headline and why were rewritten from the stored capture. */
  headlined: number;
  /** Rows with no stored chunks or votes; they were re-scored only. */
  noCaptureData: number;
};

type LeadRow = {
  id: number;
  newsroom_id: number;
  headline: string;
  meeting_video_id: string | null;
  notes_json: string | null;
};

type MeetingNotes = {
  meeting?: { title?: unknown; date?: unknown; videoId?: unknown };
};

function storedMeeting(notesJson: string | null): { title: string; date: string | null; videoId: string | null } {
  if (!notesJson) return { title: "", date: null, videoId: null };
  try {
    const parsed = JSON.parse(notesJson) as MeetingNotes;
    const meeting = parsed?.meeting ?? {};
    return {
      title: typeof meeting.title === "string" ? meeting.title : "",
      date: typeof meeting.date === "string" ? meeting.date : null,
      videoId: typeof meeting.videoId === "string" ? meeting.videoId : null,
    };
  } catch {
    return { title: "", date: null, videoId: null };
  }
}

export const MEETING_LEAD_BACKFILL_TASK = "meeting-lead-backfill-085";

/** The work itself, without the marker. Exported so a test can call it directly. */
export async function backfillMeetingLeads(
  sql: Sql,
  options: { now?: Date } = {},
): Promise<Omit<MeetingLeadBackfillReport, "ran">> {
  const now = options.now ?? new Date();
  const leads = await sql.query<LeadRow>(
    `select id, newsroom_id, headline, meeting_video_id, notes_json
       from leads
      where meeting_lead_purpose = 'transcript-story'
        and status in ('new', 'held')
        and newsworthiness = 0
        and killed_at is null`,
  );
  let scored = 0;
  let headlined = 0;
  let noCaptureData = 0;

  for (const lead of leads) {
    const meeting = storedMeeting(lead.notes_json);
    const title = meeting.title || lead.headline;
    const videoId = lead.meeting_video_id ?? meeting.videoId;
    const parts = unscoredMeetingScore({
      bodyName: title,
      meetingDate: meeting.date,
      now,
    });
    const newsworthiness = scoreTotal(parts);

    let copy: { headline: string; why: string } | null = null;
    let hasCaptureData = false;
    if (videoId) {
      const items = await sql.query<{ item: string; title: string }>(
        `select item, title from meeting_agenda_chunks
          where newsroom_id = $1 and video_id = $2
          order by item`,
        [lead.newsroom_id, videoId],
      );
      const votes = await sql.query<{
        item: string;
        established: boolean | null;
        motion: string | null;
        tally: string | null;
        result: string | null;
      }>(
        `select item, established, motion, tally, result from meeting_structured_votes
          where newsroom_id = $1 and video_id = $2`,
        [lead.newsroom_id, videoId],
      );
      hasCaptureData = items.length > 0 || votes.length > 0;
      if (hasCaptureData) {
        copy = meetingLeadCopy({
          title,
          meetingDate: meeting.date,
          items: items.map((item) => ({ item: item.item, title: item.title })),
          establishedVotes: votes.filter((vote) => vote.established === true).length,
          votes: votes.map((vote) => ({
            item: vote.item,
            established: vote.established === true,
            motion: vote.motion,
            tally: vote.tally,
            result: vote.result,
          })),
        });
      }
    }

    if (copy && copy.headline !== lead.headline) {
      await sql.query(
        `update leads
            set newsworthiness = $1, score_parts = $2, evidence = $3,
                headline = $4, why = $5
          where id = $6 and newsroom_id = $7
            and status in ('new', 'held') and killed_at is null`,
        [
          newsworthiness,
          JSON.stringify(parts),
          copy.why.slice(0, 400),
          copy.headline,
          copy.why,
          lead.id,
          lead.newsroom_id,
        ],
      );
      headlined += 1;
    } else {
      await sql.query(
        `update leads set newsworthiness = $1, score_parts = $2
          where id = $3 and newsroom_id = $4
            and status in ('new', 'held') and killed_at is null`,
        [newsworthiness, JSON.stringify(parts), lead.id, lead.newsroom_id],
      );
    }
    if (!hasCaptureData) noCaptureData += 1;
    scored += 1;
  }

  return { scored, headlined, noCaptureData };
}

/** The boot entry point: the work above, at most once per database. */
export async function backfillMeetingLeadScores(
  sql: Sql,
  options: { now?: Date } = {},
): Promise<MeetingLeadBackfillReport> {
  let report: Omit<MeetingLeadBackfillReport, "ran"> = {
    scored: 0,
    headlined: 0,
    noCaptureData: 0,
  };
  const ran = await runOncePerDatabase(sql, MEETING_LEAD_BACKFILL_TASK, async () => {
    report = await backfillMeetingLeads(sql, options);
  });
  return { ran, ...report };
}
