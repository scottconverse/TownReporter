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
  isRemovedOrDeleted,
  isSafeSubredditName,
  parseArcticShiftComments,
  parseArcticShiftPosts,
  redditThreadId,
} from "./arctic-shift.ts";
import {
  fetchArcticShiftComments,
  fetchArcticShiftPost,
  fetchArcticShiftPosts,
  rateLimitWaitMs,
  resetArcticShiftPacing,
} from "./arctic-shift.server.ts";
import {
  fetchRedditDocument,
  readSubredditThroughArchive,
  readThreadThroughArchive,
} from "./reddit.server.ts";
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

  it("treats a non-empty error as a failed posts read even when data is an array", () => {
    const parsed = parseArcticShiftPosts({ data: [CIVIC_POST], error: "Timeout. Maybe slow down a bit" }, SUB);
    assert.equal(parsed.items.length, 0);
    assert.match(parsed.error ?? "", /slow down/);
  });

  it("skips a listing item from another subreddit or one whose permalink names a different id", () => {
    const otherSub = { ...CIVIC_POST, id: "aaa111", permalink: "/r/elsewhere/comments/aaa111/x/" };
    const mismatchedId = { ...SMALL_TALK, id: "bbb222", permalink: "/r/inventedtown/comments/ccc333/y/" };
    const parsed = parseArcticShiftPosts(
      JSON.parse(postsPayload([otherSub, mismatchedId, CIVIC_POST])),
      SUB,
    );
    assert.equal(parsed.items.length, 1);
    assert.match(parsed.items[0]!.url, /\/comments\/abc123\//);
    assert.equal(parsed.skipped, 2);
  });

  it("matches the longer removal markers in text or title, but keeps a passing mention", () => {
    assert.equal(isRemovedOrDeleted({ selftext: "[ Removed by Reddit ]" }), true);
    assert.equal(isRemovedOrDeleted({ selftext: "[ Removed by moderator ]" }), true);
    assert.equal(isRemovedOrDeleted({ body: "[deleted by user]" }), true);
    assert.equal(isRemovedOrDeleted({ title: "[ REMOVED  BY  REDDIT ]" }), true);
    // The long form Reddit really leaves behind, with its nested link.
    assert.equal(
      isRemovedOrDeleted({
        selftext: "[ Removed by Reddit on account of violating the [content policy](/help/contentpolicy). ]",
      }),
      true,
    );
    assert.equal(isRemovedOrDeleted({ body: "[removed by moderators]" }), true);
    assert.equal(isRemovedOrDeleted({ body: "[ Removed by Reddit on account of violating the content policy. ]" }), true);
    assert.equal(isRemovedOrDeleted({ selftext: "The council removed by the moderator vote failed." }), false);
    assert.equal(isRemovedOrDeleted({ body: "This comment was removed by reddit, apparently." }), false);
    // A body that opens with the marker but keeps talking is not a removal.
    assert.equal(isRemovedOrDeleted({ selftext: "[removed] my old post, here is a new one" }), false);
    assert.equal(isRemovedOrDeleted({ body: "[deleted] but the thread is still worth reading" }), false);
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

  it("starts its request timeout at send, so a queue wait over twenty seconds does not abort it", async () => {
    // Tie AbortSignal.timeout to the fake clock so a signal built before the
    // wait would fire during it.
    mock.method(AbortSignal, "timeout", (ms: number) => {
      const controller = new AbortController();
      globalThis.setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    let call = 0;
    setFetchImplForTests(async (_url, init) => {
      call += 1;
      starts.push(Date.now());
      if (init?.signal?.aborted) throw new Error("The operation was aborted");
      return call === 1
        ? new Response("{}", { status: 429, headers: { "x-ratelimit-reset": "30" } })
        : new Response(postsPayload([CIVIC_POST]), { status: 200 });
    });
    const read = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(read.report.ok, true);
    assert.equal(call, 2);
    assert.ok(starts[1]! - starts[0]! >= 30_000, "the retry waited out the reset");
  });

  it("accepts only an exact post id, never the first item", async () => {
    setFetchImplForTests(
      async () =>
        new Response(
          postsPayload([{ ...SMALL_TALK, id: "zzz999", permalink: "/r/inventedtown/comments/zzz999/other/" }]),
        ),
    );
    const read = await finish(fetchArcticShiftPost("abc123", SUB));
    assert.equal(read.post, null);
    assert.equal(read.report.ok, false);
  });

  it("returns no post and no comments for a removed post, and sends no comment request", async () => {
    const requested: string[] = [];
    setFetchImplForTests(async (url) => {
      requested.push(url.toString());
      return new Response(postsPayload([{ ...CIVIC_POST, author: "[deleted]" }]));
    });
    const read = await finish(
      readThreadThroughArchive("https://www.reddit.com/r/inventedtown/comments/abc123/council_votes/"),
    );
    assert.equal(read.post, null);
    assert.deepEqual(read.comments, []);
    assert.equal(requested.length, 1, "only the post lookup");
    assert.equal(requested.filter((u) => u.includes("/api/comments/tree")).length, 0);
    assert.match(read.reason, /removed or deleted|did not have this post/i);
  });

  it("stops sending after a long 429 and holds a shared cooldown for later calls", async () => {
    const requested: string[] = [];
    setFetchImplForTests(async (url) => {
      const href = url.toString();
      requested.push(href);
      if (href.includes("/api/posts/search")) return new Response(postsPayload([CIVIC_POST, SMALL_TALK]));
      return new Response("{}", { status: 429, headers: { "x-ratelimit-reset": "120" } });
    });
    const read = await finish(readSubredditThroughArchive(SUB, 2));
    assert.equal(requested.length, 2, "posts, then the first comments request only");
    assert.equal(read.incomplete, true);
    assert.equal(read.report.attempted, 1, "an unsent thread is not attempted");
    assert.match(read.reason ?? "", /slow down|try again later/i);

    const later = await finish(fetchArcticShiftPosts(SUB));
    assert.equal(later.report.ok, false);
    assert.equal(later.report.stopped, true);
    assert.match(later.report.reason, /slow down|try again later/i);
    assert.equal(requested.length, 2, "the cooldown sends nothing");

    mock.timers.tick(130_000);
    await finish(fetchArcticShiftPosts(SUB));
    assert.equal(requested.length, 3, "the halt ends and sends resume");
  });

  it("stops a queued read when the read ahead of it hit a long 429", async () => {
    transport(() => new Response("{}", { status: 429, headers: { "x-ratelimit-reset": "120" } }));
    const [first, second] = await finish(Promise.all([fetchArcticShiftPosts(SUB), fetchArcticShiftPosts(SUB)]));
    assert.equal(starts.length, 1, "the queued read must not send");
    assert.equal(first.report.stopped, true);
    assert.equal(second.report.stopped, true);
    assert.equal(second.report.status, 429);
  });

  it("stops a queued read even when the 429 body outlasted the gap", async () => {
    // A body that lands 9 s after the send: the gap has already passed, so a
    // halt recorded only after the body is read would be too late.
    transport(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(new TextEncoder().encode("{}"));
                controller.close();
              }, 9_000);
            },
          }),
          { status: 429, headers: { "x-ratelimit-reset": "120" } },
        ),
    );
    const [first, second] = await finish(Promise.all([fetchArcticShiftPosts(SUB), fetchArcticShiftPosts(SUB)]));
    assert.equal(starts.length, 1, "the queued read must not send");
    assert.equal(first.report.stopped, true);
    assert.equal(second.report.stopped, true);
    assert.equal(second.report.status, 429);
  });

  it("reads a redd.it short link by its path id, contacting no Reddit host", async () => {
    const requested: string[] = [];
    setFetchImplForTests(async (url) => {
      const href = url.toString();
      requested.push(href);
      if (href.includes("/api/posts/ids")) return new Response(postsPayload([CIVIC_POST]));
      if (href.includes("/api/comments/tree")) return new Response(commentsPayload([{ author: "one", score: 1, body: "hi" }]));
      return new Response("not archive", { status: 500 });
    });
    const doc = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
    assert.equal(doc.ok, true, doc.text);
    const hitRedditHost = (u: string) => {
      const h = new URL(u).hostname;
      return h === "redd.it" || h === "reddit.com" || h.endsWith(".reddit.com");
    };
    assert.equal(requested.some(hitRedditHost), false);
    assert.match(requested[0]!, /\/api\/posts\/ids\?ids=t3_abc123/);
    // The stored permalink comes from the archive post, not the short link.
    assert.ok(
      doc.redirectChain.includes("https://www.reddit.com/r/inventedtown/comments/abc123/council_votes_on_contract/"),
      doc.redirectChain.join(" -> "),
    );
  });

  it("returns an honest cannot-read result for an unknown redd.it path shape", async () => {
    let calls = 0;
    setFetchImplForTests(async () => {
      calls += 1;
      return new Response("{}");
    });
    const doc = await finish(fetchRedditDocument(new URL("https://redd.it/r/inventedtown")));
    assert.equal(doc.ok, false);
    assert.equal(calls, 0, "an unreadable shape sends nothing");
    assert.match(doc.text, /permalink/i);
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
