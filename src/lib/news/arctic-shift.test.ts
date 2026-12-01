import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { setFetchImplForTests } from "./fetch-url.ts";
import {
  arcticShiftCommentsUrl,
  arcticShiftPostIdsUrl,
  arcticShiftPostsUrl,
  isSafeSubredditName,
  parseArcticShiftComments,
  parseArcticShiftPosts,
  redditThreadId,
} from "./arctic-shift.ts";
import {
  fetchArcticShiftComments,
  fetchArcticShiftPosts,
  rateLimitWaitMs,
  resetArcticShiftPacing,
} from "./arctic-shift.server.ts";
import { readSubredditThroughArchive } from "./reddit.server.ts";
import { ARCTIC_SHIFT_ATTRIBUTION, redditAnomaly } from "./reddit.ts";
import { redditSourceNote } from "./desk-copy.ts";

/**
 * Fixtures are invented, not recorded: no real usernames, no real post text.
 * They mirror the archive's shape — `{ data, error }`, posts with
 * `permalink`/`created_utc`/`selftext`, a comment tree that nests `replies`.
 */

const SUB = "inventedtown";

function postsPayload(posts: unknown[]): string {
  return JSON.stringify({ data: posts });
}

const CIVIC_POST = {
  id: "abc123",
  name: "t3_abc123",
  title: "Council votes on a $2.1M street repair contract",
  permalink: "/r/inventedtown/comments/abc123/council_votes_on_contract/",
  author: "a_resident",
  created_utc: 1_790_000_000,
  score: 42,
  upvote_ratio: 0.93,
  num_comments: 7,
  selftext: "The council meets Tuesday about the street repair contract and the budget.",
};

const SMALL_TALK = {
  id: "def456",
  title: "Best pizza in town?",
  permalink: "/r/inventedtown/comments/def456/best_pizza/",
  author: "another_resident",
  created_utc: 1_790_000_100,
  score: 5,
  num_comments: 20,
  selftext: "",
};

function commentsPayload(comments: unknown[]): string {
  return JSON.stringify({ data: comments });
}

const nativeSetTimeout = setTimeout;

/** Step a fake clock while letting promise/stream jobs drain between ticks. */
async function finish<T>(work: Promise<T>): Promise<T> {
  let settled = false;
  const result = work.then(
    (value) => {
      settled = true;
      return { value };
    },
    (error: unknown) => {
      settled = true;
      return { error };
    },
  );
  for (let i = 0; i < 4000 && !settled; i++) {
    await setImmediate();
    mock.timers.tick(100);
  }
  assert.ok(settled, "the archive request must settle within the bounded fake clock");
  const outcome = await result;
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

describe("arctic-shift pure parsing", () => {
  it("maps an archive post into the desk's RedditPost shape", () => {
    const parsed = parseArcticShiftPosts(JSON.parse(postsPayload([CIVIC_POST])), SUB);
    assert.equal(parsed.error, null);
    assert.equal(parsed.items.length, 1);
    const post = parsed.items[0]!;
    assert.equal(post.title, CIVIC_POST.title);
    assert.equal(post.url, "https://www.reddit.com/r/inventedtown/comments/abc123/council_votes_on_contract/");
    assert.equal(post.author, "a_resident");
    assert.equal(post.sourceAdapter, "arctic-shift");
    assert.equal(post.redditScore, 42);
    assert.equal(post.upvoteRatio, 0.93);
    assert.equal(post.reportedCommentCount, 7);
    assert.equal(post.updated, new Date(1_790_000_000 * 1000).toISOString());
    assert.match(post.fullText ?? "", /street repair contract/);
  });

  it("treats a null data field as no posts, with the archive's error", () => {
    const parsed = parseArcticShiftPosts({ data: null, error: "not found" }, SUB);
    assert.equal(parsed.items.length, 0);
    assert.equal(parsed.error, "not found");
  });

  it("drops removed and deleted posts before scoring", () => {
    const parsed = parseArcticShiftPosts(
      JSON.parse(
        postsPayload([
          { ...CIVIC_POST, id: "gone1", author: "[deleted]" },
          { ...CIVIC_POST, id: "gone2", selftext: "[removed]" },
          { ...CIVIC_POST, id: "gone3", removed_by_category: "moderator" },
          { ...CIVIC_POST, id: "gone4", author: "[removed]" },
          CIVIC_POST,
        ]),
      ),
      SUB,
    );
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]!.title, CIVIC_POST.title);
    assert.equal(parsed.skipped, 4);
  });

  it("dedupes on the permalink and rebuilds it from the id when absent", () => {
    const duplicate = { ...CIVIC_POST, id: "dup999", permalink: CIVIC_POST.permalink };
    const noPermalink = { ...SMALL_TALK, permalink: undefined };
    const parsed = parseArcticShiftPosts(JSON.parse(postsPayload([CIVIC_POST, duplicate, noPermalink])), SUB);
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0]!.url, "https://www.reddit.com/r/inventedtown/comments/abc123/council_votes_on_contract/");
    assert.equal(parsed.items[1]!.url, "https://www.reddit.com/r/inventedtown/comments/def456/");
  });

  it("refuses an unsafe subreddit name before building a URL", () => {
    for (const bad of ["../etc", "town/../x", "a b", "x?y=1", "https://evil.example", "", "abcdefghijklmnopqrstuvwxyz"]) {
      assert.equal(isSafeSubredditName(bad), false, bad);
      assert.throws(() => arcticShiftPostsUrl(bad), /Unsafe subreddit name/);
    }
    assert.equal(isSafeSubredditName("wa"), true, "two-letter state subreddits are real");
    assert.equal(arcticShiftPostsUrl("Longmont").startsWith("https://arctic-shift.photon-reddit.com/api/posts/search?"), true);
  });

  it("bounds the thread id and builds fixed-origin URLs", () => {
    assert.equal(redditThreadId("https://www.reddit.com/r/inventedtown/comments/abc123/slug/"), "abc123");
    assert.equal(redditThreadId("https://example.com/r/x/comments/abc123/"), null);
    assert.equal(arcticShiftCommentsUrl("abc123").includes("limit=9999"), true);
    assert.equal(arcticShiftPostIdsUrl("abc123").includes("ids=t3_abc123"), true);
    assert.throws(() => arcticShiftCommentsUrl("../x"), /Unsafe Reddit post id/);
  });

  it("flattens a nested comment tree, drops removed comments and sorts best first", () => {
    // The archive wraps each comment as `{ kind: "t1", data }` and nests replies
    // in a Listing, as Reddit's own tree does.
    const parsed = parseArcticShiftComments(
      JSON.parse(
        commentsPayload([
          {
            kind: "t1",
            data: {
              author: "one",
              score: 2,
              body: "lower score",
              replies: { kind: "Listing", data: { children: [{ kind: "t1", data: { author: "two", score: 9, body: "a reply" } }] } },
            },
          },
          { kind: "t1", data: { author: "[deleted]", score: 0, body: "[removed]", replies: "" } },
          { author: "three", score: 5, body: "middle", replies: "" },
        ]),
      ),
    );
    assert.deepEqual(
      parsed.items.map((c) => c.bodyText),
      ["a reply", "middle", "lower score"],
    );
    assert.equal(parsed.skipped, 1);
  });

  it("returns no comments for null data", () => {
    const parsed = parseArcticShiftComments({ data: null, error: "Timeout. Maybe slow down a bit" });
    assert.equal(parsed.items.length, 0);
    assert.match(parsed.error ?? "", /slow down/);
  });
});

describe("arctic-shift reader pacing and retries", () => {
  const starts: number[] = [];
  let active = 0;
  let maxActive = 0;

  function transport(handler: (call: number, url: string) => Response | Promise<Response>) {
    let call = 0;
    setFetchImplForTests(async (url) => {
      call += 1;
      starts.push(Date.now());
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        return await handler(call, url.toString());
      } finally {
        active -= 1;
      }
    });
  }

  beforeEach(() => {
    starts.length = 0;
    active = 0;
    maxActive = 0;
    mock.method(dns, "lookup", async () => [{ address: "203.0.113.10", family: 4 }]);
    syncBuiltinESMExports();
    mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    mock.method(performance, "now", () => Date.now());
    resetArcticShiftPacing();
  });
  afterEach(() => {
    setFetchImplForTests(null);
    resetArcticShiftPacing();
    mock.timers.reset();
    mock.restoreAll();
    globalThis.setTimeout = nativeSetTimeout;
    syncBuiltinESMExports();
  });

  it("keeps two archive requests at least eight seconds apart and never overlaps them", async () => {
    transport(() => new Response(postsPayload([CIVIC_POST])));
    await finish(Promise.all([fetchArcticShiftPosts(SUB), fetchArcticShiftPosts(SUB)]));
    assert.equal(starts.length, 2);
    assert.ok(starts[1]! - starts[0]! >= 8_000, `offsets ${starts.map((n) => n - starts[0]!)}`);
    assert.equal(maxActive, 1);
  });

  it("retries one 422 slow-down after a wait, then succeeds", async () => {
    transport((call) =>
      call === 1
        ? new Response(JSON.stringify({ error: "Timeout. Maybe slow down a bit" }), { status: 422 })
        : new Response(postsPayload([CIVIC_POST]), { status: 200 }),
    );
    const read = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(read.report.ok, true);
    assert.equal(read.posts.length, 1);
    assert.equal(starts.length, 2);
    assert.ok(starts[1]! - starts[0]! >= 8_000, "the retry must not go out at once");
  });

  it("stops after a second 422 rather than retrying again", async () => {
    transport(() => new Response(JSON.stringify({ error: "Timeout. Maybe slow down a bit" }), { status: 422 }));
    const read = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(read.report.ok, false);
    assert.equal(read.report.status, 422);
    assert.equal(starts.length, 2, "at most one retry");
  });

  it("waits for X-RateLimit-Reset when it is within a minute, then retries", async () => {
    transport((call) =>
      call === 1
        ? new Response("{}", { status: 429, headers: { "x-ratelimit-reset": "30" } })
        : new Response(postsPayload([CIVIC_POST]), { status: 200 }),
    );
    const read = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(read.report.ok, true);
    assert.ok(starts[1]! - starts[0]! >= 30_000, `waited ${starts[1]! - starts[0]!}ms`);
  });

  it("stops instead of waiting when X-RateLimit-Reset is over a minute", async () => {
    transport(() => new Response("{}", { status: 429, headers: { "x-ratelimit-reset": "120" } }));
    const read = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(read.report.ok, false);
    assert.equal(read.report.stopped, true);
    assert.equal(starts.length, 1);
    assert.match(read.report.reason, /try again later/);
  });

  it("reports an empty or failed read honestly", async () => {
    transport(() => new Response(JSON.stringify({ data: null, error: "nope" }), { status: 200 }));
    const read = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(read.report.ok, false);
    assert.match(read.report.reason, /nope/);
  });

  it("reads comments through the paced queue", async () => {
    transport(() => new Response(commentsPayload([{ author: "one", score: 3, body: "a reply" }])));
    const read = await finish(fetchArcticShiftComments("abc123"));
    assert.equal(read.report.ok, true);
    assert.deepEqual(read.comments.map((c) => c.bodyText), ["a reply"]);
  });
});

describe("arctic-shift reads a subreddit as a source", () => {
  beforeEach(() => {
    mock.method(dns, "lookup", async () => [{ address: "203.0.113.10", family: 4 }]);
    syncBuiltinESMExports();
    mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    mock.method(performance, "now", () => Date.now());
    resetArcticShiftPacing();
  });
  afterEach(() => {
    setFetchImplForTests(null);
    resetArcticShiftPacing();
    mock.timers.reset();
    mock.restoreAll();
    globalThis.setTimeout = nativeSetTimeout;
    syncBuiltinESMExports();
  });

  it("reads the listing once, then comments for the strongest thread only", async () => {
    const requested: string[] = [];
    setFetchImplForTests(async (url) => {
      const href = url.toString();
      requested.push(href);
      if (href.includes("/api/posts/search")) {
        return new Response(postsPayload([SMALL_TALK, CIVIC_POST]));
      }
      return new Response(commentsPayload([{ author: "one", score: 4, body: "the detour signs are up" }]));
    });
    const read = await finish(readSubredditThroughArchive(SUB, 1));
    assert.equal(requested.length, 2);
    assert.match(requested[0]!, /\/api\/posts\/search\?/);
    assert.match(requested[1]!, /\/api\/comments\/tree\?link_id=abc123/);
    assert.equal(read.posts[0]!.title, CIVIC_POST.title, "best civic lead first");
    assert.equal(read.posts[0]!.comments?.[0]?.bodyText, "the detour signs are up");
    assert.equal(read.posts[0]!.coverage, "partial");
    assert.equal(read.report.adapter, "arctic-shift");
    assert.match(read.report.reason, /never complete/);
  });

  it("keeps the posts when the comment read fails, and says so", async () => {
    setFetchImplForTests(async (url) => {
      if (url.toString().includes("/api/posts/search")) return new Response(postsPayload([CIVIC_POST]));
      return new Response("{}", { status: 500 });
    });
    const read = await finish(readSubredditThroughArchive(SUB, 1));
    assert.equal(read.posts.length, 1);
    assert.equal(read.incomplete, true);
    assert.equal(read.report.enriched, 0);
  });
});

describe("arctic-shift tips and notes", () => {
  it("puts the archive attribution on a filed tip", () => {
    const anomaly = redditAnomaly(
      {
        title: CIVIC_POST.title,
        url: "https://www.reddit.com/r/inventedtown/comments/abc123/council_votes_on_contract/",
        updated: "2026-09-28T12:00:00.000Z",
        author: "a_resident",
        excerpt: "The council meets Tuesday.",
        sourceAdapter: "arctic-shift",
      },
      SUB,
    );
    assert.ok(anomaly.details.includes(ARCTIC_SHIFT_ATTRIBUTION));
    assert.match(anomaly.details, /UNVERIFIED/);
  });

  it("says a paused subreddit source is paused, not that a URL is missing", () => {
    const note = redditSourceNote({ error: false, subreddit: null, pausedSubreddit: "inventedtown" });
    assert.match(note, /paused in Sources/);
    assert.doesNotMatch(note, /add .*subreddit URL|needs one unambiguous/);
  });

  it("still asks for a subreddit URL when there is no source at all", () => {
    const note = redditSourceNote({ error: false, subreddit: null, pausedSubreddit: null });
    assert.match(note, /needs one unambiguous subreddit URL/);
  });

  it("parses X-RateLimit-Reset in each convention it may use", () => {
    assert.equal(rateLimitWaitMs("30", 1_000_000), 30_000);
    assert.equal(rateLimitWaitMs(String(1_700_000_000), 1_700_000_000_000), 0);
    assert.equal(rateLimitWaitMs(null), null);
  });
});
