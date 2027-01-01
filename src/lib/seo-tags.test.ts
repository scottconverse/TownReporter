import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { canonicalLinks, newsArticleMeta } from "./seo-tags.ts";

const saved = { site: process.env.PUBLIC_SITE_URL, auth: process.env.BETTER_AUTH_URL };

function restore(key: "PUBLIC_SITE_URL" | "BETTER_AUTH_URL", value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const story = {
  path: "/articles/a-story",
  headline: "Council votes",
  description: "What the council did.",
  publishedAt: "2026-12-30T12:00:00Z",
  section: "council",
  paperName: "TownReporter",
};

describe("search tags", () => {
  beforeEach(() => {
    process.env.PUBLIC_SITE_URL = "https://paper.example";
    delete process.env.BETTER_AUTH_URL;
  });
  afterEach(() => {
    restore("PUBLIC_SITE_URL", saved.site);
    restore("BETTER_AUTH_URL", saved.auth);
  });

  it("names the page's full public address", () => {
    assert.deepEqual(canonicalLinks("/about"), [
      { rel: "canonical", href: "https://paper.example/about" },
    ]);
    assert.deepEqual(canonicalLinks("/registry?page=2"), [
      { rel: "canonical", href: "https://paper.example/registry?page=2" },
    ]);
  });

  it("describes a story as a NewsArticle", () => {
    const [entry] = newsArticleMeta(story);
    const data = entry["script:ld+json"];
    assert.equal(data["@type"], "NewsArticle");
    assert.equal(data.headline, "Council votes");
    assert.equal(data.url, "https://paper.example/articles/a-story");
    assert.equal(data.datePublished, "2026-12-30T12:00:00.000Z");
    assert.equal("dateModified" in data, false);
    assert.deepEqual(data.image, ["https://paper.example/og.jpg"]);
  });

  it("dates a corrected story by its newest correction", () => {
    const [entry] = newsArticleMeta({
      ...story,
      corrections: [{ date: "2027-01-01T09:00:00Z" }, { date: "2026-12-31T09:00:00Z" }],
    });
    assert.equal(entry["script:ld+json"].dateModified, "2027-01-01T09:00:00.000Z");
  });

  it("leaves out a date it cannot read", () => {
    const [entry] = newsArticleMeta({ ...story, publishedAt: "not a date" });
    assert.equal("datePublished" in entry["script:ld+json"], false);
  });

  it("says nothing when no public address is set", () => {
    delete process.env.PUBLIC_SITE_URL;
    assert.deepEqual(canonicalLinks("/about"), []);
    assert.deepEqual(newsArticleMeta(story), []);
  });
});
