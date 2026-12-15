import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SAME_SITE_PER_SITE_CAP,
  sameSiteCoverageNote,
  suggestionsToRead,
  type SameSiteSuggestionPlan,
} from "./same-site-suggestions.ts";

const waiting = Array.from({ length: 9 }, (_, i) => ({
  id: 100 + i,
  url: `https://www.example-brief.test/p/issue-${i}`,
  title: `Issue ${i}`,
}));
const plan: SameSiteSuggestionPlan = {
  ownerBySite: new Map([["example-brief.test", 7]]),
  waitingBySite: new Map([["example-brief.test", waiting]]),
};

describe("suggestionsToRead", () => {
  it("gives the owner of the website at most the per-site cap, newest first", () => {
    const picked = suggestionsToRead(plan, { id: 7, url: "https://example-brief.test/" }, [], 0);
    assert.equal(picked.length, SAME_SITE_PER_SITE_CAP);
    assert.deepEqual(picked.map((p) => p.id), [100, 101, 102, 103, 104, 105]);
  });

  it("gives a source that does not own the website nothing", () => {
    assert.deepEqual(suggestionsToRead(plan, { id: 8, url: "https://example-brief.test/news" }, [], 0), []);
  });

  it("counts what the scan already took for the site", () => {
    const picked = suggestionsToRead(plan, { id: 7, url: "https://example-brief.test/" }, [], 4);
    assert.equal(picked.length, SAME_SITE_PER_SITE_CAP - 4);
  });

  it("skips a page the source already carried, even when the address differs only by a trailing slash", () => {
    const picked = suggestionsToRead(
      plan,
      { id: 7, url: "https://example-brief.test/" },
      ["https://example-brief.test/p/issue-0/"],
      0,
    );
    assert.ok(!picked.some((p) => p.id === 100));
    assert.equal(picked.length, SAME_SITE_PER_SITE_CAP);
  });
});

describe("sameSiteCoverageNote", () => {
  it("says nothing when nothing was read and names the pages when something was", () => {
    assert.equal(sameSiteCoverageNote([]), "");
    assert.match(sameSiteCoverageNote(["https://a.test/p/1", "https://a.test/p/2"]), /Also read 2 new pages suggested on this website: https:\/\/a\.test\/p\/1, https:\/\/a\.test\/p\/2\./);
  });
});
