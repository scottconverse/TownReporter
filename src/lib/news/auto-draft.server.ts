import { withTransaction, type Sql } from "../db.ts";
import { OLD_NEWS_MARK } from "./page-date.ts";
import { saveDraftRefusalNote } from "./draft-refusal-note.server.ts";

/**
 * ── THE PAPER DRAFTS ITS OWN HIGH-SCORING LEADS ─────────────────────────────
 *
 * Scott's order (Nov 16 2026), word for word: "I want the paper to write a
 * draft on any stories that score higher than 13 (14 and up)."
 *
 * `leads.newsworthiness` is the 4-to-20 total the desk adds from the four score
 * parts (./lead-score.ts), and 14 is already the "hot" line the Queue draws, so
 * the threshold lives here once and every reader (this rule, a test) uses it.
 * A lead at 13 or below is never queued by this rule.
 *
 * Held leads are drafted too (Scott, Nov 17 2026: "Yes, held too"). A scan
 * holds a lead it thinks may repeat a story the paper already has. Drafting a
 * held lead DOES move it to 'drafted' (the draft path sets the status; the
 * Nov 18 6 AM scan showed it), so the hold does not survive the draft.
 *
 * Repeats are skipped (Scott, Nov 18 2026, option 1: "Skip repeats"). A lead
 * whose `possible_duplicate_of` link points at an earlier lead the paper
 * already PUBLISHED or KILLED is not drafted by this rule. A link to a lead
 * that is still open (new, held, drafted) does not skip it. The cost Scott
 * accepted: a real update to an old story gets no automatic draft. A repeat
 * the scan never linked (no `possible_duplicate_of`) is not caught here.
 */
export const AUTO_DRAFT_SCORE_THRESHOLD = 14;

/**
 * The three things this rule may ask of one lead, in the shape
 * `commitStoryDraftForAuthenticatedEditor` already answers in. Kept narrow so a
 * test can stand in for the commit path without loading it.
 */
export type AutoDraftCommitResult = {
  ok: boolean;
  error?: string;
  kind?: string;
};

export type AutoDraftDeps = {
  /**
   * The SAME commit boundary the Draft button presses
   * (`commitStoryDraftForAuthenticatedEditor`): same setup refusal, same
   * preflight, same enqueue. Injected only by tests; production leaves it out
   * and the real path is imported on first use.
   */
  commitDraft?: (input: {
    context: { userId: string; newsroomId: number };
    leadId: number;
    modelChoice: "auto";
    modelChoiceExplicit: boolean;
  }) => Promise<AutoDraftCommitResult>;
  /** Test seam for the refusal note; defaults to the desk's own writer. */
  noteRefusal?: (
    newsroomId: number,
    leadId: number,
    refusal: { text: string; at: string } | null,
  ) => Promise<void>;
};

export type AutoDraftOutcome = {
  /** Eligible leads this sweep looked at. */
  considered: number;
  /** Leads whose draft job the commit path accepted (new or already pending). */
  queued: number;
  /** Leads the preflight (or setup, or a rate limit) refused. */
  refused: number;
};

/**
 * Keep the last Draft refusal on the lead, exactly the way `noteDraftRefusal`
 * in desk.ts does: a failed note write is warned about and swallowed, so it can
 * never change the sweep's own outcome or crash the scan that called it.
 */
async function noteDraftRefusal(
  newsroomId: number,
  leadId: number,
  refusal: { text: string; at: string } | null,
): Promise<void> {
  try {
    await withTransaction((tx) => saveDraftRefusalNote(tx, newsroomId, leadId, refusal));
  } catch (error) {
    console.warn("[desk] could not record the automatic draft refusal on the lead's notes", error);
  }
}

/**
 * Queue a draft for every lead in this newsroom that scores
 * `AUTO_DRAFT_SCORE_THRESHOLD` or more and is not already in hand.
 *
 * A lead is skipped when it is not `new` or `held` (so a killed, published or
 * already-drafted lead never comes back through this rule), when it already
 * carries a written draft, when it is at or below the threshold, when a draft
 * job for it is still queued or running, when an editor already STOPPED a
 * draft for it (that job ends 'cancelled', and a draft the editor killed is
 * never drafted again by this rule), when it is linked as a possible repeat
 * of a lead the paper already published or killed, or when the scan's AI
 * duplicate check marked it as a repeat of a story the paper already printed
 * (`dup_ai_printed_same` is true; null and false still draft) or held it as a
 * repeat of a lead still on the desk (`dup_ai_same` is true), or when the
 * scan held it as old news (its `why` starts with OLD_NEWS_MARK).
 *
 * One lead's refusal never stops the sweep: the refusal note is kept the way
 * the Draft button keeps it, and the next lead is tried. This function never
 * throws for a per-lead reason; the caller still wraps it so that a database
 * failure cannot crash the scan either.
 */
export async function autoDraftEligibleLeads(
  sql: Sql,
  context: { userId: string; newsroomId: number },
  deps: AutoDraftDeps = {},
): Promise<AutoDraftOutcome> {
  const rows = await sql<{ id: number }>`
    select l.id
    from leads l
    where l.newsroom_id = ${context.newsroomId}
      and l.status in ('new', 'held')
      and coalesce(l.newsworthiness, 0) >= ${AUTO_DRAFT_SCORE_THRESHOLD}
      and not exists (
        select 1 from drafts d
        where d.lead_id = l.id
          and d.newsroom_id = l.newsroom_id
          and (
            d.body ~ '[^[:space:]]'
            or coalesce(nullif(btrim(d.research_json), ''), '{}')::jsonb->>'importedText' = 'true'
          )
      )
      and not exists (
        select 1 from desk_jobs j
        where j.newsroom_id = l.newsroom_id
          and j.kind = 'draft'
          and j.subject_id = l.id
          and j.status in ('queued', 'running')
      )
      /*
        A draft the EDITOR stopped is finished with, not waiting: requestJobCancel
        ends a story draft as 'cancelled' (jobs.ts). Without this line the next
        scan would put the same lead back in the queue an editor just cleared,
        which is the second half of brief item 2. A 'failed' job is different --
        no editor stopped it -- so it stays retryable.
      */
      and not exists (
        select 1 from desk_jobs j
        where j.newsroom_id = l.newsroom_id
          and j.kind = 'draft'
          and j.subject_id = l.id
          and j.status = 'cancelled'
      )
      /* A repeat of a story the paper already published or killed (Scott, Nov 18). */
      and not exists (
        select 1 from leads p
        where p.id = l.possible_duplicate_of
          and p.newsroom_id = l.newsroom_id
          and p.status in ('published', 'killed')
      )
      /* A repeat of a story the paper already printed, per the AI check. */
      and l.dup_ai_printed_same is not true
      /* Held as a repeat of a lead still on the desk: that lead gets the draft. */
      and not (l.status = 'held' and l.dup_ai_same is true)
      /* Held as old news (page-date.ts): the editor decides, with Release or the Draft button. */
      and not (l.status = 'held' and starts_with(coalesce(l.why, ''), ${OLD_NEWS_MARK}))
    order by l.newsworthiness desc, l.id asc
  `;

  const note = deps.noteRefusal ?? noteDraftRefusal;
  let commit = deps.commitDraft;
  if (!commit) {
    const { commitStoryDraftForAuthenticatedEditor } = await import(
      "./model-request-commit.server.ts"
    );
    commit = commitStoryDraftForAuthenticatedEditor as unknown as NonNullable<
      AutoDraftDeps["commitDraft"]
    >;
  }

  let queued = 0;
  let refused = 0;
  for (const row of rows) {
    const leadId = Number(row.id);
    let result: AutoDraftCommitResult;
    try {
      result = await commit({
        context: { userId: context.userId, newsroomId: context.newsroomId },
        leadId,
        // The same pick the Draft button makes when nobody has chosen one: the
        // paper decides. `modelChoiceExplicit: false` lets the saved assignment
        // and the meeting-writer redirect speak, exactly as a press does.
        modelChoice: "auto",
        modelChoiceExplicit: false,
      });
    } catch (error) {
      // One lead's failure is that lead's failure: it is counted, said out
      // loud, and the sweep goes on. Only a failure of the SELECT above (or of
      // the caller's own wiring) can escape, and the scan wraps this whole
      // call so even that cannot crash the run.
      console.warn(`[desk] automatic draft for lead ${leadId} could not run`, error);
      refused += 1;
      continue;
    }
    if (result.ok) {
      queued += 1;
      continue;
    }
    refused += 1;
    if (result.kind) {
      await note(context.newsroomId, leadId, {
        text: result.error ?? "",
        at: new Date().toISOString(),
      });
    }
  }

  return { considered: rows.length, queued, refused };
}
