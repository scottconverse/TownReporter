import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseScanResult } from "./schema.ts";
import { MEETING_FLOOR_IMMEDIACY_REASON, MEETING_FLOOR_IMPACT_REASON, NOT_SCORED_REASON, isUnscoredParts, parseStoredScoreParts, readScoreParts, scoreTooltip, scoreTotal, scorePartReasonLines, scorePartsLine } from "./lead-score.ts";

const parts = { immediacy: 4, immediacy_why: " Vote is\nTuesday. ", impact: 3, conflict: 1, novelty: 2, novelty_why: "Annual." };

describe("the four-part lead score", () => {
  it("reads four 1-5 integers and adds them", () => {
    const p = readScoreParts(parts);
    assert.ok(p);
    assert.equal(scoreTotal(p), 10);
    assert.equal(p.reasons.immediacy, "Vote is Tuesday.");
    assert.equal(p.reasons.impact, "");
  });

  it("refuses half a score", () => {
    for (const bad of [{ ...parts, conflict: 0 }, { ...parts, impact: 6 }, { ...parts, novelty: 2.5 }, { ...parts, immediacy: null }, null, [], "12"]) {
      assert.equal(readScoreParts(bad), null, JSON.stringify(bad));
    }
  });

  it("round-trips through the stored column, as text or as an object", () => {
    const p = readScoreParts(parts)!;
    assert.deepEqual(parseStoredScoreParts(JSON.stringify(p)), p);
    assert.deepEqual(parseStoredScoreParts(p), p);
    assert.equal(parseStoredScoreParts(null), null);
    assert.equal(parseStoredScoreParts("not json"), null);
  });

  it("writes the four parts as one visible line, in the desk's order", () => {
    const p = readScoreParts({ immediacy: 3, impact: 4, conflict: 1, novelty: 3 })!;
    assert.equal(scorePartsLine(p), "Immediacy 3 · Impact 4 · Conflict 1 · Novelty 3");
  });

  it("writes one reason line per part that has a reason, skipping an empty one", () => {
    const p = readScoreParts({
      immediacy: 3,
      impact: 4,
      conflict: 1,
      novelty: 3,
      immediacy_why: "The vote is Tuesday.",
      conflict_why: "",
      novelty_why: "Not routine.",
    })!;
    assert.deepEqual(scorePartReasonLines(p), [
      "Immediacy: The vote is Tuesday.",
      "Novelty: Not routine.",
    ]);
  });

  it("says the parts and the reasons in the Queue tooltip", () => {
    assert.equal(scoreTooltip(12, null), "Newsworthiness 12/20");
    assert.equal(
      scoreTooltip(10, readScoreParts(parts)),
      "Newsworthiness 10/20\nImmediacy 4 · Impact 3 · Conflict 1 · Novelty 2\nImmediacy: Vote is Tuesday.\nNovelty: Annual.",
    );
  });

  /*
    Walk 465, fault 2: a meeting lead the model did not score stored every part
    as 2 with the same "no model was available" reason, and the desk drew
    "Score 8/20" and "Immediacy 2 · …" beside four "Not scored" lines. Those
    numbers are the desk's fallback, not a score, so every reader of the parts
    must say "Not scored" instead.
  */
  it("never draws the no-model fallback as a real score", () => {
    const unscored = {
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
    assert.equal(isUnscoredParts(unscored), true);
    assert.equal(isUnscoredParts(readScoreParts(parts)), false);
    assert.equal(
      scorePartsLine(unscored),
      "Immediacy Not scored · Impact Not scored · Conflict Not scored · Novelty Not scored",
    );
    assert.deepEqual(scorePartReasonLines(unscored), [], "the reason is said once, not four times");
    assert.equal(scoreTooltip(8, unscored), NOT_SCORED_REASON);

    // A council fallback carries the floor's own reasons on two parts; it is
    // still a desk fallback, not a model score.
    const councilFallback = {
      immediacy: 4,
      impact: 4,
      conflict: 2,
      novelty: 2,
      reasons: {
        immediacy: MEETING_FLOOR_IMMEDIACY_REASON,
        impact: MEETING_FLOOR_IMPACT_REASON,
        conflict: NOT_SCORED_REASON,
        novelty: NOT_SCORED_REASON,
      },
    };
    assert.equal(isUnscoredParts(councilFallback), true);
    // A real model score the floor raised keeps its own reasons and is scored.
    assert.equal(
      isUnscoredParts({
        ...councilFallback,
        reasons: {
          ...councilFallback.reasons,
          conflict: "One resident objected.",
          novelty: "First vote on the rules.",
        },
      }),
      false,
    );
  });
});

describe("the scan reply", () => {
  const lead = { headline: "Council votes on rents", why: "A vote.", topic: "council", source_urls: [], evidence: "x" };
  const run = (l: Record<string, unknown>) => parseScanResult({ leads: [{ ...lead, ...l }] }, ["council"]).leads[0]!;

  it("files the sum of the parts as the newsworthiness and keeps the parts", () => {
    const got = run({ score: parts, newsworthiness: 3 });
    assert.equal(got.newsworthiness, 10);
    assert.equal(got.scoreParts?.conflict, 1);
  });

  it("still reads a plain 0-20 newsworthiness when no valid parts came", () => {
    const got = run({ score: { immediacy: 4 }, newsworthiness: 12 });
    assert.equal(got.newsworthiness, 12);
    assert.equal(got.scoreParts, null);
    assert.equal(run({}).newsworthiness, 0);
  });
});
