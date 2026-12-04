import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "../db.ts";
import { startMeetingDraft } from "./meeting-lead-draft.server.ts";

/**
 * Scott's order (Dec 4 2026): a City Council meeting drafts itself, through the
 * SAME boundary "Start story" presses. Unattended, once, and never published.
 */
function harness() {
  const drafts: { leadId: number }[] = [];
  const queries: string[] = [];
  const sql = (async () => [] as never[]) as unknown as Sql;
  sql.query = async <T = Record<string, unknown>>(text: string) => {
    queries.push(text);
    if (/from drafts/i.test(text)) return drafts.map(() => ({ id: 1 })) as unknown as T[];
    return [] as T[];
  };
  const commits: { leadId: number; modelChoice: string; modelChoiceExplicit: boolean }[] = [];
  const commitDraft = (async (input: {
    leadId: number; modelChoice: string; modelChoiceExplicit?: boolean;
  }) => {
    commits.push({
      leadId: input.leadId,
      modelChoice: input.modelChoice,
      modelChoiceExplicit: input.modelChoiceExplicit === true,
    });
    drafts.push({ leadId: input.leadId });
    return { ok: true as const };
  }) as never;
  return { sql, drafts, commits, commitDraft, queries };
}

const COUNCIL = { newsroomId: 1, userId: "owner-1", leadId: 1765, title: "City Council Regular Session - December 1, 2026" };

describe("a council meeting lead starts its own draft", () => {
  it("starts the same job Start story starts, once, with the paper's Automatic pick", async () => {
    const h = harness();
    const outcome = await startMeetingDraft(h.sql, COUNCIL, { commitDraft: h.commitDraft });
    assert.equal(outcome, "started");
    assert.equal(h.commits.length, 1);
    assert.equal(h.commits[0]!.leadId, 1765);
    assert.equal(h.commits[0]!.modelChoice, "auto");
    assert.equal(h.commits[0]!.modelChoiceExplicit, false);
  });

  it("does nothing when a draft already exists for the lead", async () => {
    const h = harness();
    await startMeetingDraft(h.sql, COUNCIL, { commitDraft: h.commitDraft });
    const second = await startMeetingDraft(h.sql, COUNCIL, { commitDraft: h.commitDraft });
    assert.equal(second, "skipped");
    assert.equal(h.commits.length, 1, "a second call must not queue a second job");
  });

  it("never drafts a board or commission", async () => {
    const h = harness();
    const outcome = await startMeetingDraft(
      h.sql,
      { ...COUNCIL, leadId: 9, title: "Museum Advisory Board Meeting" },
      { commitDraft: h.commitDraft },
    );
    assert.equal(outcome, "skipped");
    assert.equal(h.commits.length, 0);
  });

  it("never publishes", async () => {
    const h = harness();
    await startMeetingDraft(h.sql, COUNCIL, { commitDraft: h.commitDraft });
    for (const text of h.queries) {
      assert.doesNotMatch(text, /publish/i, `only draft-state reads are made: ${text}`);
    }
  });

  it("leaves the lead as filed when the job is refused, and notes the refusal", async () => {
    const h = harness();
    const notes: unknown[] = [];
    const outcome = await startMeetingDraft(h.sql, COUNCIL, {
      commitDraft: (async () => ({ ok: false as const, error: "No model is ready.", kind: "model" })) as never,
      noteRefusal: async (_n, _l, refusal) => { notes.push(refusal); },
    });
    assert.equal(outcome, "refused");
    assert.equal(notes.length, 1, "the refusal is kept on the lead, as the Draft button keeps one");
  });

  it("swallows a thrown commit as a logged failure, not a capture failure", async () => {
    const h = harness();
    const outcome = await startMeetingDraft(h.sql, COUNCIL, {
      commitDraft: (async () => { throw new Error("quota"); }) as never,
    });
    assert.equal(outcome, "failed");
  });
});
