import type { Sql } from "../db.ts";
import { meetingEvidenceBlock } from "./meeting-draft-input.ts";
import { withoutAgendaPreviewLabel } from "./agenda-preview.ts";
import { findMatchingLead, type MatchCandidateLead } from "./lead-match.ts";

/**
 * Files the meeting lead that carries a transcript to the desk.
 *
 * This is the bridge that has never existed. Section 5 produces aligned agenda
 * items, structured votes and resolved citations, and then returns them to a
 * caller that drops them: nothing files a lead, nothing enqueues a job, nothing
 * writes a draft. A four-hour council meeting becomes a well-organised record
 * and the paper gains nothing from it.
 *
 * The lead is an ordinary lead in the existing Queue. It is not a new surface
 * and it does not short-circuit review. It differs in two ways: its `why` names
 * the agenda items the meeting actually covered, and its `notes_json` carries the
 * citations, so the draft step can record which transcript positions the prose
 * drew from and the revision re-check finally has something to look at.
 *
 * Votes are carried as the structured record states them. Nothing here infers a
 * tally from prose.
 */
export type MeetingLeadCitation = {
  item: string;
  segmentIndex: number;
  timestampSeconds: number;
  excerpt: string;
  captionSha256: string;
};

function timestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function storedNotes(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Refuse to replace a note blob we cannot preserve as an object.
  }
  throw new Error("Cannot refresh the meeting lead because its saved notes are not a JSON object.");
}

/**
 * The desk's own headline cap: an edited headline is stored at `desk.ts` at 180,
 * so a capture headline is bounded here rather than arriving longer than the
 * field the editor is allowed to write.
 */
const HEADLINE_MAX = 180;

/**
 * What the lead is titled from: the decision the record established, or the
 * agenda item the transcript covered.
 *
 * The capture path used to title a lead from the recording's own title, which
 * for a routine meeting is the body's name and a date -- "City Council Regular
 * Session - September 22, 2026". That is the shape a real dev scan filed five of
 * as leads (REAL-SCAN-DEV-2 §3), and the desk has no way to tell a meeting record
 * from news: an agenda posted, a session set, nothing decided. The lead is titled
 * from what the meeting actually covered instead, the same "name the item"
 * standard the scan prompt asks the model for. Both the model prompt
 * (./desk-copy.ts) and this function now refuse a meeting that names nothing.
 *
 * `item` keeps the packet's own agenda id. "9C" stays "9C" -- the desk's reader
 * looks that id up in the packet, and `9c` or `9` would not find it.
 */
export type MeetingLeadSubject = {
  /** "meeting" when every covered item is procedural: the meeting name alone titles the lead. */
  kind: "decision" | "item" | "meeting";
  /** The agenda item id, exactly as the packet prints it. "" for kind "meeting". */
  item: string;
  /** One line naming the decision or the item, in the record's own words. "" for kind "meeting". */
  text: string;
};

/**
 * Procedural business is not the news.
 *
 * A live capture titled lead 1765 "City Council Regular Session - December 1,
 * 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE (...)" because the subject picker
 * took the first covered item in packet order and item 2 was roll call. These
 * titles are the meeting's furniture, not what it did, so they never title a
 * lead while a substantive item remains. Matched case-insensitively anywhere in
 * the title, because packets print them as "2. ROLL CALL - PLEDGE OF ALLEGIANCE"
 * and "Approval of Minutes" alike.
 *
 * Every phrase is written with its word variants. The live capture that filed
 * the Dec. 1, 2026 lead printed its first item as "MEETING CALLED TO ORDER", and
 * a filter that knew only "call to order" titled the lead "item 1 MEETING CALLED
 * TO ORDER" -- the very furniture this rule exists to skip. So call/called/
 * calling to order, adjourn/adjourned/adjournment and the rest all match.
 */
const PROCEDURAL_TITLE = new RegExp(
  [
    String.raw`\bcall(?:ed|s|ing)?\s+to\s+order\b`,
    String.raw`\broll[\s-]*call\b`,
    String.raw`\bpledge\b`,
    String.raw`\bminutes\b`,
    String.raw`\binclusion\s+statement\b`,
    String.raw`\badjourn(?:ment|ed|s|ing)?\b`,
    String.raw`\bapproval\s+of\s+(?:the\s+)?agenda\b`,
    String.raw`\bagenda\s+approval\b`,
    // Walk 465, fault 2: "Public Hearing" and "Consent Agenda" are headers,
    // not news. Lead 1801 was titled "item 7 Public Hearing (2026-11-30)" --
    // agenda furniture with no resident impact -- while the session's
    // substantive items went unnamed.
    String.raw`\bpublic\s+hearings?\b`,
    String.raw`\bconsent\s+agenda\b`,
  ].join("|"),
  "i",
);

export function isProceduralItemTitle(title: string): boolean {
  return PROCEDURAL_TITLE.test(title ?? "");
}

/**
 * Agenda order, numeric: "2" before "4", "4" before "4A", "4A" before "4B",
 * "9" before "10" (a plain string sort puts "10" before "9"). An id with no
 * leading number sorts last, in its original relative order.
 */
export function agendaItemOrder(item: string): number[] {
  const m = String(item ?? "").trim().match(/^(\d+)\s*([A-Za-z]*)\s*(\d*)/);
  if (!m) return [Number.POSITIVE_INFINITY, 0, 0];
  return [Number(m[1]), m[2] ? m[2].toUpperCase().charCodeAt(0) - 64 : 0, m[3] ? Number(m[3]) : 0];
}

/** The items in agenda order. Stable: equal keys keep their packet order. */
export function sortAgendaItems<T extends { item: string }>(items: T[]): T[] {
  return items
    .map((value, index) => ({ value, index, key: agendaItemOrder(value.item) }))
    .sort((a, b) => {
      for (let i = 0; i < a.key.length; i += 1) {
        if (a.key[i]! !== b.key[i]!) return a.key[i]! - b.key[i]!;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.value);
}

export function meetingLeadSubject(input: {
  items: { item: string; title: string }[];
  votes: { item: string; established: boolean; motion: string | null; tally: string | null; result: string | null }[];
}): MeetingLeadSubject | null {
  /*
    A decision first. The news from a meeting is what it decided, and a vote the
    structured record established is the only decision this pass can name without
    inferring one from prose. The motion and the outcome are quoted as the record
    states them: "Approve Ordinance O-2026-47" and a result of "Passed" is not
    rewritten into "approves".
  */
  const decided = input.votes.find((vote) => vote.established && (vote.motion ?? "").trim());
  if (decided) {
    const outcome = [decided.result, decided.tally]
      .map((part) => (part ?? "").trim())
      .filter(Boolean)
      .join(" ");
    return {
      kind: "decision",
      item: decided.item,
      text: `item ${decided.item} ${decided.motion!.trim()}${outcome ? ` — ${outcome}` : ""}`,
    };
  }
  /*
    No decision: fall back to the first SUBSTANTIVE item the transcript covered,
    in agenda order rather than packet order. A packet item can carry an empty
    title, and an item whose title is blank names nothing, so it does not count.
    Procedural items (roll call, pledge, minutes, adjournment) are skipped while
    a substantive item remains; when every covered item is procedural the lead
    is titled by the meeting's own name.
  */
  const titled = sortAgendaItems(input.items).filter((item) => (item.title ?? "").trim());
  const covered = titled.find((item) => !isProceduralItemTitle(item.title));
  if (covered) return { kind: "item", item: covered.item, text: `item ${covered.item} ${covered.title.trim()}` };
  if (titled.length > 0) return { kind: "meeting", item: "", text: "" };
  return null;
}

/**
 * The lead headline and why, derived only from what the transcript established.
 *
 * Deliberately plain: a meeting lead is an assignment to look at the meeting, not
 * a story. It names the items that were actually covered and how many votes the
 * structured record established, and it says so when that number is zero rather
 * than implying a vote the record does not support.
 *
 * Null when the record names no item and establishes no decision. A lead titled
 * "Council meeting, date" is the record the desk keeps filing and cannot use, so
 * this path files nothing rather than filing one. The caller records why.
 */
export function meetingLeadCopy(input: {
  title: string;
  meetingDate: string | null;
  items: { item: string; title: string }[];
  establishedVotes: number;
  /** The structured record's votes. The first established decision titles the lead. */
  votes: { item: string; established: boolean; motion: string | null; tally: string | null; result: string | null }[];
}): { headline: string; why: string } | null {
  const subject = meetingLeadSubject(input);
  if (!subject) return null;
  // TUA-5: the capture passes the video's full publish time; the stamp is its day.
  const stampDay = input.meetingDate && /^\d{4}-\d{2}-\d{2}T/.test(input.meetingDate)
    ? input.meetingDate.slice(0, 10)
    : input.meetingDate;
  const when = stampDay ? ` (${stampDay})` : "";
  /*
    The meeting itself stays in the headline in front of the item: the desk needs
    to know which session this is before it needs to know which item. The
    parenthesized capture stamp stays at the end, where the standing-page rule R5
    reads it (./lead-newsworthiness.ts `CAPTURE_STAMP`).
  */
  const stem = subject.kind === "meeting" ? input.title : `${input.title}: ${subject.text}`;
  const room = HEADLINE_MAX - when.length;
  const headline = (stem.length > room ? `${stem.slice(0, Math.max(0, room - 1)).trimEnd()}…` : stem) + when;
  const named = sortAgendaItems(input.items)
    .slice(0, 8)
    .map((i) => `item ${i.item}${i.title ? ` ${i.title}` : ""}`)
    .join("; ");
  const voteLine = input.establishedVotes > 0
    ? `${input.establishedVotes} vote${input.establishedVotes === 1 ? "" : "s"} established from the structured record`
    : "no vote established from the structured record";
  const why = [
    `Meeting transcript captured and aligned to ${input.items.length} agenda item${input.items.length === 1 ? "" : "s"}.`,
    named ? `Covered: ${named}.` : "",
    `Votes: ${voteLine}.`,
    "Every claim in a draft from this meeting resolves to an item, a timestamp and the verbatim words.",
  ].filter(Boolean).join(" ");
  return { headline, why };
}

/**
 * What filing did.
 *
 * "Filed nothing" is a real outcome, not a failure: a capture whose record names
 * no item and establishes no decision has no lead to file, and inventing a
 * headline for it is what put "Council meeting, date" in the queue. The caller
 * reports the reason; nothing is written, and on a revision any lead already on
 * the meeting is left alone rather than blanked.
 */
export type MeetingLeadFiling =
  | { filed: true; leadId: number; headline: string }
  | { filed: false; leadId: null; headline: null; reason: string };

/**
 * Files the lead and returns its id. No draft is created here and no model is
 * called; drafting happens through the desk's ordinary job flow, so the model
 * ladder, refusals, budgets and evidence receipts behave exactly as they do for
 * every other draft.
 */
export async function fileMeetingLead(
  sql: Sql,
  input: {
    newsroomId: number;
    userId: string;
    videoId: string;
    title: string;
    meetingDate: string | null;
    topic: string;
    sourceUrls: string[];
    items: { item: string; title: string; startSeconds?: number; excerpt?: string }[];
    establishedVotes: number;
    citations: MeetingLeadCitation[];
    artifactId: number;
    /** The structured record, as the pipeline extracted it. Never inferred from prose. */
    votes: {
      item: string;
      established: boolean;
      motion: string | null;
      mover: string | null;
      seconder: string | null;
      tally: string | null;
      result: string | null;
      /** Null when the record names no source; the evidence block says so rather than guessing. */
      source: string | null;
    }[];
  },
): Promise<MeetingLeadFiling> {
  const copy = meetingLeadCopy(input);
  /*
    Nothing to name: file nothing.

    This is the whole of the fix for the record-shaped leads. It comes before the
    evidence block and the insert so a revision that suddenly names nothing does
    not overwrite a lead that names something.
  */
  if (!copy) {
    return {
      filed: false,
      leadId: null,
      headline: null,
      reason:
        `no lead filed: the record for ${input.title} names no agenda item and establishes no vote, ` +
        "so there is no item or decision to title a lead from",
    };
  }
  /*
    The evidence block, written into scratch.

    scratch is the field the drafting step reads as evidence -- the same field
    the "Write a story" box fills with the pasted text. A meeting lead that did
    not fill it would reach the writer with a headline and a URL and no
    transcript at all, and draft from nothing: the failure would look like a thin
    story rather than a missing one.
  */
  const scratch = meetingEvidenceBlock({
    title: input.title,
    meetingDate: input.meetingDate,
    videoUrl: input.sourceUrls[0] ?? `https://www.youtube.com/watch?v=${input.videoId}`,
    items: input.items.map((item) => {
      const itemCitations = input.citations.filter((citation) => citation.item === item.item);
      return {
        item: item.item,
        title: item.title,
        startSeconds: item.startSeconds ?? itemCitations[0]?.timestampSeconds ?? 0,
        excerpt: item.excerpt?.trim() || itemCitations.map((citation) => citation.excerpt).join(" "),
      };
    }),
    votes: input.votes,
  });
  /*
    researchScope must be on the lead.

    draftLead resolves scope as input.researchScope ?? parseNotes(lead.notes_json)
    .researchScope ?? "public". Nothing passes the first, so a meeting lead
    without this defaults to PUBLIC scope and the writer goes looking for a
    different story on the web while the transcript sits unused in scratch.
    Supplied scope is what makes this lead draft from its own record.
  */
  const priorLeads = await sql.query<{ notes_json: string | null }>(
    `select notes_json from leads
       where newsroom_id=$1 and meeting_video_id=$2 and meeting_lead_purpose='transcript-story'
       order by id desc limit 1 for update`,
    [input.newsroomId, input.videoId],
  );
  const priorNotes = storedNotes(priorLeads[0]?.notes_json ?? null);
  // Scratch is editor state after filing and can contain a generated excerpt,
  // edited text, or both; retain it as saved. The immutable artifact and
  // citation fields below are the current-capture evidence and always advance.
  const scratchForLead = Object.hasOwn(priorNotes, "scratch") && typeof priorNotes.scratch === "string"
    ? priorNotes.scratch
    : scratch;
  const researchScope = priorNotes.researchScope === "public" || priorNotes.researchScope === "supplied"
    ? priorNotes.researchScope
    : "supplied";
  const notesWithScratch = JSON.stringify({
    ...priorNotes,
    meeting: {
      videoId: input.videoId,
      title: input.title,
      date: input.meetingDate,
      artifactId: input.artifactId,
    },
    /*
      These immutable references describe the current capture. Replacing them
      on revision keeps A's hashes from being presented as evidence for B.
    */
    transcriptCitations: input.citations.map((c) => ({
      item: c.item,
      segmentIndex: c.segmentIndex,
      timestampSeconds: c.timestampSeconds,
      timestamp: timestamp(c.timestampSeconds),
      excerpt: c.excerpt,
      captionSha256: c.captionSha256,
    })),
    researchScope,
    scratch: scratchForLead,
  });
  const rows = await sql.query<{ id: number }>(
    `insert into leads (user_id, newsroom_id, headline, why, topic, source_urls, evidence, newsworthiness, status, notes_json,
                        meeting_video_id,meeting_artifact_id,meeting_lead_purpose)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'transcript-story')
     on conflict (newsroom_id,meeting_video_id,meeting_lead_purpose)
       where meeting_video_id is not null and meeting_artifact_id is not null and meeting_lead_purpose is not null
     do update set headline=excluded.headline,
                   why=excluded.why,
                   topic=excluded.topic,
                   source_urls=excluded.source_urls,
                   evidence=excluded.evidence,
                   notes_json=excluded.notes_json,
                   meeting_artifact_id=excluded.meeting_artifact_id
     returning id`,
    [
      input.userId, input.newsroomId, copy.headline, copy.why, input.topic,
      JSON.stringify(input.sourceUrls), copy.why.slice(0, 400), 0, "new", notesWithScratch,
      input.videoId, input.artifactId,
    ],
  );
  const leadId = rows[0]?.id;
  if (!leadId) throw new Error("Could not file the meeting lead.");
  await linkAgendaPreviewsToStory(sql, {
    newsroomId: input.newsroomId,
    storyLeadId: leadId,
    headline: copy.headline,
    sourceUrls: input.sourceUrls,
    topic: input.topic,
  });
  return { filed: true, leadId, headline: copy.headline };
}

/**
 * The story after the meeting replaces the preview before it.
 *
 * The scan files "Agenda preview: ..." leads from an upcoming agenda (see
 * agenda-preview.ts). When the meeting has happened and its transcript story is
 * filed, the same item is on the desk twice. The story is the fuller record, so
 * the preview is the one that is linked: it is held and pointed at the story
 * with the desk's own duplicate link (`possible_duplicate_of`, the "Possible
 * duplicate - compare" chip), and nothing is deleted. Only a preview nobody has
 * touched is moved (still `new`); one an editor has opened, drafted or killed is
 * left alone, and the story is never held or changed. The match is the desk's
 * ordinary lead match, not a new one.
 */
export async function linkAgendaPreviewsToStory(
  sql: Sql,
  input: { newsroomId: number; storyLeadId: number; headline: string; sourceUrls: string[]; topic: string },
): Promise<number[]> {
  const rows = await sql.query<{
    id: number;
    status: string;
    headline: string;
    source_urls: string | null;
    topic: string | null;
    why: string | null;
    evidence: string | null;
  }>(
    `select id, status, headline, source_urls, topic, why, evidence from leads
      where newsroom_id=$1 and id<>$2 and status='new' and possible_duplicate_of is null
        and meeting_video_id is null and headline ~* '^\\s*agenda\\s+preview'
        and created_at > now() - interval '30 days'
      order by id`,
    [input.newsroomId, input.storyLeadId],
  );
  const pool: MatchCandidateLead[] = rows
    .filter((row) => typeof row.headline === "string")
    .map((row) => {
    let urls: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row.source_urls ?? "[]");
      if (Array.isArray(parsed)) urls = parsed.map(String);
    } catch {
      /* a preview with unreadable source links still matches on its words */
    }
    return {
      id: row.id,
      status: row.status,
      headline: withoutAgendaPreviewLabel(row.headline),
      source_urls: urls,
      topic: row.topic,
      why: row.why,
      evidence: row.evidence,
    };
  });
  const linked: number[] = [];
  while (pool.length && linked.length < 5) {
    const matchId = findMatchingLead(
      { headline: input.headline, source_urls: input.sourceUrls, topic: input.topic },
      pool,
    );
    if (matchId == null) break;
    await sql.query(
      `update leads set possible_duplicate_of=$1, dup_kind='possible', status='held'
        where id=$2 and newsroom_id=$3 and status='new' and possible_duplicate_of is null`,
      [input.storyLeadId, matchId, input.newsroomId],
    );
    linked.push(matchId);
    pool.splice(pool.findIndex((lead) => lead.id === matchId), 1);
  }
  return linked;
}

