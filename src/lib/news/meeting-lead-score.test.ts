import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "../db.ts";
import type { ScoreParts } from "./lead-score.ts";
import {
  COUNCIL_SCORE_FLOOR,
  NOT_SCORED_REASON,
  isCityCouncilMeeting,
  meetingScoreFloor,
  unscoredMeetingScore,
  withinCouncilFloorWindow,
} from "./meeting-lead-score.ts";
import { scoreMeetingLead } from "./meeting-lead-score.server.ts";

const NOW = new Date("2026-12-03T12:00:00Z");
const COUNCIL = "City Council Regular Session - December 1, 2026";
const MEETING_DATE = "2026-12-01T06:45:00Z";

function parts(over: Partial<ScoreParts> = {}): ScoreParts {
  return {
    immediacy: 2, impact: 2, conflict: 1, novelty: 3,
    reasons: { immediacy: "m", impact: "i", conflict: "c", novelty: "n" },
    ...over,
  };
}

describe("the council score floor", () => {
  it("recognises a council session by the recording's title", () => {
    assert.equal(isCityCouncilMeeting(COUNCIL), true);
    assert.equal(isCityCouncilMeeting("Planning and Zoning Commission"), false);
  });

  it("counts seven days after the meeting, and not before it", () => {
    assert.equal(withinCouncilFloorWindow(MEETING_DATE, NOW), true);
    assert.equal(withinCouncilFloorWindow("2026-11-20", NOW), false, "older than a week");
    assert.equal(withinCouncilFloorWindow("2026-12-10", NOW), false, "a future meeting has not happened");
    assert.equal(withinCouncilFloorWindow(null, NOW), false);
  });

  it("raises a council session's impact and immediacy to 4 with reasons", () => {
    const scored = meetingScoreFloor({ parts: parts(), bodyName: COUNCIL, meetingDate: MEETING_DATE, now: NOW });
    assert.equal(scored.impact, COUNCIL_SCORE_FLOOR);
    assert.equal(scored.immediacy, COUNCIL_SCORE_FLOOR);
    assert.notEqual(scored.reasons.impact, "i", "a raised part carries the floor's reason");
    assert.notEqual(scored.reasons.immediacy, "m");
  });

  it("only raises: a part already at 5 keeps its score and the model's reason", () => {
    const scored = meetingScoreFloor({
      parts: parts({ impact: 5, immediacy: 3 }),
      bodyName: COUNCIL, meetingDate: MEETING_DATE, now: NOW,
    });
    assert.equal(scored.impact, 5);
    assert.equal(scored.reasons.impact, "i");
    assert.equal(scored.immediacy, 4);
  });

  it("leaves a non-council body exactly as scored", () => {
    const original = parts();
    const scored = meetingScoreFloor({
      parts: original, bodyName: "Planning and Zoning Commission", meetingDate: MEETING_DATE, now: NOW,
    });
    assert.deepEqual(scored, original);
  });

  it("leaves a council session outside the window exactly as scored", () => {
    const original = parts();
    const scored = meetingScoreFloor({
      parts: original, bodyName: COUNCIL, meetingDate: "2026-11-01", now: NOW,
    });
    assert.deepEqual(scored, original);
  });
});

describe("the no-model score", () => {
  it("is never 0 or empty: conflict and novelty are 2 with the desk's reason", () => {
    const scored = unscoredMeetingScore({ bodyName: "Museum Advisory Board", meetingDate: MEETING_DATE, now: NOW });
    assert.equal(scored.conflict, 2);
    assert.equal(scored.novelty, 2);
    assert.equal(scored.reasons.conflict, NOT_SCORED_REASON);
    assert.equal(scored.reasons.novelty, NOT_SCORED_REASON);
  });

  it("still applies the council floor", () => {
    const scored = unscoredMeetingScore({ bodyName: COUNCIL, meetingDate: MEETING_DATE, now: NOW });
    assert.equal(scored.impact, COUNCIL_SCORE_FLOOR);
    assert.equal(scored.immediacy, COUNCIL_SCORE_FLOOR);
  });
});

describe("scoreMeetingLead writes the score to the lead", () => {
  function fakeSql(): { sql: Sql; writes: unknown[][] } {
    const writes: unknown[][] = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      writes.push(params);
      return [] as T[];
    };
    return { sql, writes };
  }

  const input = {
    newsroomId: 1,
    leadId: 1765,
    title: COUNCIL,
    meetingDate: MEETING_DATE,
    items: [{ item: "4", title: "Ordinance O-2026-47" }],
    votes: [{ item: "4", established: true, motion: "Approve", tally: "6-1", result: "Passed" }],
  };

  it("uses the model's four parts, then the floor, and stores the total", async () => {
    const { sql, writes } = fakeSql();
    const result = await scoreMeetingLead(sql, input, {
      readAssignments: async () => [],
      chat: (async () => ({
        ok: true,
        text: JSON.stringify({
          immediacy: 2, immediacy_why: "x", impact: 2, impact_why: "x",
          conflict: 1, conflict_why: "x", novelty: 3, novelty_why: "x", reason: "council decided a budget",
        }),
      })) as never,
      now: () => NOW,
    });
    assert.equal(result.scored, true);
    assert.equal(result.parts.impact, 4);
    assert.equal(result.parts.immediacy, 4);
    assert.equal(result.score, 12, "4 + 4 + 1 + 3");
    const update = writes.find((params) => params.length === 5);
    assert.ok(update, "the lead row is updated");
    assert.equal(update![0], 12);
    assert.match(String(update![1]), /"immediacy":4/);
    assert.equal(update![3], 1765);
  });

  it("falls back to the no-model score instead of leaving 0 / NULL", async () => {
    const { sql, writes } = fakeSql();
    const result = await scoreMeetingLead(sql, input, {
      readAssignments: async () => [],
      chat: (async () => ({ ok: false, error: "no quota" })) as never,
      now: () => NOW,
    });
    assert.equal(result.scored, false);
    assert.equal(result.parts.impact, 4);
    assert.equal(result.parts.conflict, 2);
    const update = writes.find((params) => params.length === 5);
    assert.equal(update![0], 12);
    assert.equal(update![2], null, "no model reason is invented");
  });

  it("writes a non-council board's score unfloored", async () => {
    const { sql } = fakeSql();
    const result = await scoreMeetingLead(sql, { ...input, title: "Museum Advisory Board" }, {
      readAssignments: async () => [],
      chat: (async () => ({
        ok: true,
        text: JSON.stringify({
          immediacy: 2, immediacy_why: "x", impact: 2, impact_why: "x",
          conflict: 1, conflict_why: "x", novelty: 3, novelty_why: "x", reason: "r",
        }),
      })) as never,
      now: () => NOW,
    });
    assert.equal(result.score, 8);
  });
});
