import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { setFetchImplForTests } from "./fetch-url.ts";
import { ingestUrl } from "./ingest.ts";
import { fetchRedditSourceText } from "./reddit.server.ts";
import { resetArcticShiftPacing } from "./arctic-shift.server.ts";

/**
 * A subreddit as a *scan source*.
 *
 * `ingestUrl` is the function the daily scan calls for every accepted source.
 * It used to read a reddit source through the subreddit's `.rss` feed and a
 * local Redlib; both stopped answering anonymous requests in November 2026.
 * It now reads through the Arctic Shift archive: one posts read, then comments
 * for the strongest threads. The fixtures are invented, not recorded.
 */

const SUBREDDIT_URL = "https://www.reddit.com/r/Longmont/";
const POSTS_URL = "https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=Longmont&limit=100&sort=desc";

const CIVIC_TITLE = "All left turns at CO 119 and Hover Street in Longmont will close for construction";

const POSTS = JSON.stringify({
  data: [
    {
      id: "aaa111",
      title: CIVIC_TITLE,
      permalink: "/r/Longmont/comments/aaa111/left_turns_close/",
      author: "a_resident",
      created_utc: 1_790_000_000,
      score: 88,
      num_comments: 2,
      selftext: "The city says left turns at CO 119 and Hover Street close Monday for construction.",
    },
    {
      id: "bbb222",
      title: "[removed]",
      permalink: "/r/Longmont/comments/bbb222/removed_post/",
      author: "[deleted]",
      created_utc: 1_790_000_100,
      num_comments: 0,
      selftext: "[removed]",
    },
  ],
});

const COMMENTS = JSON.stringify({
  data: [{ author: "neighbor", score: 8, body: "The detour signs went up this morning." }],
});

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
  for (let i = 0; i < 8000 && !settled; i++) {
    await setImmediate();
    mock.timers.tick(100);
  }
  assert.ok(settled, "the scan fetch must settle within the bounded fake clock");
  const outcome = await result;
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

describe("a subreddit is read as a scan source from the Arctic Shift archive", () => {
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

  it("reads the subreddit's recent posts through the archive, not the reddit.com page", async () => {
    const requested: string[] = [];
    setFetchImplForTests(async (url) => {
      const href = url.toString();
      requested.push(href);
      if (href.startsWith("https://arctic-shift.photon-reddit.com/api/posts/search")) {
        return new Response(POSTS, { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const result = await finish(ingestUrl(SUBREDDIT_URL));

    assert.equal(requested[0], POSTS_URL);
    assert.ok(
      !requested.some((href) => href.includes("reddit.com/r/Longmont") && href.endsWith("/")),
      "the JavaScript app shell must not be fetched as if it were the source",
    );
    assert.match(result.text, new RegExp(CIVIC_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(result.text, /https:\/\/www\.reddit\.com\/r\/Longmont\/comments\//);
    assert.match(result.text, /unverified/i);
    assert.match(result.text, /not a citation/i);
    // Removed posts never reach the desk.
    assert.doesNotMatch(result.text, /removed_post/);
  });

  it("still yields the posts when the comment read fails, and says coverage is partial", async () => {
    const requested: string[] = [];
    setFetchImplForTests(async (url) => {
      const href = url.toString();
      requested.push(href);
      if (href.startsWith("https://arctic-shift.photon-reddit.com/api/posts/search")) {
        return new Response(POSTS, { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 500 });
    });

    const result = await finish(ingestUrl(SUBREDDIT_URL));

    assert.ok(requested.some((href) => href.includes("/api/comments/tree")), "comments were attempted");
    assert.match(result.text, new RegExp(CIVIC_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(result.text, /never complete/);
    assert.match(result.text, /HTTP 500/);
  });

  it("attaches the discussion when the archive has the comments", async () => {
    setFetchImplForTests(async (url) => {
      const body = url.toString().includes("/api/comments/tree") ? COMMENTS : POSTS;
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    });

    const result = await finish(
      fetchRedditSourceText(new URL(SUBREDDIT_URL)),
    );

    assert.equal(result.ok, true, result.text);
    assert.equal(result.extractionMethod, "arctic-shift");
    assert.match(result.text, /The detour signs went up this morning\./);
    assert.match(result.text, /Archive coverage/);
    assert.match(result.text, /Read from the Arctic Shift archive, not from Reddit/);
    assert.ok(!result.text.includes("127.0.0.1:18080/r/"), "a Redlib URL must never be the citation");
  });
});
