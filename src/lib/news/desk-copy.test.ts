// guards: government records could be downgraded to discovery clues.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { NewsroomPlace } from "./lead-match.ts";
import {
  buildInvestigationActivity,
  blockedDigBannerText,
  cameBackLabel,
  COMPARE_CURRENT_LABEL,
  COMPARE_HEADING,
  COMPARE_PRIOR_LABEL,
  composeZeroLeadSummary,
  scanSummaryForDisplay,
  duplicateKillReason,
  killedAsDuplicateNote,
  killRecordLine,
  KILL_THIS_ONE_LABEL,
  BULK_START_NOTE,
  PUBLISHED_TAKE_OFF_CONFIRM,
  PUBLISHED_TAKE_OFF_OPENER,
  MOVE_TO_NEW_LABEL,
  PRINTED_TAB_NOTE,
  ALL_TAB_NOTE,
  queueTabCountText,
  movedToNewNote,
  printedDuplicateLine,
  REOPEN_PRIOR_LABEL,
  reopenedPriorNote,
  DEVELOPING_LABEL,
  storyLeadSectionLabel,
  storyHeaderSectionLabel,
  editorError,
  editorActionError,
  editorDraftError,
  editorFetchError,
  editorKindLabel,
  editorPauseReason,
  editorPauseIsPageFailure,
  editorScanError,
  scanCliNotFoundNote,
  editorStatus,
  flakyFailureCopy,
  followUpsRailCopy,
  headlineFromUrl,
  humanFrontierLabel,
  investigationRoundLabel,
  investigationStopKind,
  keepsFailingNote,
  kindFromSourceUrl,
  tierFromKind,
  topicFromText,
  looksLikeInternalSummary,
  looksLikeValidationDump,
  nearDuplicate,
  openLeads,
  plainEditorText,
  plainFinding,
  plainSystemCopy,
  progressLine,
  clockFromLocalTime,
  dailyScheduleLabel,
  scanCountsLine,
  scanCoverageLine,
  parseFailedSources,
  failedSourcesLine,
  scanZeroWhy,
  scanRowLine,
  scanRunningLine,
  sourceErrorKind,
  sourceLineFromUrl,
  titlesOverlap,
  collapsePrintedDuplicates,
  draftHasLanded,
  expectedDraftJobHasLanded,
  recoverExpectedDraftJobId,
  workingLeads,
  workingQueueEmptyCopy,
  worthItemOnDesk,
  signalsToReviewCount,
  worthTitle,
  recordKindFromUrl,
  excerptForEditor,
  deskTakenLoginCopy,
  createEditorCopy,
  inviteMessage,
  resurfacedSummarySentence,
  scanDecisionsSentence,
  resolveDraftJobState,
  recoveringDraftCopy,
  DRAFT_JOB_STALE_AFTER_SECONDS,
  redditFeedLabel,
  redditFeedStatusLabel,
  redditResultHeadline,
  elapsedLabel,
  redditPostStateLabel,
  buildScanUserMessage,
  editorTitle,
  leadHeadlineForDisplay,
  isWebAddress,
  scanSourceCoverageAge,
  mergeFocusSelection,
  suggestFocusLeads,
  validationFieldLabel,
} from "./desk-copy.ts";
import { darkOpenInput, importStoriesInput, reportingNotesInput } from "./request-input.ts";
import { STALE_RUNNING_SECONDS } from "./jobs.ts";
import { presentWorthItem, rankWorthItems } from "./worth-a-look.ts";

const PDF =
  "https://assets.bouldercounty.gov/wp-content/uploads/2025/02/2022-048-rst-td3-transportation-extension-o.100pct.pdf";

describe("resurfacedSummarySentence (QA-1: a merge is never invisible)", () => {
  it("names the first discarded candidate's headline so a merge is reviewable", () => {
    const sentence = resurfacedSummarySentence({
      resurfacedKilled: 1,
      resurfacedOpen: 0,
      firstDiscardedHeadline: "Council votes on $250,000 library roof repair contract at Sept. 10 meeting",
    });
    assert.match(sentence, /^1 lead matched a story you already killed/);
    assert.match(sentence, /— e\.g\. 'Council votes on \$250,000 library roof repair contract at Sept\. 10 meeting'\.$/);
  });

  it("says nothing extra with no headline (back-compat: the field is optional)", () => {
    const sentence = resurfacedSummarySentence({ resurfacedKilled: 2, resurfacedOpen: 1 });
    assert.equal(
      sentence,
      "2 leads matched stories you already killed and were stamped, not refiled; 1 matched an open lead.",
    );
  });

  it("returns empty when nothing resurfaced, even with a headline present", () => {
    assert.equal(
      resurfacedSummarySentence({ resurfacedKilled: 0, resurfacedOpen: 0, firstDiscardedHeadline: "x" }),
      "",
    );
  });

  it("truncates a very long discarded headline rather than blowing out the summary", () => {
    const long = "A".repeat(400);
    const sentence = resurfacedSummarySentence({
      resurfacedKilled: 0,
      resurfacedOpen: 1,
      firstDiscardedHeadline: long,
    });
    assert.ok(sentence.length < 200);
  });

  // QA-1 round 3: matchStrength's "possible" tier files a lead linked to an
  // existing one instead of stamping or discarding it -- the summary sentence
  // must say so, and, when it does, also say how many more were filed with no
  // match at all so the editor gets the full breakdown in one place.
  describe("QA-1 round 3: possible-match and filed-new counts", () => {
    it("adds a bit for possibleMatched, singular", () => {
      const sentence = resurfacedSummarySentence({ resurfacedKilled: 0, resurfacedOpen: 0, possibleMatched: 1 });
      assert.equal(sentence, "1 filed and marked maybe-same-as an existing lead.");
    });

    it("adds a bit for possibleMatched, plural", () => {
      const sentence = resurfacedSummarySentence({ resurfacedKilled: 0, resurfacedOpen: 0, possibleMatched: 3 });
      assert.equal(sentence, "3 filed and marked maybe-same-as existing leads.");
    });

    it("combines strong, possible, and filedNew bits in one sentence", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 1,
        resurfacedOpen: 0,
        possibleMatched: 2,
        filedNew: 4,
        firstDiscardedHeadline: "Council votes on $250,000 library roof repair contract at Sept. 10 meeting",
      });
      assert.match(sentence, /^1 lead matched a story you already killed and was stamped, not refiled; /);
      assert.match(sentence, /2 filed and marked maybe-same-as existing leads/);
      assert.match(sentence, /4 filed as new/);
      assert.match(sentence, /— e\.g\. 'Council votes on \$250,000 library roof repair contract at Sept\. 10 meeting'\.$/);
    });

    it("stays silent when nothing resurfaced or possibly-matched, even if filedNew is set -- an ordinary scan is not worth a sentence", () => {
      const sentence = resurfacedSummarySentence({ resurfacedKilled: 0, resurfacedOpen: 0, filedNew: 5 });
      assert.equal(sentence, "");
    });

    it("omitting possibleMatched/filedNew entirely reproduces the exact pre-round-3 output (back-compat)", () => {
      const sentence = resurfacedSummarySentence({ resurfacedKilled: 2, resurfacedOpen: 1 });
      assert.equal(
        sentence,
        "2 leads matched stories you already killed and were stamped, not refiled; 1 matched an open lead.",
      );
    });
  });

  // FC18: the example title beside "N filed as new" is drawn from the FIRST
  // DISCARDED candidate -- a story the run matched as a repeat -- so it could be
  // a title that was never filed. The 2026-10-11 walk read a grand-reopening
  // headline there that was not in the newest filed set. The example is now
  // only printed when it is one of the headlines the run actually filed; when
  // it is not, it is dropped and the note says so in plain words.
  describe("FC18: the example title must be one of the leads this scan filed", () => {
    it("keeps the example when the headline was filed", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 0,
        resurfacedOpen: 1,
        firstDiscardedHeadline: "Council votes on the library roof repair contract",
        filedHeadlines: [
          "Crews start road work on Main Street",
          "Council votes on the library roof repair contract",
        ],
      });
      assert.match(sentence, /— e\.g\. 'Council votes on the library roof repair contract'\.$/);
    });

    it("drops the example and says why when the headline was not filed", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 0,
        resurfacedOpen: 1,
        firstDiscardedHeadline: "Longmont Museum Sets Oct. 17 Grand Reopening After Nearly $10M Expansion",
        filedHeadlines: ["Crews start road work on Main Street", "The clerk's office closes Friday"],
      });
      assert.doesNotMatch(sentence, /Longmont Museum/, "an unfiled title must not be shown as a filed example");
      assert.doesNotMatch(sentence, /e\.g\./);
      assert.match(sentence, /No example title was available from the leads this scan filed\./);
    });

    it("drops the example when the filed set is empty", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 1,
        resurfacedOpen: 0,
        firstDiscardedHeadline: "Council votes on the library roof repair contract",
        filedHeadlines: [],
      });
      assert.doesNotMatch(sentence, /e\.g\./);
    });

    it("still prints the example when no filed set is passed (back-compat: the field is optional)", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 1,
        resurfacedOpen: 0,
        firstDiscardedHeadline: "Council votes on the library roof repair contract",
      });
      assert.match(sentence, /— e\.g\. 'Council votes on the library roof repair contract'\.$/);
    });
  });

  // Unit AK item 1: a same-run merge is a change to how many leads exist, so
  // the summary has to say it rather than leave the editor to notice that two
  // AI-returned leads produced one row.
  describe("Unit AK item 1: mergedSameScan", () => {
    it("speaks even when nothing resurfaced -- a merge is never invisible", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 0,
        resurfacedOpen: 0,
        mergedSameScan: 1,
      });
      assert.equal(
        sentence,
        "one story was found twice in this scan and kept as one lead, with both sources.",
      );
    });

    it("counts more than one merge", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 0,
        resurfacedOpen: 0,
        mergedSameScan: 2,
      });
      assert.match(sentence, /^2 stories were each found twice in this scan/);
    });

    it("combines with the resurfaced and possible bits", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 1,
        resurfacedOpen: 0,
        possibleMatched: 1,
        mergedSameScan: 1,
      });
      assert.match(sentence, /^1 lead matched a story you already killed/);
      assert.match(sentence, /; 1 filed and marked maybe-same-as an existing lead; /);
      assert.match(sentence, /one story was found twice in this scan/);
    });

    it("omitting mergedSameScan reproduces the pre-AK output (back-compat)", () => {
      assert.equal(
        resurfacedSummarySentence({ resurfacedKilled: 2, resurfacedOpen: 1 }),
        "2 leads matched stories you already killed and were stamped, not refiled; 1 matched an open lead.",
      );
    });
  });

  // Scan quality round 2, item 4: the run summary must always say what the pass
  // dropped and stamped when above zero. The dev run of 2026-10-03 reported no
  // counts at all because the model's paragraph filled the summary budget and
  // the desk's sentence was cut off the end; this sentence is written first and
  // the paragraph gives way (see `scanRunSummary` in ./desk.ts).
  describe("scanDecisionsSentence (round-2 item 4: counts are never silent)", () => {
    it("names the dropped and stamped counts in one short plain sentence", () => {
      const sentence = scanDecisionsSentence({
        standingPageDropped: 2,
        noEventDropped: 1,
        repeatsStamped: 3,
        firstDroppedReason: {
          headline: "Longmont Public Library Lists Regular Hours",
          reason: "title names a directory/index page, not an event",
        },
      });
      assert.match(sentence, /^This scan left out 2 standing pages and 1 non-event/);
      assert.match(sentence, /— e\.g\. 'Longmont Public Library Lists Regular Hours': title names a directory\/index page, not an event/);
      assert.match(sentence, /; stamped 3 repeats onto stories already in the paper\.$/);
    });

    it("speaks when only repeats were stamped -- the dev run's own case", () => {
      // On the dev scan the only decisions above zero were the stamped repeats;
      // the sentence has to carry them with no drops to lean on.
      const sentence = scanDecisionsSentence({
        standingPageDropped: 0,
        noEventDropped: 0,
        repeatsStamped: 8,
      });
      assert.equal(sentence, "This scan stamped 8 repeats onto stories already in the paper.");
    });

    it("says nothing when every count is zero", () => {
      assert.equal(
        scanDecisionsSentence({ standingPageDropped: 0, noEventDropped: 0, repeatsStamped: 0 }),
        "",
      );
    });

    it("uses the singular for a count of one", () => {
      const sentence = scanDecisionsSentence({
        standingPageDropped: 1,
        noEventDropped: 0,
        repeatsStamped: 1,
      });
      assert.equal(sentence, "This scan left out 1 standing page; stamped 1 repeat onto stories already in the paper.");
    });

    it("carries the count even when no example headline came through", () => {
      const sentence = scanDecisionsSentence({
        standingPageDropped: 2,
        noEventDropped: 0,
        repeatsStamped: 0,
      });
      assert.equal(sentence, "This scan left out 2 standing pages.");
    });
  });

  // Unit AK item 2: a finding filed against a killed lead is a filing, not a
  // stamp, so the summary must not read as "nothing to see" -- and it must not
  // be counted as an ordinary new lead either (desk.ts subtracts it from
  // filedNew, and that subtraction is only honest if the bit below is printed).
  describe("Unit AK item 2: developingFiled", () => {
    it("says a killed story came back with new facts, in plain words", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 0,
        resurfacedOpen: 0,
        developingFiled: 1,
      });
      assert.equal(
        sentence,
        "1 story you killed came back with new facts — filed held for review, linked to what you killed.",
      );
    });

    it("counts more than one, and never calls them 'new'", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 0,
        resurfacedOpen: 0,
        developingFiled: 2,
      });
      assert.match(sentence, /^2 stories you killed came back with new facts/);
      assert.doesNotMatch(sentence, /filed as new/);
    });

    it("sits alongside the stamp bit -- a repeat and a development in one run", () => {
      const sentence = resurfacedSummarySentence({
        resurfacedKilled: 1,
        resurfacedOpen: 0,
        developingFiled: 1,
      });
      assert.match(sentence, /^1 lead matched a story you already killed and was stamped, not refiled; /);
      assert.match(sentence, /1 story you killed came back with new facts/);
    });

    it("omitting developingFiled reproduces the pre-AK output (back-compat)", () => {
      assert.equal(
        resurfacedSummarySentence({ resurfacedKilled: 0, resurfacedOpen: 0, mergedSameScan: 1 }),
        "one story was found twice in this scan and kept as one lead, with both sources.",
      );
    });
  });
});

describe("editor copy", () => {
  it("turns a raw PDF URL into a human headline", () => {
    const title = headlineFromUrl(PDF);
    assert.match(title, /transportation extension/i);
    assert.doesNotMatch(title, /^https?:/i);
    assert.doesNotMatch(title, /100pct|o\.100/i);
    assert.match(sourceLineFromUrl(PDF), /Boulder County/);
  });

  it("translates API 403 into an editor error, not a dump", () => {
    const msg = editorError("xAI API error 403");
    assert.ok(msg);
    assert.doesNotMatch(msg!, /xAI API error 403/);
    assert.match(msg!, /unavailable|Keep digging/i);
  });

  it("does not dump a setCookie crash as editor copy", () => {
    const msg = editorError(
      "Cannot destructure property 'setCookie' of '(intermediate value)' as it is undefined.",
    );
    assert.ok(msg);
    assert.match(msg!, /Start digging again/i);
    assert.doesNotMatch(msg!, /setCookie/);
  });

  it("does not show a TypeError as editor copy", () => {
    const msg = editorError("Cannot read properties of undefined (reading 'ok')");
    assert.ok(msg);
    assert.doesNotMatch(msg!, /Cannot read properties/i);
    assert.match(msg!, /Keep investigating/i);
  });

  it("does not dump Research failed as the editor message", () => {
    const msg = editorError("Research failed");
    assert.ok(msg);
    assert.doesNotMatch(msg!, /^Research failed$/i);
    assert.match(msg!, /still on the file/i);
    assert.match(msg!, /Keep investigating/i);
  });

  it("labels investigation status in English", () => {
    assert.equal(editorStatus("investigating"), "Looking now");
    assert.equal(editorStatus("paused"), "Stopped — more to read");
    assert.equal(editorKindLabel("reopened"), "Showed up again");
    assert.equal(editorStatus("mystery-status"), "On the desk");
  });

  it("strips engine tokens from still-unopened labels", () => {
    assert.equal(humanFrontierLabel("frontier: Costco rebate cap"), "Costco rebate cap");
    assert.equal(humanFrontierLabel("hop: packet PDF"), "packet PDF");
    assert.doesNotMatch(humanFrontierLabel("frontier: next hop"), /frontier/i);
  });

  // guards: a raw database failure could be printed as the file's pause reason
  it("explains unreadable record text without printing the database error", () => {
    const rawDatabaseError = 'invalid byte sequence for encoding "UTF8": 0x00';
    const msg = editorPauseReason(rawDatabaseError);
    assert.equal(msg, "The page had no readable text");
    assert.equal(editorPauseIsPageFailure(rawDatabaseError), true);
    assert.equal(editorPauseReason("page fetch returned 503 server error"), "The page could not be read");
    assert.equal(editorPauseReason("page returned a 200 response with an empty body"), "The page had no readable text");
    assert.equal(editorPauseReason("site refused the request (403)"), "The site refused the request");
    const activity = buildInvestigationActivity([
      { id: "server", at: "2026-10-08T12:00:00Z", kind: "capture", title: "Council notice", outcome: "HTTP 500", httpStatus: 500 },
      { id: "empty", at: "2026-10-08T12:01:00Z", kind: "capture", title: "Meeting packet", outcome: "empty", httpStatus: 200 },
      { id: "blocked", at: "2026-10-08T12:02:00Z", kind: "capture", title: "Budget page", outcome: "blocked", httpStatus: 403 },
    ]);
    assert.deepEqual(activity.map((line) => line.text), [
      "Could not open Council notice: The page could not be read",
      "Could not open Meeting packet: The page had no readable text",
      "Could not open Budget page: The site refused the request",
    ]);
    assert.ok(activity.every((line) => line.tone === "failure"));
  });

  // guards: an editor could follow outdated guidance on the Dark Desk
  it("explains a stop after a round without hop or frontier", () => {
    const msg = editorPauseReason(
      "Hop budget 5 reached with 65 frontier item(s) still open. Budget pauses work; evidence exhaustion would close it.",
    );
    assert.ok(msg);
    assert.match(msg!, /65 open follow-up entries remain/);
    assert.match(msg!, /Click Keep investigating/);
    assert.match(msg!, /Click Keep investigating/);
    assert.doesNotMatch(msg!, /Click Keep digging/);
    assert.match(msg!, /not an error/i);
    assert.doesNotMatch(msg!, /frontier/i);
    assert.doesNotMatch(msg!, /\bhop\b/i);
    assert.doesNotMatch(msg!, /budget/i);
  });

  it("does not say 'that is normal' when the batch was mostly blocked (Dark Desk F6)", () => {
    const raw =
      "Hop budget 5 reached with 65 frontier item(s) still open. Budget pauses work; evidence exhaustion would close it.";
    const normal = editorPauseReason(raw, { total: 10, ok: 8 });
    assert.match(normal!, /that is normal/i);

    const mostlyBlocked = editorPauseReason(raw, { total: 10, ok: 3 });
    assert.ok(mostlyBlocked);
    assert.doesNotMatch(mostlyBlocked!, /that is normal/i);
    assert.match(mostlyBlocked!, /7 of 10/);
    assert.match(mostlyBlocked!, /blocks, paywalls, or empty pages/i);
    assert.match(mostlyBlocked!, /Click Keep investigating/);
  });

  it("defaults to the normal reassurance when no capture stats are given", () => {
    const raw = "Hop budget 5 reached with 12 frontier item(s) still open.";
    const msg = editorPauseReason(raw);
    assert.match(msg!, /that is normal/i);
  });

  it("does not treat a heuristic hop dump as a reader-facing summary", () => {
    assert.equal(looksLikeInternalSummary("Heuristic hop: 3 searches, 4 fetches, 14 frontier items."), true);
    assert.equal(looksLikeInternalSummary("Opened from Dark Desk."), true);
    assert.equal(looksLikeInternalSummary("The city moved the transportation extension from 2024 into 2026."), false);
  });

  it("progresses from started to rounds without hop or frontier", () => {
    const start = progressLine({
      running: true,
      status: "investigating",
      hops: 0,
      budget: 5,
      artifacts: 0,
      searches: 0,
      claims: 0,
    });
    assert.match(start, /Searching records/);
    const mid = progressLine({
      running: true,
      status: "investigating",
      hops: 2,
      budget: 5,
      artifacts: 4,
      searches: 3,
      claims: 1,
    });
    assert.match(mid, /2 rounds completed · up to 5 per run/);
    assert.doesNotMatch(mid, /\bhop\b/i);
    assert.doesNotMatch(mid, /frontier/i);
    const paused = progressLine({
      running: false,
      status: "paused",
      hops: 5,
      budget: 5,
      artifacts: 4,
      searches: 3,
      claims: 0,
    });
    assert.match(paused, /more still to open/i);
    assert.doesNotMatch(paused, /\bhop\b/i);
  });

  it("does not present cumulative rounds as a per-run fraction", () => {
    assert.equal(investigationRoundLabel(10, 5), "10 rounds completed · up to 5 per run");
    assert.equal(investigationRoundLabel(1, 5), "1 round completed · up to 5 per run");
    assert.doesNotMatch(investigationRoundLabel(10, 5), /10\s+of\s+5/i);
  });

  it("translates engine dumps into English", () => {
    const run = plainSystemCopy("Hops 5. Artifacts 34. Open frontier 149.");
    assert.match(run, /5 rounds/);
    assert.match(run, /34 records/);
    assert.match(run, /149 things still to open/);
    assert.doesNotMatch(run, /frontier|artifacts|\bhops?\b/i);
    const finding = plainFinding("Document changed: https://youtube.com/@CityofLongmont");
    assert.match(finding, /YouTube|different/i);
    assert.doesNotMatch(finding, /Document changed/i);
  });

  // guards: a reported fact or source sentence could be rewritten as engine jargon
  it("translates engine terms only on system lines", () => {
    const source = "The artifact made two hops in 2024; the claim was $60,000.";
    assert.equal(plainEditorText(source), source);
    assert.equal(plainFinding(source), source);

    const raw = "The engine saved 1 artifact after 2 hops. Click Keep digging to continue.";
    const pause = editorPauseReason(raw)!;
    assert.match(pause, /1 record/);
    assert.match(pause, /2 rounds/);
    assert.match(pause, /Click Keep investigating/);
    assert.doesNotMatch(pause, /artifact|hops?|Keep digging/i);

    const [activity] = buildInvestigationActivity([{
      id: "system-failure",
      at: "2026-10-08T12:00:00Z",
      kind: "run-stop",
      failed: true,
      failureReason: raw,
    }]);
    assert.match(activity!.text, /1 record/);
    assert.match(activity!.text, /2 rounds/);
    assert.match(activity!.text, /Click Keep investigating/);
    assert.doesNotMatch(activity!.text, /artifact|hops?|Keep digging/i);
  });
});

describe("Worth a Look presentation", () => {
  it("renders a human-readable title instead of a raw URL", () => {
    const ranked = rankWorthItems({
      frontier: [
        {
          label: PDF,
          kind: "url",
          why: "Attachment/document link on https://bouldercounty.gov/government/budget-and-finance/impuesto-sobre-las-ventas-y-uso",
          status: "reopened",
          closed_reason: "Reopened from resolved: materially new evidence. Prior: Fetched.",
        },
      ],
    });
    const card = presentWorthItem(ranked[0]!);
    assert.doesNotMatch(card.title, /^https?:/i);
    assert.doesNotMatch(card.title, /https?:/i);
    assert.match(card.title, /transportation extension/i);
    assert.equal(card.badge, "Showed up again");
    assert.doesNotMatch(card.why, /resolved|Prior: Fetched|frontier|Previously parked/i);
    assert.doesNotMatch(card.happened, /Previously parked|https?:/i);
    assert.match(card.happened, /Boulder County|encountered this again/i);
    assert.match(card.question, /new evidence|miss/i);
    assert.match(card.seed, /assets.bouldercounty.gov/);
  });

  it("moves a started card off To look at once an investigation exists", () => {
    assert.equal(
      titlesOverlap("Transportation Extension document", "Transportation Extension document"),
      true,
    );
    assert.equal(
      worthItemOnDesk(
        { id: "frontier:url:pdf", title: "Transportation Extension document" },
        [{ title: "Transportation Extension document" }],
      ),
      true,
    );
    assert.equal(
      worthItemOnDesk(
        { id: "x", title: "Water quality report overdue" },
        [{ title: "Transportation Extension document" }],
      ),
      false,
    );
    assert.equal(
      worthItemOnDesk({ id: "claimed", title: "Anything" }, [], ["claimed"]),
      true,
    );
  });

  it("counts Signals to review the same way the Dark Desk screen does", () => {
    /*
      Dec 5 2026 walk: the nav badge said "Dark Desk 0" (it counted open
      files) while the card and /desk/dark both said "Signals to review 5".
      The badge now prints this count over the same worth-a-look rows.
    */
    const items = [
      { id: "anomaly:1", title: "Water quality report overdue" },
      { id: "anomaly:2", title: "Transportation Extension document" },
      { id: "anomaly:3", title: "Budget office removed" },
    ];
    assert.equal(signalsToReviewCount(items, [{ title: "Transportation Extension document" }]), 2);
    assert.equal(signalsToReviewCount(items, []), 3);
  });

  it("labels a captured PDF as a document an editor can read", () => {
    assert.equal(
      recordKindFromUrl(
        "https://assets.bouldercounty.gov/wp-content/uploads/2025/02/2022-048-rst-td3-transportation-extension-o.100pct.pdf",
      ),
      "PDF",
    );
    assert.match(excerptForEditor("Council approved the contract Tuesday. ".repeat(20)), /…$/);
  });

  it("keeps published leads off the working queue and open pile", () => {
    const rows = [
      { status: "new" },
      { status: "drafted" },
      { status: "held" },
      { status: "killed" },
      { status: "published" },
      { status: "published" },
    ];
    assert.equal(workingLeads(rows).length, 4);
    /*
      FB6, owner report 7a. This was 3 (held counted as open work). A held lead
      is set aside, not being worked, and the owner could see it in the Open
      count on both Today and the Queue.
    */
    assert.equal(openLeads(rows).length, 2);
    assert.ok(workingLeads(rows).every((l) => l.status !== "published"));
    assert.ok(
      openLeads(rows).every(
        (l) => l.status !== "published" && l.status !== "killed" && l.status !== "held",
      ),
    );
  });

  it("does not say run the first scan after a timed-out writing pass", () => {
    const copy = workingQueueEmptyCopy({
      publishedCount: 5,
      lastScan: { leads_created: 0, sources_fetched: 34, error: "xAI request timed out" },
    });
    assert.match(copy, /nothing open/i);
    assert.match(copy, /5 already on the paper/i);
    assert.match(copy, /34 sources/i);
    assert.match(copy, /timed out/i);
    assert.doesNotMatch(copy, /first scan/i);
    assert.doesNotMatch(copy, /xAI/i);
  });

  it("translates fetch failures into editor English", () => {
    assert.equal(editorFetchError("Fetch failed (404)"), "That page is gone or empty.");
    assert.equal(editorFetchError("That host could not be resolved"), "That address could not be found.");
    assert.equal(editorFetchError("Fetch failed (429)"), "The site asked us to slow down.");
    assert.doesNotMatch(editorFetchError("Fetch failed (403)") ?? "", /403/);
  });

  it("names social fetch failures the way the wire should", () => {
    assert.match(
      editorFetchError("Fetch failed (400)", "https://www.facebook.com/longmontcolorado") ?? "",
      /Facebook refused the request \(400\)/,
    );
    assert.match(
      editorFetchError("Fetch failed (403)", "https://x.com/longmontgov") ?? "",
      /X refused the request \(403\)/,
    );
    assert.equal(sourceErrorKind({ url: "https://www.facebook.com/x", tier: "C", kind: "signal" }), "flaky");
    assert.equal(sourceErrorKind({ url: "https://www.longmontcolorado.gov/council", tier: "A", kind: "official" }), "official");
    assert.match(flakyFailureCopy(8), /8 social & discovery sources didn't answer/);
  });

  it("translates a scan timeout into editor English, not Dark Desk copy", () => {
    const msg = editorScanError("xAI request timed out");
    assert.ok(msg);
    assert.match(msg, /writing pass timed out/i);
    assert.match(msg, /no new leads/i);
    assert.doesNotMatch(msg, /xAI/);
    assert.doesNotMatch(msg, /Keep digging/);
  });

  it("names how long the desk actually waited when the provider reports it", () => {
    const msg = editorScanError("Claude Code request timed out after 150s, 0 bytes out");
    assert.ok(msg);
    assert.match(msg, /writing pass timed out after 150s/i);
    assert.match(msg, /no new leads/i);
    assert.doesNotMatch(msg, /Claude Code/);
  });

  it("falls back to the sourceless sentence when no duration is reported", () => {
    const msg = editorScanError("xAI request timed out");
    assert.ok(msg);
    assert.equal(
      msg,
      "The writing pass timed out after the sources were fetched. No new leads were filed. Run the scan again.",
    );
  });

  it("translates a draft timeout into editor English, not Dark Desk copy", () => {
    const msg = editorDraftError("xAI request timed out");
    assert.ok(msg);
    assert.match(msg!, /did not finish in time/i);
    assert.match(msg!, /Draft with AI again/i);
    assert.doesNotMatch(msg!, /xAI/);
    assert.doesNotMatch(msg!, /Keep digging/);
    assert.doesNotMatch(msg!, /scan/i);
    const gateway = editorDraftError("504");
    assert.match(gateway!, /Draft with AI again/i);
    const cookie = editorDraftError(
      "Cannot destructure property 'setCookie' of '(intermediate value)' as it is undefined.",
    );
    assert.match(cookie!, /Sign-in hiccup/i);
    assert.doesNotMatch(cookie!, /setCookie/);
  });

  it("classifies Dark Desk stops without a new column", () => {
    assert.equal(
      investigationStopKind({
        status: "paused",
        pause_reason: "Hop budget 5 reached with 19 frontier item(s) still open.",
      }),
      "round",
    );
    assert.equal(
      investigationStopKind({ status: "paused", pause_reason: "xAI API error 403" }),
      "error",
    );
    assert.equal(investigationStopKind({ status: "open", pause_reason: null }), null);
  });

  it("thickens thin worth-a-look titles and leaves real ones alone", () => {
    assert.match(
      worthTitle({
        title: "Meeting",
        happened: "The DDA calendar gained a one-item special meeting for Thursday: a downtown parking garage land swap.",
        why: "A special meeting posted with the minimum 72 hours of notice usually means a deadline.",
      }),
      /DDA calendar/i,
    );
    assert.equal(
      worthTitle({ title: "July special-meeting minutes are gone from the clerk portal", happened: "x", why: "y" }),
      "July special-meeting minutes are gone from the clerk portal",
    );
  });

  it("says filed nothing on a zero-lead scan", () => {
    assert.equal(scanCountsLine({ sources_fetched: 41, leads_created: 0, sources_proposed: 0 }), "41 fetched · filed nothing");
    assert.match(
      scanZeroWhy({ leads_created: 0, sources_fetched: 41, summary: "Nothing crossed the filing bar.", error: null }) ?? "",
      /filing bar/,
    );
    assert.match(composeZeroLeadSummary({ fetched: 41, changed: 2 }), /Nothing crossed the filing bar/);
    assert.match(composeZeroLeadSummary({ fetched: 41, changed: 2 }), /39 pages matched/);
  });

  /*
    The Sources rail's "Runs" line (Unit CZ-long-lists).

    The drawing draws a schedule there, and the point of these is that it is a
    SCHEDULE: the policy's `localTime` is a wall clock on the paper, so 06:00
    has to come out "6:00 a.m." whatever the machine reading it thinks the time
    is. A locale-driven formatter is exactly what would break that.
  */
  it("prints the drawn schedule for the default daily scan", () => {
    assert.equal(
      dailyScheduleLabel({ enabled: true, paused: false, localTime: "06:00" }),
      "Every day, 6:00 a.m.",
    );
  });

  it("reads the policy's wall clock, not the reader's clock", () => {
    assert.equal(clockFromLocalTime("06:00"), "6:00 a.m.");
    assert.equal(clockFromLocalTime("00:05"), "12:05 a.m.");
    assert.equal(clockFromLocalTime("12:00"), "12:00 p.m.");
    assert.equal(clockFromLocalTime("13:30"), "1:30 p.m.");
    assert.equal(clockFromLocalTime("23:59"), "11:59 p.m.");
    assert.equal(clockFromLocalTime(" 07:15 "), "7:15 a.m.");
  });

  it("follows a schedule the owner moved, and says so when there is no run", () => {
    assert.equal(
      dailyScheduleLabel({ enabled: true, paused: false, localTime: "17:45" }),
      "Every day, 5:45 p.m.",
    );
    assert.equal(dailyScheduleLabel({ enabled: false, paused: false, localTime: "06:00" }), "Off");
    assert.equal(dailyScheduleLabel({ enabled: true, paused: true, localTime: "06:00" }), "Paused");
  });

  it("falls back to the drawn line when the policy cannot be read, and never prints NaN", () => {
    assert.equal(dailyScheduleLabel(null), "Every day, 6:00 a.m.");
    assert.equal(clockFromLocalTime(""), "");
    assert.equal(clockFromLocalTime("6pm"), "6pm");
    assert.equal(clockFromLocalTime("25:00"), "25:00");
    assert.equal(clockFromLocalTime("06:99"), "06:99");
  });

  it("flags a queue lead that covers a printed piece", () => {
    const dup = nearDuplicate(
      { headline: "Neighbors' traffic study missing from Bohn Farm staff report", topic: "development" },
      [
        {
          slug: "bohn-farm-rezoning",
          headline: "Bohn Farm rezoning heads to planning board with staff blessing",
          topic: "development",
          published_at: "2026-08-19T12:00:00Z",
        },
      ],
    );
    assert.ok(dup);
    assert.equal(dup!.slug, "bohn-farm-rezoning");
    assert.equal(dup!.headline, "Bohn Farm rezoning heads to planning board with staff blessing");
  });

  it("does not flag a killed lead as covering an unrelated printed piece on city/month furniture alone (real case 2026-09-02)", () => {
    const printed = [
      {
        slug: "permit-counter-dark-wednesdays",
        headline: "Longmont's permit counter goes dark Wednesday mornings starting Sept. 2",
        topic: "civic",
        published_at: "2026-08-30T12:00:00Z",
      },
    ];
    assert.equal(
      nearDuplicate(
        { headline: "Deadline: Longmont's 2026 Community Satisfaction Survey closes Sept. 7", topic: "civic-survey" },
        printed,
      ),
      null,
    );
    assert.equal(
      nearDuplicate(
        {
          headline:
            "Council books two executive sessions in eight days — Sept. 22 and Sept. 29 — with packets already posted",
          topic: "council",
        },
        printed,
      ),
      null,
    );
  });

  it("still flags a killed lead that really is the printed story reworded, same topic and real proper nouns", () => {
    const printed = [
      {
        slug: "svvsd-bond-vote",
        headline: "SVVSD board approves Boulder bond measure for November ballot",
        topic: "schools",
        published_at: "2026-08-28T12:00:00Z",
      },
    ];
    const dup = nearDuplicate(
      { headline: "Boulder bond measure headed to voters after SVVSD board approval", topic: "schools" },
      printed,
    );
    assert.ok(dup);
    assert.equal(dup!.slug, "svvsd-bond-vote");
  });

  /**
   * U26 (2026-09-30): the owner's Queue. A lead about the Supreme Court
   * hearing Boulder County's climate suit was chipped "Looks already printed:
   * Boulder County Proclaims Hispanic and Latinx Heritage Month, Listing
   * Longmont's Oct. 24 Day of the Dead Celebration" -- two county stories in
   * one section, sharing a place and a month and nothing else. The pair came
   * through here (desk-leads' chip is `nearDuplicate`), not through the lead
   * matcher: it shared two capitalised words the stoplist did not name, which
   * is all "two proper nouns" ever asked. Restoring the Longmont-only
   * stoplist makes the first of these chip again.
   */
  describe("U26: a shared place and month is not a shared story", () => {
    /** The production paper's own place: the chip is decided with the
     * newsroom's words (U26b), so these run as that newsroom. */
    const LONGMONT: NewsroomPlace = { city: "Longmont", state: "Colorado", county: "Boulder" };

    /** Same section on both sides, since the section is part of what the
     * owner's pair had in common. */
    function chipFor(leadHeadline: string, printedHeadline: string, place: NewsroomPlace = LONGMONT) {
      return nearDuplicate(
        { headline: leadHeadline, topic: "council" },
        [
          {
            slug: "county-piece",
            headline: printedHeadline,
            topic: "council",
            published_at: "2026-09-29T12:00:00Z",
          },
        ],
        place,
      );
    }

    it("does not chip the owner's pair across two Boulder County stories", () => {
      assert.equal(
        chipFor(
          "U.S. Supreme Court to Hear Boulder County Climate Suit Oct. 5",
          "Boulder County Proclaims Hispanic and Latinx Heritage Month, Listing Longmont's Oct. 24 Day of the Dead Celebration",
        ),
        null,
      );
    });

    it("does not chip two county items whose only shared subject-shaped word is 'officials'", () => {
      // The raw title overlap here is real -- boulder, county, officials,
      // longmont all appear on both sides -- which is exactly why raw overlap
      // cannot be what decides this chip.
      assert.equal(
        chipFor(
          "Boulder County officials open new trailhead near Longmont Oct. 5",
          "Boulder County officials seek volunteers for Longmont cleanup Oct. 24",
        ),
        null,
      );
    });

    it("does not chip two county items whose only shared subject-shaped word is 'leaders'", () => {
      assert.equal(
        chipFor(
          "Boulder County leaders debate oil and gas rules Oct. 5",
          "Boulder County leaders celebrate Longmont artists Oct. 24",
        ),
        null,
      );
    });

    /*
      U26b: the chip is decided with the NEWSROOM's place (nearDuplicate's
      `place`), so the same two headlines are judged differently by two papers
      -- which is the point. Under a paper set up for Riverbend, "Longmont"
      and "Boulder" are somebody else's towns: names in a headline, not this
      paper's own furniture. Under Longmont's configuration they are furniture
      and the chip stays off (the test above).
    */
    it("reads the paper's own place: a Riverbend paper treats Longmont as a name, not furniture", () => {
      const riverbend: NewsroomPlace = { city: "Riverbend", state: "Oregon" };
      // Riverbend's own town is furniture there...
      assert.equal(
        chipFor(
          "Riverbend council opens the Riverbend trailhead Oct. 5",
          "Riverbend council seeks volunteers for the Riverbend cleanup Oct. 24",
          riverbend,
        ),
        null,
      );
      // ...and Longmont's is not, so a shared Longmont name is evidence to
      // THIS paper exactly as "Bohn Farm" is (the chip's two-names-and-a-
      // section rule). Nothing is guessed either way: the words come from the
      // configuration, not from this module.
      assert.ok(
        chipFor(
          "Longmont's Twin Peaks rezoning heads to council Oct. 5",
          "Longmont's Twin Peaks parking variance clears council Oct. 24",
          riverbend,
        ),
      );
    });
  });

  it("marks a YouTube watch URL as youtube kind", () => {
    assert.equal(kindFromSourceUrl("https://www.youtube.com/user/cityoflongmont"), "youtube");
    assert.equal(kindFromSourceUrl("https://www.longmontcolorado.gov/council"), "official");
    assert.equal(kindFromSourceUrl("https://www.timescall.com/2026/08/01/story/"), "news");
    assert.equal(kindFromSourceUrl("https://x.com/longmont"), "social");
    assert.equal(tierFromKind("official"), "A");
    assert.equal(tierFromKind("news"), "B");
    assert.equal(tierFromKind("social"), "C");
    /*
      Both shapes are asserted, not just the key: `topic` is the section the
      text names, `unchosen` is whether it named one at all. `topicFromText`
      now returns {topic, unchosen} (Unit P item 2) and these two texts are
      the ones the old keyword list was written for, so they must come back
      chosen.
    */
    assert.deepEqual(topicFromText("St. Vrain Valley Schools board packet"), {
      topic: "schools",
      unchosen: false,
    });
    assert.deepEqual(topicFromText("NextLight fiber upgrade"), {
      topic: "utilities",
      unchosen: false,
    });
  });

  it("collapses the Longmont quiet-zone pair, keeping the longer body", () => {
    const kept = collapsePrintedDuplicates([
      {
        headline: "Group 2 railroad quiet-zone work set to start Aug. 31",
        body: "short",
        slug: "quiet-work",
      },
      {
        headline: "Group 2 railroad quiet-zone improvements set to begin Aug. 31",
        body: "the longer printed version with more of the packet",
        slug: "quiet-improvements",
      },
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]!.slug, "quiet-improvements");
  });

  it("collapses the community-survey pair", () => {
    const kept = collapsePrintedDuplicates([
      { headline: "Longmont's 2026 community satisfaction survey closes Sept. 7", body: "aaaa" },
      { headline: "2026 community satisfaction survey open through September 7", body: "bb" },
    ]);
    assert.equal(kept.length, 1);
    assert.match(kept[0]!.headline, /closes Sept/i);
  });

  it("does not collapse Airport Vision with the Boulder County joint session", () => {
    const kept = collapsePrintedDuplicates([
      { headline: "Council books six-hour Airport Vision session Sept. 26 at 375 Airport Road" },
      { headline: "Longmont council set for joint session with Boulder County on Sept. 21" },
    ]);
    assert.equal(kept.length, 2);
  });

  it("treats a first body as landed even when the HTTP click already died", () => {
    assert.equal(
      draftHasLanded({
        hadBodyAtStart: false,
        bodyAtStart: "",
        startedAt: Date.now() - 60_000,
        draft: { body: "Council meets Tuesday.", updated_at: new Date().toISOString() },
      }),
      true,
    );
    assert.equal(
      draftHasLanded({
        hadBodyAtStart: false,
        startedAt: Date.now(),
        draft: { body: "", updated_at: new Date().toISOString() },
      }),
      false,
    );
  });

  it("treats a redraft as landed when the body changed, not by waiting out a timer", () => {
    const startedAt = Date.parse("2026-08-27T02:00:00.000Z");
    assert.equal(
      draftHasLanded({
        hadBodyAtStart: true,
        bodyAtStart: "old brief",
        startedAt,
        draft: { body: "Council meets Tuesday at 7.", updated_at: "2026-08-27T01:00:00.000Z" },
      }),
      true,
    );
    assert.equal(
      draftHasLanded({
        hadBodyAtStart: true,
        bodyAtStart: "old brief",
        startedAt,
        draft: { body: "old brief", updated_at: "2026-08-27T01:00:00.000Z" },
      }),
      false,
    );
    assert.equal(
      draftHasLanded({
        hadBodyAtStart: true,
        bodyAtStart: "old brief",
        startedAt,
        draft: { body: "old brief", updated_at: "2026-08-27T02:00:10.000Z" },
      }),
      true,
    );
  });

  it("does not land a recent unchanged draft until the expected job completes", () => {
    const input = {
      expectedJobId: 42,
      hadBodyAtStart: true,
      bodyAtStart: "old brief",
      startedAt: Date.parse("2026-08-27T02:00:04.000Z"),
      draft: { body: "old brief", updated_at: "2026-08-27T02:00:01.000Z" },
    };
    assert.equal(
      expectedDraftJobHasLanded({ ...input, job: { id: 42, status: "running" } }),
      false,
    );
    assert.equal(
      expectedDraftJobHasLanded({ ...input, job: { id: 41, status: "completed" } }),
      false,
    );
    assert.equal(
      expectedDraftJobHasLanded({ ...input, job: { id: 42, status: "completed" } }),
      true,
    );
  });

  it("recovers only a newer open job after acknowledgement is lost", () => {
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: 41,
        priorJobWasOpen: false,
        attemptInProgress: true,
        awaitingAcknowledgement: false,
        job: { id: 41, status: "completed" },
      }),
      null,
    );
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: 41,
        priorJobWasOpen: false,
        attemptInProgress: true,
        awaitingAcknowledgement: true,
        job: { id: 42, status: "running" },
      }),
      null,
    );
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: 41,
        priorJobWasOpen: false,
        attemptInProgress: true,
        awaitingAcknowledgement: false,
        job: { id: 42, status: "running" },
      }),
      42,
    );
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: 42,
        priorJobWasOpen: true,
        attemptInProgress: true,
        awaitingAcknowledgement: false,
        job: { id: 42, status: "completed" },
      }),
      42,
    );
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: 41,
        priorJobWasOpen: false,
        attemptInProgress: true,
        awaitingAcknowledgement: false,
        job: { id: 42, status: "failed" },
      }),
      42,
    );
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: null,
        priorJobWasOpen: false,
        attemptInProgress: true,
        awaitingAcknowledgement: false,
        job: { id: 42, status: "completed" },
      }),
      42,
    );
    assert.equal(
      recoverExpectedDraftJobId({
        expectedJobId: null,
        priorJobId: null,
        priorJobWasOpen: false,
        attemptInProgress: false,
        awaitingAcknowledgement: false,
        job: { id: 42, status: "completed" },
      }),
      null,
    );
  });

  it("keeps its duplicated stale window in lockstep with jobs.ts", () => {
    // desk-copy.ts cannot import jobs.ts (it opens a real DB connection at
    // module load and this file ships to the browser), so the reclaim window
    // is duplicated here. This is the tripwire if the two ever drift apart.
    assert.equal(DRAFT_JOB_STALE_AFTER_SECONDS, STALE_RUNNING_SECONDS);
  });

  it("resolveDraftJobState: fresh-running reads as drafting", () => {
    assert.equal(
      resolveDraftJobState({ status: "running", updated_at: new Date().toISOString() }),
      "drafting",
    );
  });

  it("resolveDraftJobState: a queued job also reads as drafting", () => {
    assert.equal(
      resolveDraftJobState({ status: "queued", updated_at: new Date().toISOString() }),
      "drafting",
    );
  });

  it("FA06/FC06: a job waiting in line a long time is not called recovering from a restart", () => {
    const now = Date.now();
    const longAgo = new Date(now - 60 * 60 * 1000).toISOString();
    assert.equal(resolveDraftJobState({ status: "queued", updated_at: longAgo }, now), "drafting");
  });

  it("resolveDraftJobState: a cold heartbeat on a running job reads as recovering, never as a failure prompting a re-click", () => {
    const now = Date.now();
    const staleUpdatedAt = new Date(now - (STALE_RUNNING_SECONDS + 5) * 1000).toISOString();
    assert.equal(
      resolveDraftJobState({ status: "running", updated_at: staleUpdatedAt }, now),
      "recovering",
    );
  });

  it("resolveDraftJobState: a heartbeat just inside the window still reads as drafting", () => {
    const now = Date.now();
    const freshUpdatedAt = new Date(now - (STALE_RUNNING_SECONDS - 5) * 1000).toISOString();
    assert.equal(
      resolveDraftJobState({ status: "running", updated_at: freshUpdatedAt }, now),
      "drafting",
    );
  });

  it("resolveDraftJobState: a failed job reads as failed (the only state where retry is the right advice)", () => {
    assert.equal(
      resolveDraftJobState({ status: "failed", updated_at: new Date().toISOString() }),
      "failed",
    );
  });

  it("resolveDraftJobState: a completed job reads as done", () => {
    assert.equal(
      resolveDraftJobState({ status: "completed", updated_at: new Date().toISOString() }),
      "done",
    );
  });

  it("resolveDraftJobState: no job at all reads as idle", () => {
    assert.equal(resolveDraftJobState(null), "idle");
    assert.equal(resolveDraftJobState(undefined), "idle");
  });

  it("recoveringDraftCopy never tells the editor to click Draft with AI again", () => {
    const copy = recoveringDraftCopy();
    assert.doesNotMatch(copy, /click draft with ai/i);
    assert.match(copy, /restart/i);
    assert.match(copy, /nothing was lost/i);
  });

  it("tells a claimed desk the paper is open and create is gone", () => {
    const copy = deskTakenLoginCopy();
    assert.match(copy.title, /sign-in/i);
    assert.match(copy.body, /already has an editor/i);
    assert.match(copy.body, /paper/i);
    assert.doesNotMatch(copy.body, /Create editor/i);
    assert.match(copy.api, /already has an editor/i);
  });

  /*
    UX-2 (QA-007). The owner of a claimed desk who typed the wrong password was
    shown the missing-account line: "No editor with that email. This desk is
    already claimed -- read the paper without an account." Better Auth returns
    one message for a wrong password and for an address that does not exist, so
    the screen cannot tell the two apart -- but it was choosing the wording that
    says the account is gone for both, and then sending the owner away to read
    the paper.

    The check is on the shape of the failure copy, not just its words: there is
    no missing-account string left to reach for, the one line names the pair
    that failed, and it points at the recovery code the sign-in screen renders
    below the form.
  */
  it("gives a claimed desk one honest, non-enumerating sign-in failure", () => {
    const copy = deskTakenLoginCopy();
    assert.equal(
      "unknownEmail" in copy,
      false,
      "the missing-account string is gone -- one failure line covers an unknown address and a wrong password alike",
    );
    assert.match(copy.signInFailed, /email and password/i);
    assert.match(copy.signInFailed, /don't match/i);
    assert.match(copy.signInFailed, /recovery code/i);
    for (const claim of [
      /no editor with that email/i,
      /not exist/i,
      /unknown/i,
      /already claimed/i,
      /without an account/i,
      /Create editor/i,
    ]) {
      assert.doesNotMatch(
        copy.signInFailed,
        claim,
        `a failed sign-in must not say whether the address is on this desk: ${claim}`,
      );
    }
  });

  /*
    The confirmation used to say "Really leave? The paper stays. Anyone can
    Create editor and own the desk." -- an accurate sentence about the
    mechanism that did not say what is lost. An audit walked it: the newsroom
    goes to the next stranger who opens the sign-in page, and the previous
    owner cannot get it back. So the assertions moved from naming the mechanism
    to naming the consequence.
  */
  it("names the paper Create editor CTA, and says what giving up the desk costs", () => {
    const copy = createEditorCopy();
    assert.equal(copy.paper, "Create editor");
    assert.equal(copy.leave, "Give up the desk");
    assert.match(copy.confirm, /archive/i);
    assert.match(copy.confirm, /cannot take it back/i);
    assert.match(copy.confirm, /type your email/i);
    assert.doesNotMatch(
      copy.confirm,
      /paper stays/i,
      "reassurance about the paper buried the part that matters",
    );
  });
});


describe("Opinion refusal recovery", () => {
  it("keeps the final refusal above an earlier provider quota reset", () => {
    const message = editorDraftError("Claude Code error 429: usage limit reached, resets 11:30pm (America/Denver). The selected model declined to produce the requested editorial. Nothing was filed.");
    assert.match(message!, /model declined this request/);
    assert.match(message!, /No draft was created/);
    assert.doesNotMatch(message!, /11:30|retried after|try rewording/i);
  });

  it("retains the model's reason without treating quota words inside it as a quota failure", () => {
    const message = editorDraftError("The selected model declined to produce the requested editorial: I cannot write this request. A quota reset will not change this.. Nothing was filed.");
    assert.match(message!, /I cannot write this request\. A quota reset will not change this\./);
    assert.doesNotMatch(message!, /usage limit was reached|this\.\./);
  });

  it("continues to give reset advice for an actual quota-only failure", () => {
    const message = editorDraftError("Claude Code error 429: usage limit reached, resets 11:30pm (America/Denver).")!;
    assert.match(message, /resets 11:30pm/);
    assert.match(message, /saved material is still here/i);
    assert.doesNotMatch(message, /Opinion request/);
  });

  it("recognizes the older refusal wording with terminal punctuation", () => {
    const message = editorDraftError("Claude Code declined this request.");
    assert.match(message!, /model declined this request/);
    assert.doesNotMatch(message!, /Click Draft with AI again|try rewording/);
  });
});

describe("a lapsed provider login is a sign-in problem, not a retry", () => {
  // 2026-09-02, live desk, job 41: preflight passed, the saved Claude token
  // expired before the call, and the editor was told to click again.
  const live =
    "Claude Code error (401): Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.";

  it("tells the editor to sign in to Claude Code, and names the browser login as separate", () => {
    const msg = editorDraftError(live);
    assert.ok(msg);
    assert.match(msg!, /Claude Code on this machine needs you to sign in again/);
    assert.match(msg!, /claude\.ai login in the browser is a separate login/);
    assert.match(msg!, /Clicking again before that will fail the same way/);
    assert.doesNotMatch(msg!, /did not finish/i);
    assert.doesNotMatch(msg!, /Draft with AI again/);
  });

  it("does the same for a scan, in scan words", () => {
    const msg = editorScanError(live);
    assert.ok(msg);
    assert.match(msg!, /sign in again/);
    assert.match(msg!, /run the scan again/);
    assert.doesNotMatch(msg!, /did not finish/i);
  });

  it("points at Codex when Codex is the one signed out", () => {
    const msg = editorDraftError("Codex CLI: not logged in. Run codex login.");
    assert.match(msg!, /Codex on this machine needs you to sign in again/);
    assert.doesNotMatch(msg!, /claude\.ai/);
  });

  it("still calls a timeout a timeout even when the text mentions auth", () => {
    const msg = editorDraftError("Claude Code request timed out after 150s, 0 bytes out — waiting for auth");
    assert.match(msg!, /did not finish in time/i);
  });

  it("does the same for a mid-round Dark Desk failure, not 'Keep digging'", () => {
    const msg = editorError(live);
    assert.ok(msg);
    assert.match(msg!, /sign in again/);
    assert.doesNotMatch(msg!, /Keep digging to continue/);
  });

  it("still calls a Dark Desk timeout a timeout even when the text mentions auth", () => {
    const msg = editorError("Claude Code request timed out after 150s, 0 bytes out — waiting for auth");
    assert.ok(msg);
    assert.match(msg!, /Claude Code did not answer in time/i);
    assert.doesNotMatch(msg!, /sign in again/);
  });
});

describe("walk 465, fault 3: an old CLI-missing scan row says it is fixed", () => {
  const live =
    "Claude Code CLI not found. Install it (npm i -g @anthropic-ai/claude-code) and sign in with `claude`, set CLAUDE_CLI_PAT…";

  it("adds the plain note to a row whose error is the CLI-not-found text", () => {
    assert.equal(
      scanCliNotFoundNote(live),
      "Older failure: the scan could not find the Claude Code CLI. Fixed Dec 10 (PR 464).",
    );
  });

  it("adds nothing to any other error", () => {
    assert.equal(scanCliNotFoundNote("Claude Code request timed out after 150s"), null);
    assert.equal(scanCliNotFoundNote(null), null);
  });
});

describe("Dark Desk timeout words name what timed out", () => {
  it("names a model timeout instead of blaming search or page loading", () => {
    assert.equal(
      editorError("Codex request timed out"),
      "Codex Sol 6.1 did not answer in time. What was already found is still here.",
    );
    assert.equal(
      editorError("DeepSeek v4.1 Flash 1214 request timed out after 45s"),
      "DeepSeek v4.1 Flash 1214 did not answer in time. What was already found is still here.",
    );
  });

  it("keeps the search/page sentence for a search or page timeout", () => {
    assert.equal(
      editorError("Search timed out while reading the county page"),
      "A search or page load timed out. What was already found is still here.",
    );
  });
});

describe("inviteMessage() builds the message the owner sends themselves", () => {
  it("fills in the paper name, the invited address and the real link", () => {
    const msg = inviteMessage({
      paperName: "Testerville Ledger",
      email: "someone@example.org",
      link: "https://paper.example/login?invite=abc123",
      ownerEmail: "owner@example.org",
    });
    assert.match(msg, /Testerville Ledger/);
    assert.match(msg, /someone@example\.org/);
    assert.match(msg, /https:\/\/paper\.example\/login\?invite=abc123/);
    assert.match(msg, /works once/);
    assert.match(msg, /expires in seven days/);
    assert.match(msg, /create account/i);
    assert.match(msg, /no code to type/i);
    assert.match(msg, /owner@example\.org/);
  });

  it("falls back to 'the owner' when there is no owner email on file", () => {
    const msg = inviteMessage({
      paperName: "Testerville Ledger",
      email: "someone@example.org",
      link: "https://paper.example/login?invite=abc123",
      ownerEmail: "",
    });
    assert.match(msg, /ask the owner for a new one/);
  });

  it("falls back to 'the owner' when ownerEmail is missing entirely", () => {
    const msg = inviteMessage({
      paperName: "Testerville Ledger",
      email: "someone@example.org",
      link: "https://paper.example/login?invite=abc123",
    });
    assert.match(msg, /ask the owner for a new one/);
  });
});

describe("blockedDigBannerText (Dark Desk F6)", () => {
  it("names rate-limiting as the cause and suggests a next move", () => {
    const text = blockedDigBannerText({
      total: 10,
      ok: 2,
      blocked: 7,
      empty: 1,
      dominantReason: "rate-limited",
    });
    assert.match(text, /8 of 10/);
    assert.match(text, /rate-limited \(429/i);
    assert.match(text, /not evidence there is nothing here/i);
    assert.match(text, /Keep investigating/);
  });

  it("names an app-shell page when empty captures dominate", () => {
    const text = blockedDigBannerText({
      total: 6,
      ok: 1,
      blocked: 0,
      empty: 5,
      dominantReason: "empty",
    });
    assert.match(text, /app-shell/i);
  });
});

describe("redditFeedLabel (Check r/longmont result panel)", () => {
  it("labels the new-posts feed", () => {
    assert.equal(redditFeedLabel("https://www.reddit.com/r/longmont/new/.rss", "longmont"), "r/longmont · new");
  });

  it("labels a search feed with the decoded query", () => {
    const url = "https://www.reddit.com/r/longmont/search.rss?q=city%20council%20OR%20ordinance&restrict_sr=on&sort=new";
    assert.equal(
      redditFeedLabel(url, "longmont"),
      "r/longmont · search: city council OR ordinance",
    );
  });

  it("falls back to a plain subreddit label for anything else", () => {
    assert.equal(redditFeedLabel("not a url", "longmont"), "r/longmont");
  });
});

describe("redditFeedStatusLabel (Check r/longmont result panel)", () => {
  it("reports ok", () => {
    assert.equal(redditFeedStatusLabel({ ok: true, status: 200 }), "ok");
  });
  it("reports an HTTP status on failure", () => {
    assert.equal(redditFeedStatusLabel({ ok: false, status: 404 }), "HTTP 404");
  });
  it("names rate limiting from the note", () => {
    assert.equal(
      redditFeedStatusLabel({ ok: false, status: 429, note: "rate limited, backing off" }),
      "rate limited",
    );
  });
  it("falls back to a network error with no status", () => {
    assert.equal(redditFeedStatusLabel({ ok: false, status: 0, note: "fetch failed" }), "network error");
  });
});

describe("redditResultHeadline (Check r/longmont result panel)", () => {
  it("always shows read and filed, even at zero", () => {
    assert.equal(
      redditResultHeadline({ read: 49, civic: 0, filed: 0, alreadyKnown: 0 }),
      "Read 49 posts · 0 filed as tips",
    );
  });
  it("adds civic and already-known only when nonzero", () => {
    assert.equal(
      redditResultHeadline({ read: 49, civic: 4, filed: 3, alreadyKnown: 1 }),
      "Read 49 posts · 4 looked civic · 3 filed as tips · 1 already known",
    );
  });
  it("singularizes a single post and a single tip", () => {
    assert.equal(
      redditResultHeadline({ read: 1, civic: 0, filed: 1, alreadyKnown: 0 }),
      "Read 1 post · 1 filed as tip",
    );
  });
});

describe("elapsedLabel", () => {
  it("formats mm:ss", () => {
    assert.equal(elapsedLabel(0), "0:00 elapsed");
    assert.equal(elapsedLabel(42), "0:42 elapsed");
    assert.equal(elapsedLabel(65), "1:05 elapsed");
  });
});

describe("redditPostStateLabel", () => {
  it("labels each state for the editor", () => {
    assert.equal(redditPostStateLabel("filed"), "filed");
    assert.equal(redditPostStateLabel("already-known"), "already known");
    assert.equal(redditPostStateLabel("below-line"), "below the line");
  });
});

describe("followUpsRailCopy", () => {
  // Direction A, stage 1 resilience fix: a thrown listFollowUps used to be
  // indistinguishable from a genuinely empty list on both the desk rail and
  // the story page's follow-up block -- see desk.index.tsx and
  // desk.story.$leadId.tsx, which both render this in place of the
  // list/empty-state copy whenever the follow-ups query is in error.
  it("returns null when the query has not errored, so callers fall through to their normal empty/list copy", () => {
    assert.equal(followUpsRailCopy(false), null);
  });
  it("returns a plain one-line notice when the query errored", () => {
    assert.equal(followUpsRailCopy(true), "Follow-ups could not be loaded. See the server log.");
  });
});

describe("suggestFocusLeads", () => {
  const sections = [
    { key: "government", name: "Government" },
    { key: "schools", name: "Schools" },
    { key: "health", name: "Health" },
  ];
  const lead = (id: number, topic: string, score: number, created = `2026-09-08T0${id}:00:00Z`) => ({
    id,
    topic,
    newsworthiness: score,
    created_at: created,
    status: "new",
  });

  it("keeps the strongest lead first, then adds eligible section variety without hiding the queue", () => {
    const rows = suggestFocusLeads([
      lead(1, "government", 20),
      lead(2, "schools", 18),
      lead(3, "health", 17),
      lead(4, "government", 16),
    ], sections, 3);
    assert.deepEqual(rows.map((row) => row.id), [1, 2, 3]);
  });

  it("does not promote a very weak lead only because it is from another section", () => {
    const rows = suggestFocusLeads([
      lead(1, "government", 20),
      lead(2, "schools", 19),
      lead(3, "health", 2),
      lead(4, "government", 18),
    ], sections, 4);
    assert.deepEqual(rows.map((row) => row.id), [1, 2, 4]);
  });

  it("uses existing eligible leads only and respects the five-item cap", () => {
    const rows = suggestFocusLeads([
      lead(1, "government", 10),
      { ...lead(2, "schools", 9), status: "held" },
      { ...lead(3, "health", 8), status: "killed" },
      { ...lead(4, "housing", 7), status: "published" },
      lead(5, "government", 6),
      lead(6, "schools", 5),
      lead(7, "health", 5),
    ], sections, 5);
    assert.deepEqual(rows.map((row) => row.id), [1, 5, 7, 6]);
  });

  it("drops stale and duplicate selections before adding suggestions", () => {
    assert.deepEqual(
      mergeFocusSelection([999, 2, 2], [2, 3, 4], [3, 4], 3),
      [2, 3, 4],
    );
  });

  it("chooses the strongest candidate from each section before applying the cap", () => {
    const rows = suggestFocusLeads([
      lead(1, "schools", 20),
      lead(2, "health", 19),
      lead(3, "government", 18),
      lead(4, "health", 10),
    ], [{ key: "health" }, { key: "government" }, { key: "schools" }], 3);
    assert.deepEqual(rows.map((row) => row.id), [1, 2, 3]);
  });

});

describe("buildScanUserMessage resident coverage contract", () => {
  it("asks the default scan for useful resident developments with quoted evidence and no filler", () => {
    const prompt = buildScanUserMessage({
      city: "Longmont",
      state: "CO",
      reread: false,
      memory: [],
      payload: "source text",
    });
    assert.match(prompt, /schools, libraries, community life and arts, transportation, housing, local business, health, recreation, and government/i);
    assert.match(prompt, /source-quoted facts/i);
    assert.match(prompt, /Do not refile facts in Already covered, invent new sections, or file filler/i);
    assert.match(prompt, /score rates the lead on four parts, each an integer from 1 to 5/i);
    assert.match(prompt, /immediacy \(Why now\? What changed\?\)/);
    assert.match(prompt, /novelty \(Is this new, or routine recurrence\?\)/);
    assert.match(prompt, /"score": \{"immediacy":3,/);
    assert.match(prompt, /adds the four parts into the lead's newsworthiness \(4 to 20\)/);
    assert.doesNotMatch(prompt, /"newsworthiness": \d/);
  });

  it("G26-HP-2: tells the scan to cite the story's own page, not only a list page", () => {
    const prompt = buildScanUserMessage({
      city: "Longmont",
      state: "CO",
      reread: false,
      memory: [],
      payload: "source text",
    });
    assert.match(
      prompt,
      /cite the story's own page for it, not only the list page/i,
      "the model is told to cite the story page",
    );
  });

  it("keeps a selected section's brief while requiring quoted local evidence", () => {
    const prompt = buildScanUserMessage({
      city: "Longmont",
      state: "CO",
      reread: false,
      memory: [],
      payload: "source text",
      topics: [{ key: "libraries", name: "Libraries", brief: "Library access and programs" }],
      section: { name: "Libraries", brief: "Library access and programs", instructions: "Prefer dated changes" },
    });
    assert.match(prompt, /Editor-selected section: Libraries/);
    assert.match(prompt, /source-quoted facts, local impact, and dates when present/i);
    assert.match(prompt, /invent new sections, or file filler/i);
  });

  it("passes bounded recent published context while leaving room for genuine new developments", () => {
    const prompt = buildScanUserMessage({
      city: "Longmont",
      state: "CO",
      reread: false,
      memory: [],
      published: [{
        headline: "Council approves library expansion",
        dek: "The vote adds two reading rooms.",
        source_urls: ["https://example.test/library"],
        published_at: "2026-09-01T12:00:00.000Z",
      }],
      payload: "new source text",
    });
    assert.match(prompt, /Recently published by this newsroom \(last 60 days/i);
    assert.match(prompt, /Council approves library expansion \(2026-09-01\)/);
    assert.match(prompt, /keep genuine new developments/i);
    assert.match(prompt, /https:\/\/example\.test\/library/);
  });
});


describe("scan coverage accounting (P0-3)", () => {
  it("distinguishes a clean zero-lead success from a provider failure", () => {
    const success = scanCoverageLine({
      sources_selected: 40,
      sources_attempted: 40,
      sources_fetched: 40,
      sources_failed: 0,
      sources_analyzed: 40,
      model_batches_used: 2,
      model_batches_failed: 0,
      leads_created: 0,
      error: null,
    });
    const failure = scanCoverageLine({
      sources_selected: 40,
      sources_attempted: 40,
      sources_fetched: 40,
      sources_failed: 0,
      sources_analyzed: 0,
      model_batches_used: 1,
      model_batches_failed: 1,
      leads_created: 0,
      error: "Claude Code request timed out after 150s",
    });
    assert.notEqual(success, failure, "zero-lead success and provider failure must render differently");
    assert.match(success!, /0 leads/i);
    assert.match(success!, /40/);
    assert.doesNotMatch(success!, /failed/i);
    assert.match(failure!, /provider failure/i);
    assert.match(failure!, /nothing was analyzed/i);
  });

  /*
    UNIT U24 -- WHOSE FAILURE IT WAS.

    The arm above used to fire on `error && analyzed === 0` whatever the cause,
    so a run where every source failed to FETCH was reported as a provider
    failure. On the stand-in editorial day one report carried both diagnoses in
    one paragraph: "Provider failure after 0 fetched — nothing was analyzed"
    beside "First source failed: Page had almost no readable text". No model was
    called at all. `model_batches_used` is the discriminator, and it is the same
    one the worker uses to choose that error string: zero batches means
    `buildScanBatches` produced nothing, which happens only when no source
    yielded text.
  */
  it("calls a run that never reached a model a fetch failure, never a provider one", () => {
    const fetchFailure = scanCoverageLine({
      sources_selected: 1,
      sources_attempted: 1,
      sources_fetched: 0,
      sources_failed: 1,
      sources_analyzed: 0,
      model_batches_used: 0,
      model_batches_failed: 0,
      leads_created: 0,
      error:
        "Scan fetched no source text, so no writing pass ran. First source failed: Page had almost no readable text",
    });
    assert.match(fetchFailure!, /^Fetch failure/);
    assert.match(fetchFailure!, /0 fetched/);
    assert.match(fetchFailure!, /no writing pass ran/);
    assert.doesNotMatch(
      fetchFailure!,
      /provider/i,
      "a run whose sources could not be read must never be sent to the provider",
    );
  });

  /*
    UNIT U24b -- "FETCH FAILURE" NEEDS THE FETCH TO HAVE FAILED.

    U24 split this arm on `model_batches_used === 0` and called the whole half
    "Fetch failure". A scan cancelled or errored AFTER it had read its pages but
    BEFORE the first batch was built also records zero batches, and the desk
    told its reader the FETCH had failed -- sending them to the Sources screen
    when the run had stopped between its two halves.
  */
  it("calls it stopped-before-the-writing-pass when sources WERE fetched", () => {
    const stopped = scanCoverageLine({
      sources_selected: 40,
      sources_attempted: 40,
      sources_fetched: 40,
      sources_failed: 0,
      sources_analyzed: 0,
      model_batches_used: 0,
      model_batches_failed: 0,
      leads_created: 0,
      error: "The run was stopped before its writing pass.",
    });
    assert.match(stopped!, /^Stopped before the writing pass \(40 fetched\)/);
    assert.match(stopped!, /nothing was analyzed/);
    assert.doesNotMatch(
      stopped!,
      /Fetch failure/,
      "40 pages came back; the fetch is not what failed",
    );
    assert.doesNotMatch(stopped!, /provider/i);
  });

  it("still names the provider when the batches ran and their answers were unusable", () => {
    const providerFailure = scanCoverageLine({
      sources_selected: 40,
      sources_attempted: 40,
      sources_fetched: 40,
      sources_failed: 0,
      sources_analyzed: 0,
      model_batches_used: 2,
      model_batches_failed: 2,
      leads_created: 0,
      error: "Writing pass returned no usable JSON.",
    });
    assert.match(providerFailure!, /^Provider failure/);
    assert.doesNotMatch(providerFailure!, /Fetch failure/);
  });

  it("states partial coverage plainly when some batches failed", () => {
    const partial = scanCoverageLine({
      sources_selected: 100,
      sources_attempted: 100,
      sources_fetched: 96,
      sources_failed: 4,
      sources_analyzed: 60,
      model_batches_used: 3,
      model_batches_failed: 1,
      leads_created: 5,
      error: null,
    });
    assert.match(partial!, /partial/i);
    assert.match(partial!, /60/);
    assert.match(partial!, /4/);
  });

  it("lists which sources failed, not just how many", () => {
    const failures = parseFailedSources(
      JSON.stringify([
        { id: 7, title: "City Council agenda", url: "https://example.test/agenda", error: "404" },
        { id: 9, title: "Schools board", url: "https://example.test/schools", error: "timed out" },
      ]),
    );
    assert.equal(failures.length, 2);
    assert.equal(failures[0]!.title, "City Council agenda");
    assert.match(failedSourcesLine(failures)!, /City Council agenda/);
    assert.match(failedSourcesLine(failures)!, /Schools board/);
  });

  it("returns null instead of a misleading line when a run predates coverage accounting", () => {
    const legacy = scanCoverageLine({
      sources_selected: 0,
      sources_attempted: 0,
      sources_fetched: 12,
      sources_failed: 0,
      sources_analyzed: 0,
      model_batches_used: 0,
      model_batches_failed: 0,
      leads_created: 3,
      error: null,
    });
    assert.equal(legacy, null, "a pre-migration run must not claim 0 analyzed as if it were measured");
  });
});

/*
  The plain-language rule for a failed story-page action (0.6.67, live bug).

  The editor's story page showed a raw zod array (`too_big`, maximum 200, path
  `todos,0,t`) instead of a sentence, because `setMsg(err.message)` renders
  whatever arrives. The fixtures below are REAL zod messages rather than
  hand-written ones: zod v4 pretty-prints them (`"path": [\n  0,\n  "t"\n]`),
  and a single-line fixture passed here while a real dump lost its field name.
*/
const elementDump = z.array(z.object({ t: z.string().max(200) })).safeParse([{ t: "x".repeat(227) }])
  .error!.message;

/** A real dump from the wire the user actually presses: 600 to-dos, cap 500. */
const listDump = reportingNotesInput.safeParse({
  leadId: 240,
  todos: Array.from({ length: 600 }, () => ({ t: "x", done: false, src: "machine" })),
}).error!.message;

/*
  The Import screen's own boundary, from the wire an editor presses: a paste
  past the 400,000-character cap on "Import finished stories". Both import
  calls validate client-side before the request leaves the browser, so this is
  the text the review screen's `onError` had to print (0.6.67).
*/
const importDump = importStoriesInput.safeParse({
  text: "x".repeat(400_001),
  stories: [],
}).error!.message;

/*
  The Dark Desk's paste box, capped at 200,000 characters and validated in the
  browser like every other input. `editorError` is the formatter that box goes
  through (`desk.dark.tsx`), and it used to answer a dump with
  `plainEditorText(raw)` -- its input, unchanged.
*/
const darkPasteDump = darkOpenInput.safeParse({ paste: "x".repeat(200_001) }).error!.message;

describe("a validation dump never reaches the editor", () => {
  it("knows a real zod message for what it is, and a sentence for what it is", () => {
    assert.equal(looksLikeValidationDump(elementDump), true);
    assert.equal(looksLikeValidationDump(listDump), true);
    assert.equal(looksLikeValidationDump("The desk could not save the notes."), false);
    assert.equal(looksLikeValidationDump('{"leadId":240,"saved":true}'), false);
    assert.equal(looksLikeValidationDump('{"path":"/annexation"}'), false);
    assert.equal(looksLikeValidationDump(""), false);
  });

  it("names the field the dump names, in the editor's words", () => {
    // The live dump named the first to-do's text -- the field that was too long.
    assert.equal(validationFieldLabel(elementDump), "a to-do line");
    assert.equal(validationFieldLabel(listDump), "the to-do list");
    // The Import paste is one field the editor typed, so it is named.
    assert.equal(validationFieldLabel(importDump), "the text you pasted");
    // So is the Dark Desk's paste box, whose field is spelled `paste`.
    assert.equal(validationFieldLabel(darkPasteDump), "the text you pasted");
    // A field this file does not know is named as nothing rather than guessed.
    assert.equal(validationFieldLabel('{"code":"too_big","path":["somethingElse"]}'), "");
    assert.equal(validationFieldLabel("no path here"), "");
  });

  it("answers the live dump with one sentence, and no JSON", () => {
    const said = editorActionError(elementDump, "save the notes");
    assert.ok(said);
    assert.match(said, /^The desk could not save the notes — a to-do line is longer than the desk can store\./);
    assert.match(said, /Nothing was lost/);
    for (const said2 of [editorActionError(elementDump), editorActionError(listDump, "print this story")]) {
      assert.doesNotMatch(said2 ?? "", /too_big|"path"|"code"|[{}[\]]|maximum/, "no dump, not even a piece of one");
    }
  });

  it("says which field when the dump names one, and that it was empty when that was the reason", () => {
    const empty = z.object({ headline: z.string().min(1) }).safeParse({ headline: "" }).error!.message;
    assert.match(editorActionError(empty, "save the headline") ?? "", /the headline is empty/);
    // A dump naming nothing this file knows still reads as a sentence.
    const unknown = z.object({ whatever: z.array(z.string()).max(1) }).safeParse({ whatever: ["a", "b"] }).error!.message;
    assert.match(editorActionError(unknown, "save the notes") ?? "", /one of the fields on this page is longer than the desk can store/);
  });

  it("gives the Import screen a sentence for its own paste cap, not the schema", () => {
    /*
      The last two raw renders in the desk were on Import finished stories:
      both its calls cap the paste at 400,000 characters and both validated in
      the browser, so a long paste put the pretty-printed issues array in the
      notice bar. Asserted through the real schema rather than a hand-typed
      dump, so the copy stays matched to what zod actually emits.
    */
    for (const what of ["read that text", "import those stories"]) {
      const said = editorActionError(importDump, what);
      assert.ok(said, "a dump must produce a sentence, not null");
      assert.match(said, /the text you pasted is longer than the desk can store/);
      assert.doesNotMatch(said, /too_big|"path"|"code"|[{}[\]]|maximum/, "no dump, not even a piece of one");
    }
    assert.match(editorActionError("The desk could not read that text.", "read that text") ?? "", /could not read that text/);
  });

  it("catches a dump on the Dark Desk's path too, where the copy names the paste", () => {
    /*
      `editorError` guarded every provider failure (a refusal, a quota, a
      login, a socket) but not the boundary check that throws before anything
      is called -- a dump matched none of those patterns and fell out the
      bottom as `plainEditorText(t)`, which hands its input back unchanged. The
      Dark Desk's paste box takes 200,000 characters, so this is the sentence
      it printed instead of the one below (0.6.67).
    */
    const said = editorError(darkPasteDump, "start that file");
    assert.ok(said, "a dump must produce a sentence, not null");
    assert.match(said, /could not start that file/);
    assert.match(said, /the text you pasted is longer than the desk can store/);
    assert.doesNotMatch(said, /too_big|"path"|"code"|[{}[\]]|maximum/, "no dump, not even a piece of one");
    /*
      The other refusal from the same box: `darkOpenInput` also carries the
      paste's first line as `title`, capped at 180. `title` is a leaf three
      schemas share with three different caps, so it is deliberately not
      named -- the point of this assertion is that an unnamed field is still a
      sentence and not a dump.
    */
    const longFirstLine = darkOpenInput.safeParse({
      paste: "x".repeat(181),
      title: "x".repeat(181),
    }).error!.message;
    const saidTitle = editorError(longFirstLine, "start that file");
    assert.ok(saidTitle, "a dump must produce a sentence, not null");
    assert.doesNotMatch(saidTitle, /too_big|"path"|"code"|[{}[\]]|maximum/);
    // The provider sentences are unaffected by the new guard.
    assert.match(editorError("xAI API error 403") ?? "", /Keep investigating/i);
  });

  it("turns a bare server failure into something the editor can act on", () => {
    const said = editorActionError("Unexpected Server Error", "publish");
    assert.match(said ?? "", /^The desk could not publish just now\./);
    assert.match(said ?? "", /Try again/);
    assert.match(editorActionError("Internal Server Error: status code 500", "publish") ?? "", /^The desk could not publish just now\./);
  });

  it("passes a handler's own refusal through as the sentence it already is", () => {
    const own = "This story has no section yet. Pick one and publish again.";
    assert.equal(editorActionError(own, "publish"), own);
    assert.equal(editorActionError(null), null);
    assert.equal(editorActionError("   "), null);
  });

  it("catches a dump on the drafting path too, where the copy is about the model's words", () => {
    /*
      Every pattern in editorDraftError is about what a writing model said --
      a refusal, a quota, a login. A boundary check that throws before a model
      is called matches none of them and used to fall past all of them into the
      language pass, which hands its input back unchanged. The dump then went
      to setMsg on the story page verbatim: the same bug, a different formatter.
    */
    const said = editorDraftError(elementDump);
    assert.ok(said, "a dump must produce a sentence, not null");
    assert.doesNotMatch(said, /too_big|"path"|"code"|[{}[\]]|maximum/);
    assert.match(said, /a to-do line is longer than the desk can store/);
    assert.match(said, /draft that story/);
    // The other half: real draft copy still reads as draft copy.
    assert.match(
      editorDraftError("The writing model returned nothing this pass.") ?? "",
      /returned nothing this pass/,
    );
    assert.equal(editorDraftError(""), null);
  });
});

/*
 * Unit AK items 2, 4, 6, 7 (2026-09-26): the words an editor reads about a
 * lead the desk thinks is already printed, and about a lead that was killed.
 *
 * Every one of these strings replaces something the owner could not act on:
 * "≈ PRINTED" (a badge with no story name and no button), "Possible duplicate
 * · compare" (a link into a dead end), "Nothing to draft." (a killed lead's
 * page saying nothing else) and "seen again ×3" (a count in shorthand).
 */
describe("Unit AK: duplicate and kill wording", () => {
  it("names the story the badge thinks is already printed", () => {
    assert.equal(
      printedDuplicateLine("Longmont Senior Center to begin free evening meal program Oct. 2"),
      "Looks already printed: Longmont Senior Center to begin free evening meal program Oct. 2",
    );
    // The scan's headlines carry stray whitespace; the line must not show it.
    assert.equal(printedDuplicateLine("  Housing plan advances  "), "Looks already printed: Housing plan advances");
  });

  it("records a kill as a duplicate in a sentence that carries the other headline", () => {
    assert.equal(
      duplicateKillReason("Longmont Senior Center to begin free evening meal program Oct. 2"),
      "Duplicate of Longmont Senior Center to begin free evening meal program Oct. 2",
    );
    assert.equal(duplicateKillReason(" Council OKs the budget "), "Duplicate of Council OKs the budget");
  });

  it("says the developing label in words an editor can act on", () => {
    // Item 2's wording is the brief's, verbatim -- pinned so a later copy edit
    // has to be deliberate.
    assert.equal(DEVELOPING_LABEL, "Developing: new facts on a story you killed");
  });

  it("counts a lead's returns in words, and stays silent at zero", () => {
    assert.equal(cameBackLabel(1), "Came back 1 time");
    assert.equal(cameBackLabel(3), "Came back 3 times");
    assert.equal(cameBackLabel(0), "", "a lead that never came back says nothing");
    assert.equal(cameBackLabel(null), "");
    assert.equal(cameBackLabel(undefined), "");
    // A defensive floor: the count is a counter, and a broken one must not
    // render "Came back -2 times" on a Queue row.
    assert.equal(cameBackLabel(-2), "");
  });

  it("shows when and why a lead was killed", () => {
    // A local Date so the rendered calendar day is the same in every timezone
    // the suite runs in.
    const killedAt = new Date(2026, 8, 25, 12, 0);
    assert.equal(
      killRecordLine({ killedAt, reason: "Duplicate of Council OKs the budget" }),
      "Killed Sep 25, 2026 — Duplicate of Council OKs the budget",
    );
    // Killed with a record of when but no reason.
    assert.equal(killRecordLine({ killedAt }), "Killed Sep 25, 2026 — no reason was recorded");
    assert.equal(killRecordLine({ killedAt, reason: "   " }), "Killed Sep 25, 2026 — no reason was recorded");
    // Killed with a reason but no timestamp cannot happen after migration
    // 0094, but the two columns are independent and the sentence must still
    // read.
    assert.equal(killRecordLine({ reason: "Duplicate of X" }), "Killed — Duplicate of X");
  });

  it("tells the truth about a kill the desk kept no record of", () => {
    // Every lead killed before migration 0094 has neither column. The page
    // must not render an empty line an editor would read as a bug.
    assert.equal(
      killRecordLine({}),
      "Killed before the desk started recording why — no reason was kept",
    );
    assert.equal(killRecordLine({ killedAt: null, reason: null }), killRecordLine({}));
    // A killed_at the desk cannot parse is the same as no killed_at.
    assert.equal(killRecordLine({ killedAt: "not a date" }), killRecordLine({}));
  });

  it("says a kill was undone rather than letting the record vanish", () => {
    const killedAt = new Date(2026, 8, 25, 12, 0);
    assert.equal(
      killRecordLine({ killedAt, reason: "Duplicate of Council OKs the budget", reopened: true }),
      "Reopened — it was killed Sep 25, 2026 — Duplicate of Council OKs the budget",
    );
    assert.equal(
      killRecordLine({ reopened: true }),
      "Reopened — no record of when or why it was killed",
    );
  });

  it("THT-10: a Queue tab that is still loading says so, never 0", () => {
    assert.equal(queueTabCountText(null), "loading");
    assert.equal(queueTabCountText(0), "0");
    assert.equal(queueTabCountText(301), "301");
  });

  it("THT-11: the Printed count says it is a duplicate-match count, not every published story", () => {
    assert.match(PRINTED_TAB_NOTE, /counts leads that match a story already in print/);
    assert.match(PRINTED_TAB_NOTE, /not every published story/);
  });

  it("Walk F15: the tab strip says the tabs overlap and that All is the whole ledger", () => {
    assert.match(ALL_TAB_NOTE, /The tabs overlap/);
    assert.match(ALL_TAB_NOTE, /≈ Printed is a match to a story in print/);
    assert.match(ALL_TAB_NOTE, /All also counts leads whose story is already published/);
  });

  it("THT-21: the Start line says it starts AI drafts for the ticked leads", () => {
    assert.equal(BULK_START_NOTE, "Starts AI drafts for the ticked leads.");
  });

  it("TMA-1: the Published More opener says what it does, and the confirm it opens uses the same act", () => {
    assert.equal(PUBLISHED_TAKE_OFF_OPENER, "Take off the paper");
    assert.equal(PUBLISHED_TAKE_OFF_CONFIRM, "Yes, take it off");
    assert.doesNotMatch(PUBLISHED_TAKE_OFF_OPENER, /delete/i);
  });

  it("names the Compare view's three presses in plain words", () => {
    // Item 5's labels are the brief's, verbatim -- pinned so a later copy edit
    // has to be deliberate, and so the side-by-side view cannot grow a press
    // an editor cannot read.
    assert.equal(MOVE_TO_NEW_LABEL, "Not a duplicate — move to New");
    assert.equal(KILL_THIS_ONE_LABEL, "Same story — kill this one");
    assert.equal(REOPEN_PRIOR_LABEL, "Newer facts — reopen the old one");
    // Both sides are named in words, not as "lead A" and "lead B".
    assert.equal(COMPARE_CURRENT_LABEL, "This lead");
    assert.equal(COMPARE_PRIOR_LABEL, "The lead it matched");
    assert.equal(COMPARE_HEADING, "Compare these two leads");
  });

  it("reports what each Compare press did, in the row and on the page", () => {
    assert.equal(
      killedAsDuplicateNote("Bohn Farm rezoning heads to planning board with staff blessing"),
      "Killed as a duplicate of Bohn Farm rezoning heads to planning board with staff blessing.",
    );
    // Whitespace off the scanned headline must not reach the sentence.
    assert.equal(killedAsDuplicateNote("  Council OKs the budget "), "Killed as a duplicate of Council OKs the budget.");
    assert.equal(
      movedToNewNote("Loomiller stabbing"),
      "Moved to New: Loomiller stabbing no longer claims a twin.",
    );
    assert.equal(
      reopenedPriorNote("  Juvenile altercation  "),
      "Reopened Juvenile altercation — it is back on the desk as New.",
    );
  });

  it("names the Story section only after the editor has chosen it", () => {
    assert.equal(storyLeadSectionLabel(false, "Council"), "Section not chosen");
    assert.equal(storyLeadSectionLabel(true, "Infrastructure"), "Infrastructure");
  });

  it("names the section a published story printed in, not 'Section not chosen' (DHE2-1)", () => {
    /*
      Walk E2, DHE2-1: lead 468 printed under COUNCIL and the Story header still
      read "Section not chosen". Once the article exists, its topic is the answer.
    */
    assert.equal(
      storyHeaderSectionLabel({ published: true, publishedSection: "Council", sectionChosen: false, sectionName: "Council" }),
      "Council",
    );
    assert.equal(
      storyHeaderSectionLabel({ published: true, publishedSection: "County Region", sectionChosen: true, sectionName: "Infrastructure" }),
      "County Region",
    );
  });

  it("keeps the unpublished header exactly as it was (DHE2-1)", () => {
    assert.equal(
      storyHeaderSectionLabel({ published: false, publishedSection: null, sectionChosen: false, sectionName: "Council" }),
      "Section not chosen",
    );
    assert.equal(
      storyHeaderSectionLabel({ published: false, publishedSection: null, sectionChosen: true, sectionName: "Infrastructure" }),
      "Infrastructure",
    );
  });

  it("keeps the two presses that settle a duplicate saying the same thing", () => {
    // The reason recorded by the kill and the note shown after it name the same
    // piece, with the same trimming of the scanned headline; if they ever
    // disagree the page and the Queue would tell the editor two different
    // stories about one press.
    const scanned = "  Longmont Senior Center to begin free evening meal program Oct. 2 ";
    const named = duplicateKillReason(scanned).slice("Duplicate of ".length);
    assert.equal(named, "Longmont Senior Center to begin free evening meal program Oct. 2");
    assert.ok(
      killedAsDuplicateNote(scanned).includes(named),
      "the note after the kill names the same piece, trimmed the same way",
    );
  });
});

describe("a scan run's row while it is still running (FB1b, item 2)", () => {
  /*
    THE DEFECT THIS PINS. Both scan histories drew an OPEN run with the
    FINISHED run's sentence, off counters that only exist once the receipt is
    settled:

      Partial coverage: 0 selected · 2 fetched · 0 analyzed · 0 leads.
      Nothing in the fetched pages crossed the filing bar.

    -- three claims about the end of a run, rendered thirty seconds into it.
    "0 selected" was a column nothing writes until the end, "0 analyzed" is
    true until the first batch returns, and "crossed the filing bar" is a
    verdict on a comparison nobody has made.

    So this is written as a DENY list as well as an allow list: the strings that
    must never appear on a running row are the ones the coordinator quoted back
    from the screenshot, and the mutation this defends against is putting the
    old expression back.
  */
  const FORBIDDEN = ["Partial coverage", "crossed the filing bar", "0 selected", "No sources were fetched"];

  const openRun = (over: Record<string, unknown> = {}) => ({
    finished_at: null,
    error: null,
    stalled: false,
    sources_selected: 14,
    sources_attempted: 0,
    sources_fetched: 0,
    sources_failed: 0,
    sources_analyzed: 0,
    model_batches_used: 0,
    model_batches_failed: 0,
    leads_created: 0,
    sources_proposed: 0,
    summary: null,
    ...over,
  });

  it("says it is running, with the live count and the real scope", () => {
    assert.equal(
      scanRunningLine(openRun({ sources_fetched: 3 })),
      "Running · reading sources — 3 of 14",
    );
    /*
      A source that failed was still READ, and the count says so: a watch list
      of dead links has to show the row moving, or it reads "0 of 14" for the
      whole pass. It is also the SAME number the card beside it shows -- the
      worker's per-source attempt count -- which is why a failure moves it.
    */
    assert.equal(
      scanRunningLine(openRun({ sources_fetched: 2, sources_failed: 3 })),
      "Running · reading sources — 5 of 14",
    );
    /*
      THE SCOPE IS NOT PROGRESS. `sources_attempted` is the run's
      `watchSlice.length`, written before the first fetch -- so a run that has
      read nothing arrives with attempted === selected, and the first version of
      this function counted that as "the fetch is over" and said "reading the
      pages with a model" over 2 of 14 sources. That is the bug the coordinator
      photographed, pinned here so it cannot come back.
    */
    assert.equal(
      scanRunningLine(openRun({ sources_attempted: 14, sources_fetched: 2 })),
      "Running · reading sources — 2 of 14",
    );
    // Before a single page is read the scope is already known, because the
    // worker writes `sources_selected` before it fetches. "0 fetched" with no
    // denominator was half the original complaint.
    assert.equal(scanRunningLine(openRun()), "Running · reading sources — 0 of 14");
    // Once the fetch is over, the row names the phase that is actually running.
    assert.equal(
      scanRunningLine(openRun({ sources_fetched: 12, sources_failed: 2 })),
      "Running · reading the pages with a model",
    );
    assert.equal(
      scanRunningLine(openRun({ sources_fetched: 14, model_batches_used: 1, sources_analyzed: 6 })),
      "Running · reading the pages with a model",
    );
  });

  it("never renders a finished run's verdict while the run is going", () => {
    /*
      Every phase of an open run, each one checked against the deny list. The
      fetch phase is the interesting one: it carries `sources_selected` and
      `sources_failed`, which are exactly the inputs `scanCoverageLine` turns
      into "Partial coverage: …".
    */
    const phases = [
      openRun(),
      // Every one of these carries the FULL scope in `sources_attempted`, which
      // is how the row actually looks mid-fetch -- see the note above.
      openRun({ sources_attempted: 14, sources_fetched: 1 }),
      openRun({ sources_attempted: 14, sources_fetched: 5, sources_failed: 1 }),
      openRun({ sources_attempted: 14, sources_fetched: 14 }),
      openRun({ sources_attempted: 14, sources_fetched: 14, model_batches_used: 2, sources_analyzed: 9 }),
    ];
    for (const run of phases) {
      const line = scanRowLine(run);
      for (const banned of FORBIDDEN) {
        assert.ok(
          !line.includes(banned),
          `"${banned}" must not appear on a running row: ${line}`,
        );
      }
      assert.match(line, /^Running · /, "a running row says it is running, first");
    }
  });

  it("hands a finished run to the finished sentence, unchanged", () => {
    const finished = openRun({
      finished_at: "2026-09-30T17:00:00.000Z",
      sources_attempted: 14,
      sources_fetched: 12,
      sources_failed: 2,
      sources_analyzed: 12,
      model_batches_used: 3,
      leads_created: 0,
      sources_proposed: 0,
      summary: null,
    });
    const line = scanRowLine(finished);
    assert.match(line, /^Partial coverage: 14 selected · 12 fetched · 2 failed/);
    assert.doesNotMatch(line, /^Running/);
    // A stalled run is neither running nor a result, and keeps its own words.
    assert.equal(scanRowLine({ ...finished, finished_at: null, stalled: true }), "Stalled with no result");
    // A failed run reads as the count line, with the reason on the page's own
    // error row -- which is where `editorScanError` renders it.
    assert.match(scanRowLine({ ...finished, finished_at: null, error: "Provider failure" }), /12 fetched/);
  });
});

/*
  ── SH0-2: THE "KEEPS FAILING" SENTENCE ──────────────────────────────────────
*/
describe("keepsFailingNote", () => {
  const BASE = {
    count: 3,
    lastError: "404 not found",
    url: "https://example.test/feed",
    firstFailedAt: "2026-09-28T14:00:00.000Z",
  };

  it("says how many, why and since when", () => {
    const line = keepsFailingNote(BASE);
    assert.match(line, /^3 scans in a row could not read this\./);
    assert.match(line, /Last reason: That page is gone or empty\./);
    assert.match(line, /First failed \w{3} \d{1,2}, \d{4}\.$/);
  });

  it("never says the site is broken, blocked or dead", () => {
    // The desk knows one thing -- that WE could not read the page -- and the
    // cause can be its own parser, a login wall or a DNS blip.
    const line = keepsFailingNote({ ...BASE, lastError: "403 forbidden" });
    assert.doesNotMatch(line, /broken|blocked|dead|offline/i);
    assert.match(line, /could not read this/);
  });

  it("uses the plain reason, never the raw fetch message", () => {
    const line = keepsFailingNote({ ...BASE, lastError: "Fetch failed: getaddrinfo ENOTFOUND x" });
    assert.doesNotMatch(line, /ENOTFOUND|getaddrinfo/);
    assert.match(line, /That address could not be found\./);
  });

  it("drops the date clause rather than inventing one", () => {
    assert.equal(
      keepsFailingNote({ ...BASE, firstFailedAt: null }),
      "3 scans in a row could not read this. Last reason: That page is gone or empty.",
    );
    assert.equal(
      keepsFailingNote({ ...BASE, firstFailedAt: "not a date" }),
      "3 scans in a row could not read this. Last reason: That page is gone or empty.",
    );
  });

  it("still reads as a sentence when the last error is gone", () => {
    assert.equal(
      keepsFailingNote({ count: 4, lastError: null, firstFailedAt: null }),
      "4 scans in a row could not read this.",
    );
  });

  it("counts one scan as one scan", () => {
    // Below the threshold the row never shows this, but the sentence must not
    // be ungrammatical if it ever does.
    assert.match(keepsFailingNote({ count: 1 }), /^1 scan in a row/);
  });

  it("names no place, paper or city", () => {
    // Every install reads this sentence; the source's own name and address are
    // on the row around it.
    assert.doesNotMatch(keepsFailingNote(BASE), /Longmont|Colorado|Times-Call|Leader/i);
  });
});


it("recognizes government locality hosts without trusting commercial US domains", () => {
  for (const host of ["ci.longmont.co.us", "sos.state.co.us", "co.boulder.co.us"])
    assert.equal(kindFromSourceUrl(`https://${host}/records`), "official");
  for (const host of ["shop.us", "longmont.us", "shop.co.us", "ci.longmont.co.us.example.com"])
    assert.equal(kindFromSourceUrl(`https://${host}/records`), "unclassified");
});

describe("failed draft words on the story page (THT-4)", () => {
  it("says 'meeting' only for a meeting lead", async () => {
    const { draftFailedNotSavedWords } = await import("./desk-copy.ts");
    assert.match(draftFailedNotSavedWords(true), /^The meeting draft failed/);
    const general = draftFailedNotSavedWords(false);
    assert.doesNotMatch(general, /meeting/i);
    assert.match(general, /^The draft did not finish and was not saved/);
  });
});

describe("stopped draft words on the story page (DHI-3)", () => {
  it("gives the stop as the reason, and never calls a non-meeting lead a meeting", async () => {
    const { draftNotSavedWords } = await import("./desk-copy.ts");
    const stopped = draftNotSavedWords(false, true);
    assert.match(stopped, /^Stopped\. No draft was saved\./);
    assert.doesNotMatch(stopped, /meeting/i);
    assert.doesNotMatch(stopped, /failed/i);
    // A meeting lead that was stopped also says Stopped, not "meeting draft failed".
    assert.equal(draftNotSavedWords(true, true), stopped);
    // Without a stop the old lines are unchanged, so nothing was taken away.
    assert.match(draftNotSavedWords(true, false), /^The meeting draft failed/);
    assert.match(draftNotSavedWords(false, false), /^The draft did not finish and was not saved/);
  });
});

describe("editorTitle", () => {
  it("drops the capture stamp so a meeting headline reads the same on every desk screen", () => {
    assert.equal(
      editorTitle("Historic Preservation Commission - Sept 3, 2026 (2026-09-04T12:19:51Z)"),
      "Historic Preservation Commission - Sept 3, 2026",
    );
  });
});

describe("leadHeadlineForDisplay (W467-3: old procedural meeting leads)", () => {
  it("turns lead 1801's stored Public Hearing headline into the meeting name alone", () => {
    assert.equal(
      leadHeadlineForDisplay(
        "Historic Preservation Commission - December 3, 2026: item 7 Public Hearing (2026-11-30)",
      ),
      "Historic Preservation Commission - December 3, 2026",
    );
  });

  it("turns the old roll-call, minutes and called-to-order headlines into their meeting names", () => {
    const cases: [string, string][] = [
      [
        "City Council Regular Session - October 6, 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE (2026-10-07T06:29:04Z)",
        "City Council Regular Session - October 6, 2026",
      ],
      [
        "City Council Regular Session - October 20, 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE (2026-10-21T06:52:36Z)",
        "City Council Regular Session - October 20, 2026",
      ],
      [
        "City Council Regular Session - November 3, 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE (2026-11-04)",
        "City Council Regular Session - November 3, 2026",
      ],
      [
        "Longmont Urban Renewal Authority Board - November 10, 2026: item 4 Approval of Minutes: (2026-11-13)",
        "Longmont Urban Renewal Authority Board - November 10, 2026",
      ],
      [
        "Historic Preservation Commission - November 5, 2026: item 1 Meeting Called to Order (2026-11-02)",
        "Historic Preservation Commission - November 5, 2026",
      ],
      [
        "Longmont Library Advisory Board September 21, 2026: item 2 ROLL CALL (2026-09-30)",
        "Longmont Library Advisory Board September 21, 2026",
      ],
      [
        "Arts in Public Places Commission - August 20, 2026: item 3 Corrections to July 16, 2026 minutes (2026-08-21)",
        "Arts in Public Places Commission - August 20, 2026",
      ],
    ];
    for (const [raw, expected] of cases) assert.equal(leadHeadlineForDisplay(raw), expected);
  });

  it("matches every procedural item phrase the meeting-lead rule skips", () => {
    const items = [
      "Meeting Called to Order",
      "Roll-Call",
      "Pledge of Allegiance",
      "Approval of the Minutes",
      "Inclusion Statement",
      "Approval of the Agenda",
      "Agenda Approval",
      "Adjournment",
      "Public Hearing",
      "Consent Agenda",
    ];
    for (const item of items) {
      assert.equal(
        leadHeadlineForDisplay(`City Council - May 5, 2026: item 2 ${item} (2026-05-06)`),
        "City Council - May 5, 2026",
        item,
      );
    }
  });

  it("leaves a substantive agenda item and an ordinary headline unchanged", () => {
    const substantive =
      "City Council Regular Session - December 1, 2026: item 4 Ordinance O-2026-47, second reading (2026-12-02)";
    assert.equal(leadHeadlineForDisplay(substantive), substantive);
    const ordinary = "Council votes on the 2027 budget Tuesday";
    assert.equal(leadHeadlineForDisplay(ordinary), ordinary);
  });

  it("leaves an Agenda preview lead alone", () => {
    const preview =
      "Agenda preview: City Council Regular Session - December 1, 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE (2026-12-02)";
    assert.equal(leadHeadlineForDisplay(preview), preview);
  });

  it("handles an old meeting lead whose capture date did not append a stamp", () => {
    assert.equal(
      leadHeadlineForDisplay(
        "City Council Regular Session - December 1, 2026: item 2 ROLL CALL - PLEDGE OF ALLEGIANCE",
      ),
      "City Council Regular Session - December 1, 2026",
    );
  });

  it("leaves an ordinary colon headline without a meeting date alone", () => {
    const commentary = "Council: item 2 Public Hearing drew a crowd";
    assert.equal(leadHeadlineForDisplay(commentary), commentary);
  });

  it("finds the item separator when the meeting name itself contains a colon", () => {
    assert.equal(
      leadHeadlineForDisplay(
        "Special Meeting: Budget Work Session - May 5, 2026: item 2 ROLL CALL (2026-05-06)",
      ),
      "Special Meeting: Budget Work Session - May 5, 2026",
    );
  });

  it("keeps non-procedural raw text and editorTitle's old cleanup unchanged", () => {
    const ordinary = "CITY COUNCIL APPROVES BUDGET";
    assert.equal(leadHeadlineForDisplay(ordinary), ordinary);
    const substantive =
      "City Council Regular Session - December 1, 2026: item 4 Ordinance O-2026-47, second reading (2026-12-02)";
    assert.equal(
      editorTitle(leadHeadlineForDisplay(substantive)),
      editorTitle(substantive),
      "a caller that applied editorTitle still strips the capture stamp exactly as before",
    );
  });
});

describe("scanSourceCoverageAge (F07: today is a calendar day, not 24 hours)", () => {
  it("calls a Nov. 18 read 'yesterday' just after midnight on Nov. 19", () => {
    // 7:06 a.m. Nov 18 in Denver is 14:06 UTC. 12:30 a.m. Nov 19 is 07:30 UTC.
    assert.equal(
      scanSourceCoverageAge("2026-11-18T14:06:00.000Z", Date.parse("2026-11-19T07:30:00.000Z")),
      "read 1 day ago",
    );
  });

  it("still says 'read today' before midnight on the same Denver day", () => {
    assert.equal(
      scanSourceCoverageAge("2026-11-18T14:06:00.000Z", Date.parse("2026-11-19T06:30:00.000Z")),
      "read today",
    );
  });

  it("counts whole calendar days in the paper's zone", () => {
    assert.equal(
      scanSourceCoverageAge("2026-11-16T14:06:00.000Z", Date.parse("2026-11-19T07:30:00.000Z")),
      "read 3 days ago",
    );
  });
});

describe("isWebAddress (F09: a non-web scheme is plain text)", () => {
  it("accepts http and https", () => {
    assert.equal(isWebAddress("https://example.org/list"), true);
    assert.equal(isWebAddress("http://example.org/list"), true);
    assert.equal(isWebAddress("  HTTPS://example.org "), true);
  });

  it("rejects a scheme a browser cannot open", () => {
    assert.equal(isWebAddress("hsds://townreporter-starter-list"), false);
    assert.equal(isWebAddress("mailto:editor@example.org"), false);
    assert.equal(isWebAddress(""), false);
    assert.equal(isWebAddress(null), false);
  });
});

describe("scanSummaryForDisplay (WC-4: an old mid-word cut is marked)", () => {
  it("marks the 2026-12-09 saved cut before the decisions sentence", () => {
    const summary =
      "Council approved the purchase, paid for with a nearly $50,000 State Histor " +
      "This scan left out 1 standing page; stamped 1 repeat onto stories already in the paper.";
    assert.equal(
      scanSummaryForDisplay(summary),
      "Council approved the purchase, paid for with a nearly $50,000 State Histor… " +
        "This scan left out 1 standing page; stamped 1 repeat onto stories already in the paper.",
    );
  });

  it("leaves a paragraph that already ends a sentence before the tail unchanged", () => {
    const summary =
      "Council approved the purchase, paid for with a nearly $50,000 State Historic grant. " +
      "This scan left out 1 standing page.";
    assert.equal(scanSummaryForDisplay(summary), summary);
  });

  it("leaves a summary with no tail unchanged", () => {
    const summary = "Council approved the purchase, paid for with a nearly $50,000 State Histor";
    assert.equal(scanSummaryForDisplay(summary), summary);
  });

  it("marks a cut before the meetings coverage line", () => {
    const summary = "The pass read every page and the recorder cut off mid-w " + "meetings: 4 found, 3 captured, 1 failed";
    assert.equal(
      scanSummaryForDisplay(summary),
      "The pass read every page and the recorder cut off mid-w… meetings: 4 found, 3 captured, 1 failed",
    );
  });

  it("marks a cut before the registry sentence", () => {
    const summary = "The clerk filed the notice and the record stopped at page fo " + "2 registry changes auto-published, 1 new.";
    assert.equal(
      scanSummaryForDisplay(summary),
      "The clerk filed the notice and the record stopped at page fo… 2 registry changes auto-published, 1 new.",
    );
  });
});
