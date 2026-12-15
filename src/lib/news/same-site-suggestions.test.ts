import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SAME_SITE_BACKLOG_PER_SITE_CAP,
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
const older = Array.from({ length: 5 }, (_, i) => ({
  id: 200 + i,
  url: `https://www.example-brief.test/p/older-${i}`,
  title: `Older issue ${i}`,
}));
const plan: SameSiteSuggestionPlan = {
  ownerBySite: new Map([["example-brief.test", 7]]),
  waitingBySite: new Map([["example-brief.test", waiting]]),
  olderBySite: new Map([["example-brief.test", older]]),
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

  it("fills the per-site cap with recent suggestions before any older backlog page", () => {
    const picked = suggestionsToRead(plan, { id: 7, url: "https://example-brief.test/" }, [], 0);
    assert.deepEqual(picked.map((p) => p.id), [100, 101, 102, 103, 104, 105]);
    assert.ok(!picked.some((p) => p.id >= 200));
  });

  it("reads up to two older suggestions after recent ones, newest of the older first", () => {
    const smallPlan: SameSiteSuggestionPlan = {
      ownerBySite: new Map([["example-brief.test", 7]]),
      waitingBySite: new Map([["example-brief.test", waiting.slice(0, 1)]]),
      olderBySite: new Map([["example-brief.test", older]]),
    };
    const picked = suggestionsToRead(smallPlan, { id: 7, url: "https://example-brief.test/" }, [], 0);
    assert.deepEqual(picked.map((p) => p.id), [100, 200, 201]);
    assert.equal(picked.length - 1, SAME_SITE_BACKLOG_PER_SITE_CAP);
  });

  it("still enforces the per-site cap overall when recent pages leave room for backlog", () => {
    const tightPlan: SameSiteSuggestionPlan = {
      ownerBySite: new Map([["example-brief.test", 7]]),
      waitingBySite: new Map([["example-brief.test", waiting.slice(0, 5)]]),
      olderBySite: new Map([["example-brief.test", older]]),
    };
    const picked = suggestionsToRead(tightPlan, { id: 7, url: "https://example-brief.test/" }, [], 0);
    assert.equal(picked.length, SAME_SITE_PER_SITE_CAP);
    assert.deepEqual(picked.map((p) => p.id), [100, 101, 102, 103, 104, 200]);
  });

  it("skips an older backlog page the source already carried", () => {
    const smallPlan: SameSiteSuggestionPlan = {
      ownerBySite: new Map([["example-brief.test", 7]]),
      waitingBySite: new Map([["example-brief.test", []]]),
      olderBySite: new Map([["example-brief.test", older]]),
    };
    const picked = suggestionsToRead(
      smallPlan,
      { id: 7, url: "https://example-brief.test/" },
      ["https://example-brief.test/p/older-0/"],
      0,
    );
    assert.deepEqual(picked.map((p) => p.id), [201, 202]);
  });
});

describe("sameSiteCoverageNote", () => {
  it("says nothing when nothing was read and names the pages when something was", () => {
    assert.equal(sameSiteCoverageNote([]), "");
    assert.match(sameSiteCoverageNote(["https://a.test/p/1", "https://a.test/p/2"]), /Also read 2 new pages suggested on this website: https:\/\/a\.test\/p\/1, https:\/\/a\.test\/p\/2\./);
  });
});
