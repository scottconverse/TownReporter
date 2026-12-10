import {
  MEETING_FLOOR_IMMEDIACY_REASON,
  MEETING_FLOOR_IMPACT_REASON,
  NOT_SCORED_REASON,
  type ScoreParts,
} from "./lead-score.ts";

export { NOT_SCORED_REASON };

/**
 * The four-part score a captured meeting lead gets (Scott's order, Dec 4 2026).
 *
 * Every transcript-story lead on the live paper carried `newsworthiness` 0 and
 * `score_parts` NULL (ids 1765, 1390, 1326, 1090, 1033, 1032), so the Queue
 * sorted 34 of 40 of them into the kill pile. The capture pass asserted
 * `newsworthiness` 0 because nothing scored it, and the desk reads 0 as "worth
 * nothing" rather than "not scored yet". The parts are the scanner's own four
 * (./lead-score.ts); this module only decides the floor and the no-model answer.
 *
 * The design is Scott's, fixed: a City Council session's impact and immediacy
 * are at least 4 within 7 days after the meeting, because a council decision
 * applies to the whole city and it just happened. The floor RAISES a part and
 * never lowers it, and a part already at or above the floor keeps the model's
 * own reason.
 */

export const COUNCIL_SCORE_FLOOR = 4;
export const COUNCIL_FLOOR_WINDOW_DAYS = 7;

const IMPACT_FLOOR_REASON = MEETING_FLOOR_IMPACT_REASON;
const IMMEDIACY_FLOOR_REASON = MEETING_FLOOR_IMMEDIACY_REASON;

/** A council session, by the recording's own title ("City Council Regular Session"). */
export function isCityCouncilMeeting(bodyName: string): boolean {
  return /city council/i.test(bodyName ?? "");
}

function meetingDay(meetingDate: string | null): number | null {
  if (!meetingDate) return null;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(meetingDate)?.[0] ?? null;
  if (!day) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Is the meeting inside "7 days after the meeting date"?
 *
 * Counted from the meeting's UTC day through the end of its seventh day, and
 * never before the meeting. A capture with no readable date has no window: the
 * desk cannot claim "why now" about a session it cannot place.
 */
export function withinCouncilFloorWindow(meetingDate: string | null, now: Date): boolean {
  const day = meetingDay(meetingDate);
  if (day == null) return false;
  const elapsed = now.getTime() - day;
  return elapsed >= 0 && elapsed <= COUNCIL_FLOOR_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Raise impact and immediacy to the council floor when the session qualifies.
 * Pure: returns a new object only when a part actually changes.
 */
export function meetingScoreFloor(input: {
  parts: ScoreParts;
  bodyName: string;
  meetingDate: string | null;
  now: Date;
}): ScoreParts {
  if (!isCityCouncilMeeting(input.bodyName)) return input.parts;
  if (!withinCouncilFloorWindow(input.meetingDate, input.now)) return input.parts;
  const { parts } = input;
  const impact = Math.max(parts.impact, COUNCIL_SCORE_FLOOR);
  const immediacy = Math.max(parts.immediacy, COUNCIL_SCORE_FLOOR);
  if (impact === parts.impact && immediacy === parts.immediacy) return parts;
  return {
    ...parts,
    impact,
    immediacy,
    reasons: {
      ...parts.reasons,
      impact: impact === parts.impact ? parts.reasons.impact : IMPACT_FLOOR_REASON,
      immediacy: immediacy === parts.immediacy ? parts.reasons.immediacy : IMMEDIACY_FLOOR_REASON,
    },
  };
}

/**
 * The score when no model could run. Never 0 and never NULL: every part is 2
 * with the desk's own reason, then the council floor raises what it should, with
 * the floor's reason instead.
 */
export function unscoredMeetingScore(input: {
  bodyName: string;
  meetingDate: string | null;
  now: Date;
}): ScoreParts {
  const base: ScoreParts = {
    immediacy: 2,
    impact: 2,
    conflict: 2,
    novelty: 2,
    reasons: {
      immediacy: NOT_SCORED_REASON,
      impact: NOT_SCORED_REASON,
      conflict: NOT_SCORED_REASON,
      novelty: NOT_SCORED_REASON,
    },
  };
  return meetingScoreFloor({ ...input, parts: base });
}

/**
 * The material the scorer reads: the same meeting body, date, covered items and
 * decided votes that the lead's `why` names. Bounded, because `scorePrompt`
 * already cuts what it is handed and a four-hour meeting is much larger.
 */
export function meetingScoreText(input: {
  title: string;
  meetingDate: string | null;
  items: { item: string; title: string }[];
  votes: { item: string; established: boolean; motion: string | null; tally: string | null; result: string | null }[];
}): string {
  const items = input.items
    .slice(0, 40)
    .map((item) => `item ${item.item}${item.title ? ` ${item.title}` : ""}`)
    .join("; ");
  const votes = input.votes
    .filter((vote) => vote.established)
    .slice(0, 20)
    .map((vote) => {
      const outcome = [vote.result, vote.tally].map((part) => (part ?? "").trim()).filter(Boolean).join(" ");
      return `item ${vote.item} ${vote.motion ?? ""}${outcome ? ` — ${outcome}` : ""}`.trim();
    })
    .join("; ");
  return [
    `Meeting: ${input.title}`,
    input.meetingDate ? `Date: ${input.meetingDate.slice(0, 10)}` : "",
    items ? `Covered: ${items}.` : "",
    votes ? `Decided: ${votes}.` : "No vote established from the structured record.",
  ].filter(Boolean).join("\n");
}
