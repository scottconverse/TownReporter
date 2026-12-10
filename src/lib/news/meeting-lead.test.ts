import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "../db.ts";
import { agendaItemOrder, fileMeetingLead, meetingLeadCopy, meetingLeadSubject, sortAgendaItems } from "./meeting-lead.ts";
import { standingPageStamp } from "./lead-newsworthiness.ts";

/**
 * The bridge from capture to desk. Before this, Section 5 produced aligned items,
 * structured votes and resolved citations and returned them to a caller that
 * dropped them: no lead, no job, no draft. A four-hour meeting became a record and
 * the paper gained nothing.
 */
describe("meeting lead", () => {
  it("carries the citations onto the lead so the draft can cite the tape", async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      return [{ id: 88 }] as unknown as T[];
    };
    const result = await fileMeetingLead(sql, {
      newsroomId: 1,
      userId: "editor",
      videoId: "L1AnMLsLwtk",
      title: "City Council Regular Session",
      meetingDate: "2026-09-15",
      topic: "council",
      sourceUrls: ["https://longmontcitycouncil.org/meetings/2026-09-15/"],
      items: [{
        item: "9",
        title: "Second Reading",
        startSeconds: 18420,
        excerpt: "Council debated the effective date and heard that the ordinance would take effect October 1. Later, the motion carries.",
      }],
      establishedVotes: 1,
      citations: [{ item: "9", segmentIndex: 4612, timestampSeconds: 18450, excerpt: "the motion carries", captionSha256: "abc123" }],
      artifactId: 4,
      votes: [{ item: "9", established: true, motion: "Approve Ordinance O-2026-46", mover: "Matthew Popkin", seconder: "Jake Marsing", tally: "6-1", result: "Passed", source: "structured-record" }],
    });
    assert.equal(result.leadId, 88);
    const write = calls.find((c) => /insert into leads/.test(c.text));
    assert.ok(write, "the lead must be filed");
    assert.match(write!.text, /on conflict \(newsroom_id,meeting_video_id,meeting_lead_purpose\)/i, "the database must enforce one transcript-story lead per meeting video");
    assert.doesNotMatch(write!.text, /on conflict \(newsroom_id,meeting_video_id,meeting_artifact_id,meeting_lead_purpose\)/i, "a new transcript artifact must not become a duplicate Queue lead");
    assert.match(write!.text, /meeting_artifact_id=excluded\.meeting_artifact_id/i, "a revision must move the existing lead to the current immutable artifact");
    const notes = JSON.parse(String(write!.params[9])) as {
      meeting: { videoId: string; artifactId: number };
      scratch: string;
      transcriptCitations: { segmentIndex: number; captionSha256: string; timestamp: string }[];
    };
    assert.equal(notes.meeting.videoId, "L1AnMLsLwtk");
    assert.equal(notes.meeting.artifactId, 4);
    assert.equal(notes.transcriptCitations.length, 1, "the citation must survive the trip");
    assert.equal(notes.transcriptCitations[0]!.segmentIndex, 4612);
    assert.equal(notes.transcriptCitations[0]!.captionSha256, "abc123", "the hash is what the revision check needs");
    assert.equal(notes.transcriptCitations[0]!.timestamp, "05:07:30", "the editor needs a readable timestamp");
    /*
      scratch is what the drafting step actually reads as evidence. A lead that
      carried citations but left scratch empty would reach the writer with a
      headline and a URL and no transcript, and draft from nothing.
    */
    assert.match(notes.scratch, /MEETING: City Council Regular Session/, "the transcript evidence must reach the draft");
    assert.match(notes.scratch, /the motion carries/, "the verbatim excerpt must be in the evidence block");
    assert.match(notes.scratch, /take effect October 1/, "later substantive discussion from the full item span must reach the draft");
    assert.match(notes.scratch, /tally 6-1/, "the structured vote must be in the evidence block");
  });

  it("says the record established no vote rather than implying one", () => {
    const copy = meetingLeadCopy({
      title: "Planning and Zoning Commission",
      meetingDate: "2026-09-16",
      items: [{ item: "3", title: "Site Plan" }],
      establishedVotes: 0,
      votes: [{ item: "3", established: false, motion: null, tally: null, result: "not established" }],
    });
    assert.ok(copy);
    assert.match(copy.why, /no vote established from the structured record/i);
    assert.doesNotMatch(copy.why, /\d+ vote/i, "a zero must not read as a tally");
  });

  it("names how many votes the structured record established", () => {
    const copy = meetingLeadCopy({
      title: "City Council Regular Session",
      meetingDate: "2026-09-15",
      items: [{ item: "9", title: "Second Reading" }, { item: "10", title: "Ordinance" }],
      establishedVotes: 2,
      votes: [],
    });
    assert.ok(copy);
    assert.match(copy.why, /2 votes established from the structured record/i);
    assert.match(copy.why, /item 9 Second Reading/);
  });

  it("names the covered items so the lead is an assignment, not a story", () => {
    const copy = meetingLeadCopy({
      title: "LURA",
      meetingDate: null,
      items: [{ item: "5", title: "Budget" }],
      establishedVotes: 0,
      votes: [],
    });
    assert.ok(copy);
    assert.match(copy.why, /Covered: item 5 Budget/);
    assert.match(copy.why, /resolves to an item, a timestamp and the verbatim words/);
  });

  it("files the lead with no votes invented and no model called", async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      if (/^\s*select notes_json/i.test(text)) return [] as unknown as T[];
      return [{ id: 5 }] as unknown as T[];
    };
    await fileMeetingLead(sql, {
      newsroomId: 1, userId: "editor", videoId: "v", title: "T", meetingDate: null,
      topic: "council", sourceUrls: [],
      items: [{ item: "3", title: "Site Plan" }],
      establishedVotes: 0,
      citations: [], artifactId: 1,
      votes: [{ item: "3", established: false, motion: null, mover: null, seconder: null, tally: null, result: "not established", source: null }],
    });
    assert.match(calls[0]!.text, /select notes_json from leads[\s\S]*for update/i, "saved notes are locked before deciding what editor state to preserve");
    assert.deepEqual(calls[0]!.params, [1, "v"]);
    const writes = calls.filter((call) => /insert into leads/i.test(call.text));
    assert.equal(writes.length, 1, "exactly one idempotent lead insert is made");
    const params = writes[0]!.params;
    assert.equal(params[7], 0, "newsworthiness is not asserted by the capture pass");
    assert.equal(params[8], "new", "the lead enters the ordinary queue");
  });

  it("preserves editorial state when a revision refreshes the existing lead", async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      if (/^\s*select notes_json/i.test(text)) return [] as unknown as T[];
      return [{ id: 12 }] as unknown as T[];
    };
    await fileMeetingLead(sql, {
      newsroomId: 1, userId: "editor", videoId: "same-video", title: "Council", meetingDate: "2026-09-22",
      topic: "council", sourceUrls: [],
      items: [{ item: "8", title: "Annexation" }],
      establishedVotes: 0, citations: [], artifactId: 9, votes: [],
    });
    assert.match(calls[0]!.text, /select notes_json from leads[\s\S]*for update/i, "the existing note record is read under lock before the revision");
    const writes = calls.filter((call) => /insert into leads/i.test(call.text));
    assert.equal(writes.length, 1, "the refresh remains a single insert/upsert");
    const write = writes[0]!.text;
    assert.match(write, /meeting_artifact_id=excluded\.meeting_artifact_id/i);
    assert.doesNotMatch(write, /status=excluded\.status/i, "drafted, killed, or assigned state must not reset to new");
    assert.doesNotMatch(write, /user_id=excluded\.user_id/i, "the revision must not reassign the editor's lead");
  });
});

/**
 * A capture lead is titled from what the meeting covered.
 *
 * The inputs below are capture-shaped: `title` is the recording's own title and
 * `meetingDate` its publish date, which is exactly what `meeting-capture.ts` hands
 * `fileMeetingLead`; `items` and `votes` are what section 5 returns. The real
 * capture passes a full ISO time (`2026-09-30T06:45:38Z`), not a plain day, and the
 * headline keeps only its UTC day (TUA-5). The agenda ids
 * and ordinance ids are the ones a real Longmont transcript speaks ("Item 9B2 is
 * ordinance 2026-47", "Item 9 C is ordinance 2026-48", "Item 9D, resolution
 * 2026-43" -- see ./meeting-story-section5.ts).
 *
 * Before this, the headline was the recording's title and its date and nothing
 * else: "City Council Regular Session - September 22, 2026 (2026-09-23)". A real
 * dev scan filed five records of exactly that shape as leads.
 */
describe("a capture lead is titled from what the meeting covered", () => {
  it("titles from the decision the structured record established", () => {
    const copy = meetingLeadCopy({
      title: "City Council Regular Session - September 22, 2026",
      meetingDate: "2026-09-23",
      items: [
        { item: "9B2", title: "Ordinance 2026-47" },
        { item: "9C", title: "Ordinance 2026-48" },
      ],
      establishedVotes: 1,
      votes: [
        { item: "9B2", established: true, motion: "Approve Ordinance O-2026-47", tally: "6-1", result: "Passed" },
        { item: "9C", established: false, motion: null, tally: null, result: "not established" },
      ],
    });
    assert.ok(copy);
    assert.equal(
      copy.headline,
      "City Council Regular Session - September 22, 2026: item 9B2 Approve Ordinance O-2026-47 — Passed 6-1 (2026-09-23)",
    );
  });

  it("keeps the agenda id exactly as the packet prints it", () => {
    const copy = meetingLeadCopy({
      title: "Historic Preservation Commission - October 1, 2026",
      meetingDate: "2026-10-02",
      items: [{ item: "9C", title: "Landmark Alteration at 350 Kimbark Street" }],
      establishedVotes: 0,
      votes: [{ item: "9C", established: false, motion: null, tally: null, result: "not established" }],
    });
    assert.ok(copy, "an item the transcript covered is enough to file");
    assert.match(copy.headline, /item 9C Landmark Alteration at 350 Kimbark Street/, "9C must not be renumbered or lower-cased");
    assert.match(copy.headline, /^Historic Preservation Commission - October 1, 2026/, "the desk still needs to know which session");
    assert.match(copy.headline, /\(2026-10-02\)$/, "the capture stamp the R5 guard reads stays at the end");
  });

  it("falls back to the item when a vote was recorded without motion text", () => {
    const copy = meetingLeadCopy({
      title: "City Council Regular Session - September 22, 2026",
      meetingDate: "2026-09-23",
      items: [{ item: "9D", title: "Resolution 2026-43" }],
      establishedVotes: 1,
      votes: [{ item: "9D", established: true, motion: "   ", tally: "7-0", result: "Passed" }],
    });
    assert.ok(copy);
    assert.match(copy.headline, /item 9D Resolution 2026-43/, "a vote with no motion text names nothing to put in the title");
    assert.doesNotMatch(copy.headline, /7-0/, "the outcome belongs to a decision that was actually named");
  });

  it("files no lead at all when the record names no item and establishes no decision", async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      return [{ id: 7 }] as unknown as T[];
    };
    const filing = await fileMeetingLead(sql, {
      newsroomId: 1,
      userId: "editor",
      videoId: "routine-1",
      title: "City Council Regular Session - September 22, 2026",
      meetingDate: "2026-09-23",
      topic: "council",
      sourceUrls: ["https://www.youtube.com/watch?v=routine-1"],
      // Aligned to a packet item, but the packet gave it no title and no vote was
      // established: the record names nothing.
      items: [{ item: "9", title: "   " }],
      establishedVotes: 0,
      citations: [],
      artifactId: 3,
      votes: [{ item: "9", established: false, motion: null, mover: null, seconder: null, tally: null, result: "not established", source: null }],
    });
    assert.equal(filing.filed, false, "a meeting record with nothing to name is not a lead");
    assert.equal(filing.leadId, null);
    assert.match(filing.reason, /names no agenda item and establishes no vote/);
    assert.equal(calls.length, 0, "nothing is written to the queue");
  });
});

/**
 * TUA-5: the live paper carries 17 meeting leads whose headline ends in a raw UTC
 * time, because `meeting-capture.ts` passes the video's full publish time as
 * `meetingDate`. The capture stamp is a day, so the headline keeps only the day.
 */
describe("the capture stamp is a day, not a raw UTC time (TUA-5)", () => {
  const liveCase = {
    title: "Museum Advisory Board Meeting, September 21, 2026",
    items: [{ item: "6A", title: "Report of the Director" }],
    establishedVotes: 0,
    votes: [],
  };

  it("prints the day from the live capture's full ISO time", () => {
    const copy = meetingLeadCopy({ ...liveCase, meetingDate: "2026-09-30T06:45:38Z" });
    assert.ok(copy);
    assert.equal(
      copy.headline,
      "Museum Advisory Board Meeting, September 21, 2026: item 6A Report of the Director (2026-09-30)",
    );
  });

  it("drops a fractional-second time too", () => {
    const copy = meetingLeadCopy({ ...liveCase, meetingDate: "2026-10-15T07:00:22.123Z" });
    assert.ok(copy);
    assert.match(copy.headline, /\(2026-10-15\)$/);
    assert.doesNotMatch(copy.headline, /T07:00/);
  });

  it("leaves a plain day exactly as it was", () => {
    const copy = meetingLeadCopy({ ...liveCase, meetingDate: "2026-09-23" });
    assert.ok(copy);
    assert.match(copy.headline, /\(2026-09-23\)$/);
  });

  it("adds no stamp when the capture carries no date", () => {
    const copy = meetingLeadCopy({ ...liveCase, meetingDate: null });
    assert.ok(copy);
    assert.doesNotMatch(copy.headline, /\(\s*\d{4}-\d{2}-\d{2}/);
  });

  it("leaves a long stem more room, because the day stamp is shorter", () => {
    const copy = meetingLeadCopy({
      ...liveCase,
      title: "City Council Regular Session - September 22, 2026, with a recording title long enough that the headline has to be cut before it ends, and then keeps going for another full clause or two",
      meetingDate: "2026-09-30T06:45:38Z",
    });
    assert.ok(copy);
    assert.ok(copy.headline.length <= 180, `headline is ${copy.headline.length} characters`);
    assert.match(copy.headline, /… \(2026-09-30\)$/);
    const keptStem = copy.headline.length - "… (2026-09-30)".length;
    const keptWithFullTime = 180 - " (2026-09-30T06:45:38Z)".length - "…".length;
    assert.equal(keptStem - keptWithFullTime, "T06:45:38Z".length, "the stem is cut later by exactly the time the stamp no longer carries");
  });

  it("still reads as a transcript-story to R5", () => {
    const copy = meetingLeadCopy({ ...liveCase, meetingDate: "2026-09-30T06:45:38Z" });
    assert.ok(copy);
    assert.equal(standingPageStamp({ headline: copy.headline, source_urls: [] }), null, "a day-stamped capture is a transcript-story");
    assert.equal(
      standingPageStamp({ headline: "Museum Advisory Board Meeting, September 21, 2026: item 6A Report of the Director" })?.rule,
      "R5",
      "the same headline with no stamp is a bare record",
    );
  });
});


/**
 * Lead 1765 (live, Dec 1 2026): "item 2 ROLL CALL - PLEDGE OF ALLEGIANCE (...)",
 * with its `why` listing covered items 2, 4, 9, 6, 1, 10 -- packet order. The
 * subject picker took the first covered item and roll call titled the lead.
 */
describe("the subject picker names the news, in agenda order", () => {
  const lead1765 = {
    items: [
      { item: "2", title: "ROLL CALL - PLEDGE OF ALLEGIANCE" },
      { item: "4", title: "Ordinance O-2026-47, second reading" },
      { item: "9", title: "2027 Budget Adoption" },
      { item: "6", title: "Water Supply Agreement" },
      { item: "1", title: "CALL TO ORDER" },
      { item: "10", title: "Council Comments" },
    ],
    votes: [],
  };

  it("never titles a lead with a procedural item while one is substantive", () => {
    const subject = meetingLeadSubject(lead1765);
    assert.ok(subject);
    assert.equal(subject.kind, "item");
    assert.doesNotMatch(subject.text, /roll call|pledge|call to order/i);
    assert.equal(subject.item, "4", "agenda order: 4 is the first substantive covered item");
  });

  it("orders the same way in the headline and the why", () => {
    const copy = meetingLeadCopy({
      title: "City Council Regular Session - December 1, 2026",
      meetingDate: "2026-12-02",
      items: lead1765.items,
      establishedVotes: 0,
      votes: [],
    });
    assert.ok(copy);
    assert.match(copy.headline, /item 4 Ordinance O-2026-47/);
    assert.doesNotMatch(copy.headline, /ROLL CALL/);
    const covered = copy.why.slice(copy.why.indexOf("Covered:"));
    const order = [...covered.matchAll(/item (\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(order, [1, 2, 4, 6, 9, 10], "covered items are listed in agenda order");
  });

  /*
    The Dec. 1, 2026 capture (Dev lead 1765, job 953) printed its covered items
    exactly as the `why` lists them below. The first is "MEETING CALLED TO
    ORDER", and the filter then knew only "call to order", so it titled the lead
    with item 1 -- procedural furniture. This is the real packet, not a
    paraphrase: the run's own words title the lead here.
  */
  const dev084Covered = [
    { item: "1", title: "MEETING CALLED TO ORDER" },
    { item: "2", title: "ROLL CALL - PLEDGE OF ALLEGIANCE" },
    { item: "4", title: "APPROVAL OF MINUTES" },
    { item: "6", title: "CITY MANAGER'S REPORT" },
    { item: "7", title: "SPECIAL REPORTS AND PRESENTATIONS" },
    { item: "9", title: "CONSENT AGENDA AND INTRODUCTION AND READING BY TITLE OF FIRST READING ORDINANCESCity Council Regular Session, December 01, 2026 Page 2" },
    { item: "10", title: "ORDINANCES ON SECOND READING AND PUBLIC HEARINGS ON ANY MATTER" },
    { item: "15C", title: "2027 Budget Ordinances" },
  ];

  it("names a non-procedural item from the Dec. 1, 2026 packet's own wording", () => {
    const copy = meetingLeadCopy({
      title: "City Council Regular Session - December 1, 2026",
      meetingDate: "2026-12-02",
      items: dev084Covered,
      establishedVotes: 0,
      votes: [],
    });
    assert.ok(copy);
    assert.match(copy.headline, /item 6 CITY MANAGER'S REPORT/, "agenda order: 6 is the first substantive covered item");
    assert.doesNotMatch(copy.headline, /CALLED TO ORDER|ROLL CALL|PLEDGE|MINUTES/i);
  });

  it("recognizes the procedural variants a packet actually prints", () => {
    const subject = meetingLeadSubject({
      items: [
        { item: "1", title: "MEETING CALLING TO ORDER" },
        { item: "2", title: "Roll-Call" },
        { item: "3", title: "Pledge of Allegiance" },
        { item: "4", title: "Approval of the Minutes" },
        { item: "5", title: "Inclusion Statement" },
        { item: "6", title: "Approval of the Agenda" },
        { item: "7", title: "Agenda Approval" },
        { item: "20", title: "Adjournment" },
        { item: "21", title: "2027 Budget Ordinances" },
      ],
      votes: [],
    });
    assert.equal(subject?.item, "21");
  });

  /*
    Walk 465, fault 2: lead 1801 was titled "Historic Preservation Commission -
    December 3, 2026: item 7 Public Hearing (2026-11-30)" -- the agenda's own
    header, not the item with resident impact. A Public Hearing header and a
    Consent Agenda block are furniture like roll call, so the picker skips
    them and names the substantive item the session actually covered.
  */
  it("prefers an item with resident impact over a Public Hearing header", () => {
    const subject = meetingLeadSubject({
      items: [
        { item: "1", title: "Call to Order" },
        { item: "7", title: "Public Hearing (2026-11-30)" },
        { item: "8", title: "320 Main Street demolition — resident comments" },
      ],
      votes: [],
    });
    assert.ok(subject);
    assert.equal(subject.item, "8");
    assert.doesNotMatch(subject.text, /public hearing/i);
  });

  it("prefers a substantive item over a Consent Agenda block", () => {
    const subject = meetingLeadSubject({
      items: [
        { item: "4", title: "Consent Agenda" },
        { item: "6", title: "Water rate increase for residents" },
      ],
      votes: [],
    });
    assert.equal(subject?.item, "6");
  });

  it("sorts numerically, so 10 comes after 9 and 4A after 4", () => {
    const sorted = sortAgendaItems([
      { item: "10" }, { item: "9" }, { item: "4A" }, { item: "4" }, { item: "2" },
    ]).map((i) => i.item);
    assert.deepEqual(sorted, ["2", "4", "4A", "9", "10"]);
    assert.ok(agendaItemOrder("4A")[1]! > agendaItemOrder("4")[1]!);
  });

  it("skips a procedural item in the fallback", () => {
    // Decisions still come first (the design keeps that); this only pins that the
    // item fallback below is agenda-ordered, not packet-ordered.
    const subject = meetingLeadSubject({
      items: [{ item: "3", title: "Approval of Minutes" }, { item: "5", title: "Housing Plan" }],
      votes: [],
    });
    assert.equal(subject?.item, "5");
  });

  it("uses the meeting name alone when every covered item is procedural", () => {
    const copy = meetingLeadCopy({
      title: "City Council Regular Session - December 1, 2026",
      meetingDate: "2026-12-02",
      items: [
        { item: "1", title: "CALL TO ORDER" },
        { item: "2", title: "ROLL CALL - PLEDGE OF ALLEGIANCE" },
        { item: "3", title: "Approval of Minutes" },
        { item: "20", title: "ADJOURN" },
      ],
      establishedVotes: 0,
      votes: [],
    });
    assert.ok(copy);
    assert.equal(copy.headline, "City Council Regular Session - December 1, 2026 (2026-12-02)");
  });
});
