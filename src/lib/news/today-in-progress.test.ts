// guards: Today's "In progress" must draw exactly the stories /desk/drafts lists.
import { it } from "node:test";
import assert from "node:assert/strict";
import { todayInProgressJobs, todayOpenDraftLeadIds } from "./today-in-progress.ts";

it("leaves stories the Drafts screen no longer lists out of Today's unfinished story list", () => {
  const rows = [
    { leadId: 461, kind: "draft", headline: "RTD Opens Feedback", status: "completed" },
    { leadId: 462, kind: "draft", headline: "Council Sets a Hearing", status: "completed" },
    { leadId: 463, kind: "scan", headline: null, status: "running" },
  ];

  assert.deepEqual(
    todayInProgressJobs(rows, new Set([462])).map((row) => row.leadId),
    [462],
  );
});

/*
  Dec 5 2026 walk: draft 861 was published (article 602), /desk/drafts showed
  one story, and Today still drew five "Draft saved. Review it before
  publishing." cards because its separate leads read had failed and closed
  nothing. The strip now takes /desk/drafts' own rows as the allow-list, so a
  story the Drafts screen does not list cannot be drawn as in progress.
*/
it("Today draws only the leads /desk/drafts still lists", () => {
  const drafts = [{ lead_id: 3 }];
  const jobs = [
    { leadId: 1, kind: "draft", status: "completed" }, // published; not on Drafts
    { leadId: 2, kind: "draft", status: "completed" }, // published; not on Drafts
    { leadId: 3, kind: "draft", status: "completed" }, // still a draft
    { leadId: 4, kind: "reconcile", status: "completed" }, // its lead is published
  ];
  assert.deepEqual(
    todayInProgressJobs(jobs, todayOpenDraftLeadIds(drafts)).map((row) => row.leadId),
    [3],
  );
});
