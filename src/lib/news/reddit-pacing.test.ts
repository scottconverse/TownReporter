import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { setFetchImplForTests } from "./fetch-url.ts";
import { fetchRedditDocument, resetRedditPacing, sweepRedditFeeds } from "./reddit.server.ts";
import { resetArcticShiftPacing } from "./arctic-shift.server.ts";

const THREAD = "https://www.reddit.com/r/longmont/comments/abc123/budget/";
const RSS = `${THREAD}.rss`;
const XML = `<feed><entry><title>Longmont budget</title><link href="${THREAD}"/><content>The city budget includes funding for streets and public libraries.</content></entry></feed>`;
const LISTING = "https://www.reddit.com/r/longmont/new";

/**
 * Thread documents are read through the Arctic Shift archive now, not through
 * the thread's `.rss` feed, so a thread read is two archive requests: the post,
 * then its comments. The Reddit queue still paces everything Reddit-shaped.
 */
const ARCHIVE_POSTS_IDS = "https://arctic-shift.photon-reddit.com/api/posts/ids?ids=t3_abc123";
const ARCHIVE_COMMENTS = "https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=abc123&limit=9999";

const ARCHIVE_POST_BODY = JSON.stringify({
  data: [
    {
      id: "abc123",
      name: "t3_abc123",
      title: "Longmont budget",
      permalink: "/r/longmont/comments/abc123/budget/",
      author: "a_resident",
      created_utc: 1_790_000_000,
      score: 12,
      num_comments: 1,
      selftext: "The city budget includes funding for streets and public libraries.",
    },
  ],
});
const ARCHIVE_COMMENTS_BODY = JSON.stringify({
  data: [{ author: "neighbor", score: 3, body: "The detour signs went up this morning." }],
});

function archiveBody(url: string): string | null {
  if (url.startsWith("https://arctic-shift.photon-reddit.com/api/posts/ids")) return ARCHIVE_POST_BODY;
  if (url.includes("/api/comments/tree")) return ARCHIVE_COMMENTS_BODY;
  return null;
}

function archiveResponse(url: string): Response | null {
  const body = archiveBody(url);
  return body === null ? null : new Response(body, { status: 200, headers: { "content-type": "application/json" } });
}

const nativeSetTimeout = setTimeout;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let monotonicOffsetMs = 0;

// The transport AND DNS are mocked: no Reddit or archive requests, no DNS traffic.
// Step the clock while letting native promise/stream jobs drain between ticks.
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
  assert.ok(settled, "request queue must settle within the bounded fake clock");
  const outcome = await result;
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

describe("TR-001 shared Reddit request queue", () => {
  beforeEach(() => {
    mock.method(dns, "lookup", async () => [{ address: "151.101.1.140", family: 4 }]);
    syncBuiltinESMExports();
    mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    monotonicOffsetMs = 0;
    mock.method(performance, "now", () => Date.now() + monotonicOffsetMs);
    resetRedditPacing();
    resetArcticShiftPacing();
  });
  afterEach(() => {
    setFetchImplForTests(null);
    resetRedditPacing();
    resetArcticShiftPacing();
    mock.timers.reset();
    mock.restoreAll();
    globalThis.setTimeout = nativeSetTimeout;
    syncBuiltinESMExports();
  });

  function transport(headerMs = 150, bodyMs = 0, statuses: number[] = []) {
    const starts: number[] = [];
    const urls: string[] = [];
    let active = 0;
    let maxActive = 0;
    setFetchImplForTests(async (url) => {
      const href = url.toString();
      urls.push(href);
      starts.push(Date.now());
      active++;
      maxActive = Math.max(maxActive, active);
      await pause(headerMs);
      const status = statuses[starts.length - 1] ?? 200;
      if (status !== 200) {
        active--;
        return new Response(null, { status });
      }
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          await pause(bodyMs);
          controller.enqueue(new TextEncoder().encode(archiveBody(href) ?? XML));
          controller.close();
          active--;
        },
        cancel() {
          active--;
        },
      });
      return new Response(body, { status });
    });
    return { starts, urls, maxActive: () => maxActive };
  }

  function spaced(starts: number[], minimum = 8000) {
    for (let i = 1; i < starts.length; i++) {
      assert.ok(
        starts[i]! - starts[i - 1]! >= minimum,
        `request offsets ${starts.map((n) => n - starts[0]!)}, required gap ${minimum}`,
      );
    }
  }

  it("spaces thread reads by >=8000ms and never overlaps them", async () => {
    const observed = transport();
    const docs = await finish(
      Promise.all(Array.from({ length: 3 }, () => fetchRedditDocument(new URL(THREAD)))),
    );
    assert.ok(docs.every((doc) => doc.ok), JSON.stringify(docs.map((d) => d.text)));
    assert.equal(observed.starts.length, 6, "each thread is a post read plus a comments read");
    spaced(observed.starts);
    assert.equal(observed.maxActive(), 1);
    assert.ok(docs[0]!.text.includes("The detour signs went up this morning."), JSON.stringify(docs[0]!.text));
  });

  it("does not send early when the wall clock jumps ahead", async () => {
    const starts: number[] = [];
    setFetchImplForTests(async (url) => {
      starts.push(performance.now());
      return archiveResponse(url.toString()) ?? new Response(XML);
    });
    const work = Promise.all([
      fetchRedditDocument(new URL(THREAD)),
      fetchRedditDocument(new URL(THREAD)),
    ]);

    for (let i = 0; i < 10 && starts.length < 1; i++) {
      await setImmediate();
      mock.timers.tick(0);
    }
    assert.equal(starts.length, 1, "the first queued request must start");
    for (let i = 0; i < 10; i++) {
      await setImmediate();
      mock.timers.tick(0);
    }

    mock.timers.tick(7_999);
    await setImmediate();
    monotonicOffsetMs -= 1;
    mock.timers.setTime(Date.now() + 1);
    mock.timers.tick(0);
    for (let i = 0; i < 10; i++) await setImmediate();

    assert.equal(starts.length, 1, "a wall-clock jump must not satisfy the monotonic 8s gap");
    mock.timers.tick(1);
    const docs = await finish(work);
    assert.ok(docs.every((doc) => doc.ok));
    spaced(starts);
  });

  it("rechecks the deadline when a timer wakes one millisecond early", async (t) => {
    const scheduledTimeout = setTimeout;
    const earlyTimeout = t.mock.method(
      globalThis,
      "setTimeout",
      ((callback: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
        scheduledTimeout(callback, Math.max(Number(ms) - 1, 0), ...args)) as typeof setTimeout,
    );
    const observed = transport(0);

    try {
      await finish(
        Promise.all([fetchRedditDocument(new URL(THREAD)), fetchRedditDocument(new URL(THREAD))]),
      );
      spaced(observed.starts);
    } finally {
      earlyTimeout.mock.restore();
      t.mock.restoreAll();
    }
  });

  it("measures the gap from the transport start after synchronous setup", async () => {
    let setupCalls = 0;
    mock.method(AbortSignal, "timeout", () => {
      if (setupCalls++ === 0) mock.timers.tick(250);
      return new AbortController().signal;
    });
    const observed = transport(0);

    await finish(
      Promise.all([fetchRedditDocument(new URL(THREAD)), fetchRedditDocument(new URL(THREAD))]),
    );

    spaced(observed.starts);
  });

  it("paces listing reads on the shared Reddit queue", async () => {
    const observed = transport();
    await finish(
      Promise.all([
        sweepRedditFeeds(["https://www.reddit.com/r/longmont/new/.rss"]),
        fetchRedditDocument(new URL("https://www.reddit.com/user/resident")),
      ]),
    );
    assert.equal(observed.starts.length, 2);
    assert.ok(observed.urls.includes("https://www.reddit.com/user/resident/.rss"));
    spaced(observed.starts);
    assert.equal(observed.maxActive(), 1);
  });

  it("shares the queue with an old-Reddit fallback for a no-feed page", async () => {
    const observed = transport();
    await finish(
      Promise.all([
        fetchRedditDocument(new URL("https://www.reddit.com/user/resident")),
        fetchRedditDocument(new URL("https://www.reddit.com/r/longmont/wiki/rules")),
      ]),
    );
    assert.equal(observed.starts.length, 2);
    assert.ok(observed.urls.includes("https://old.reddit.com/r/longmont/wiki/rules"));
    spaced(observed.starts);
    assert.equal(observed.maxActive(), 1);
  });

  it("holds the queue through a body lasting longer than the minimum gap", async () => {
    const observed = transport(150, 12000);
    await finish(
      Promise.all([fetchRedditDocument(new URL(THREAD)), fetchRedditDocument(new URL(THREAD))]),
    );
    assert.equal(
      observed.maxActive(),
      1,
      "response headers must not release the queue before the body completes",
    );
    spaced(observed.starts, 12150);
  });

  it("applies a 429 cooldown to already queued callers and keeps the slower pace", async () => {
    const observed = transport(150, 0, [429, 200, 200]);
    const docs = await finish(
      Promise.all(Array.from({ length: 3 }, () => fetchRedditDocument(new URL(LISTING)))),
    );
    assert.equal(docs[0]!.status, 429);
    assert.ok(
      observed.starts[1]! - observed.starts[0]! >= 60150,
      "queued caller must respect 60s from 429 receipt",
    );
    assert.ok(observed.starts[2]! - observed.starts[1]! >= 16000, "429 halves the pace");
    assert.equal(observed.maxActive(), 1);
  });

  it("recovers after transport and body failures without poisoning queued work", async () => {
    let calls = 0;
    setFetchImplForTests(async () => {
      calls++;
      if (calls === 1) throw new Error("mock network failure");
      if (calls === 2)
        return new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error("mock body failure"));
            },
          }),
        );
      return new Response(XML);
    });
    const docs = await finish(
      Promise.all(Array.from({ length: 3 }, () => fetchRedditDocument(new URL(LISTING)))),
    );
    assert.deepEqual(
      docs.map((doc) => doc.ok),
      [false, false, true],
    );
    assert.equal(calls, 3);
  });

  it("stops a sweep after three 429s while preserving the shared cooldown", async () => {
    const observed = transport(150, 0, [429, 429, 429]);
    const sweep = await finish(sweepRedditFeeds(Array(4).fill(RSS)));
    assert.equal(sweep.incomplete, true);
    assert.equal(sweep.log.length, 3);
    assert.match(sweep.reason!, /3 times/);
    await finish(fetchRedditDocument(new URL("https://www.reddit.com/user/resident")));
    spaced(observed.starts, 60150);
  });

  it("resolves redd.it to the canonical thread, then reads it from the archive", async () => {
    const urls: string[] = [];
    const starts: number[] = [];
    setFetchImplForTests(async (url) => {
      urls.push(url.toString());
      starts.push(Date.now());
      if (url.hostname === "redd.it") return new Response(null, { status: 302, headers: { location: THREAD } });
      return archiveResponse(url.toString()) ?? new Response("not archive", { status: 500 });
    });
    const doc = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
    assert.equal(doc.ok, true, doc.text);
    assert.equal(doc.extractionMethod, "arctic-shift");
    assert.deepEqual(urls, ["https://redd.it/abc123", ARCHIVE_POSTS_IDS, ARCHIVE_COMMENTS]);
    assert.ok(doc.redirectChain.includes(THREAD));
    // The archive's own queue paces its two reads 8s apart.
    assert.ok(starts[2]! - starts[1]! >= 8_000);
  });

  for (const canonical of [`${THREAD}#comments`, `${RSS}?context=3#comments`]) {
    it(`normalizes canonical short-link routing: ${canonical}`, async () => {
      const calls: string[] = [];
      setFetchImplForTests(async (url) => {
        calls.push(url.toString());
        if (url.hostname === "redd.it")
          return new Response(null, { status: 302, headers: { location: canonical } });
        return archiveResponse(url.toString()) ?? new Response("not archive", { status: 500 });
      });
      const doc = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
      assert.equal(doc.ok, true, doc.text);
      assert.deepEqual(calls, ["https://redd.it/abc123", ARCHIVE_POSTS_IDS, ARCHIVE_COMMENTS]);
    });
  }

  it("paces redirects from a listing request too", async () => {
    const starts: number[] = [];
    setFetchImplForTests(async () => {
      starts.push(Date.now());
      return starts.length === 1
        ? new Response(null, {
            status: 302,
            headers: { location: "https://old.reddit.com/r/longmont/new/.rss" },
          })
        : new Response(XML);
    });
    const doc = await finish(fetchRedditDocument(new URL(LISTING)));
    assert.equal(doc.ok, true);
    assert.equal(starts.length, 2);
    spaced(starts);
  });

  for (const destination of [
    "http://127.0.0.1/private",
    "https://example.com/",
    "https://reddit.com.evil.example/",
    "ftp://www.reddit.com/file",
  ]) {
    it(`rejects unsafe or non-Reddit short-link redirect: ${destination}`, async () => {
      let calls = 0;
      setFetchImplForTests(async () => {
        calls++;
        return new Response(null, { status: 302, headers: { location: destination } });
      });
      const doc = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
      assert.equal(doc.ok, false);
      assert.equal(calls, 1, "must reject before sending to redirect destination");
    });
  }

  it("rejects an archive host resolving privately before the transport sends", async () => {
    mock.restoreAll();
    mock.method(dns, "lookup", async () => [{ address: "127.0.0.1", family: 4 }]);
    syncBuiltinESMExports();
    let calls = 0;
    setFetchImplForTests(async () => {
      calls++;
      return new Response(ARCHIVE_POST_BODY);
    });
    const doc = await finish(fetchRedditDocument(new URL(THREAD)));
    assert.equal(doc.ok, false);
    assert.match(doc.text, /did not answer/);
    assert.equal(calls, 0, "the DNS guard must refuse before the transport sends");
  });

  it("limits a chain of distinct Reddit redirects to five sends", async () => {
    let calls = 0;
    setFetchImplForTests(async () => {
      calls++;
      return new Response(null, {
        status: 302,
        headers: { location: `https://redd.it/hop${calls}` },
      });
    });
    const doc = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
    assert.equal(doc.ok, false);
    assert.match(doc.text, /Too many Reddit redirects/);
    assert.equal(calls, 5);
  });

  it("caps repeated 429 slowdown at sixty seconds", async () => {
    const observed = transport(150, 0, [429, 429, 429, 429, 200, 200]);
    await finish(
      Promise.all(Array.from({ length: 6 }, () => fetchRedditDocument(new URL(LISTING)))),
    );
    assert.equal(observed.starts.length, 6);
    spaced(observed.starts, 60000);
    assert.ok(
      observed.starts[5]! - observed.starts[4]! < 61000,
      "pace must stop doubling at sixty seconds",
    );
  });

  it("bounds short-link loops and rejects a non-thread destination", async () => {
    let calls = 0;
    setFetchImplForTests(async () => {
      calls++;
      return new Response(null, { status: 302, headers: { location: "https://redd.it/abc123" } });
    });
    const loop = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
    assert.equal(loop.ok, false);
    assert.ok(calls <= 5);
    setFetchImplForTests(async () => new Response("not a canonical thread"));
    const missing = await finish(fetchRedditDocument(new URL("https://redd.it/abc123")));
    assert.equal(missing.ok, false);
  });

  const LISTING_XML =
    `<feed>` +
    `<entry><title>Water main break on Main St</title><link href="${THREAD}listing1/"/>` +
    `<author><name>resident1</name></author><content>Crews are on scene, expect closures.</content></entry>` +
    `<entry><title>Council votes on budget tonight</title><link href="${THREAD}listing2/"/>` +
    `<author><name>resident2</name></author><content>Meeting starts at 7pm.</content></entry>` +
    `</feed>`;

  for (const c of [
    {
      name: "subreddit front page",
      page: "https://www.reddit.com/r/longmont/",
      feed: "https://www.reddit.com/r/longmont/.rss",
    },
    {
      name: "subreddit new",
      page: "https://www.reddit.com/r/longmont/new",
      feed: "https://www.reddit.com/r/longmont/new/.rss",
    },
    {
      name: "subreddit hot",
      page: "https://www.reddit.com/r/longmont/hot",
      feed: "https://www.reddit.com/r/longmont/hot/.rss",
    },
    {
      name: "subreddit rising",
      page: "https://www.reddit.com/r/longmont/rising",
      feed: "https://www.reddit.com/r/longmont/rising/.rss",
    },
    {
      name: "subreddit top with t= carried",
      page: "https://www.reddit.com/r/longmont/top?t=week",
      feed: "https://www.reddit.com/r/longmont/top/.rss?t=week",
    },
    {
      name: "subreddit search with q and restrict_sr",
      page: "https://www.reddit.com/r/longmont/search?q=city%20council&sort=new",
      feed: "https://www.reddit.com/r/longmont/search.rss?q=city%20council&restrict_sr=on&sort=new",
    },
    {
      name: "site search",
      page: "https://www.reddit.com/search?q=longmont%20ordinance",
      feed: "https://www.reddit.com/search.rss?q=longmont%20ordinance",
    },
    {
      name: "user page",
      page: "https://www.reddit.com/user/resident",
      feed: "https://www.reddit.com/user/resident/.rss",
    },
    {
      name: "u/ shorthand user page",
      page: "https://www.reddit.com/u/resident",
      feed: "https://www.reddit.com/user/resident/.rss",
    },
  ]) {
    it(`routes ${c.name} to its .rss feed`, async () => {
      const calls: string[] = [];
      setFetchImplForTests(async (url) => {
        calls.push(url.toString());
        return new Response(LISTING_XML, { status: 200 });
      });
      const doc = await finish(fetchRedditDocument(new URL(c.page)));
      assert.deepEqual(calls, [c.feed]);
      assert.equal(doc.extractionMethod, "reddit-rss");
      assert.equal(doc.ok, true);
    });
  }

  it("falls back to old.reddit.com only for a page with no feed equivalent", async () => {
    const calls: string[] = [];
    setFetchImplForTests(async (url) => {
      calls.push(url.toString());
      return new Response(
        "<html><title>wiki</title><body>rules go here, long enough text</body></html>",
        { status: 200 },
      );
    });
    const doc = await finish(
      fetchRedditDocument(new URL("https://www.reddit.com/r/longmont/wiki/rules")),
    );
    assert.deepEqual(calls, ["https://old.reddit.com/r/longmont/wiki/rules"]);
    assert.equal(doc.extractionMethod, "reddit-old");
  });

  it("turns a listing feed's posts into readable document text", async () => {
    setFetchImplForTests(async () => new Response(LISTING_XML, { status: 200 }));
    const doc = await finish(fetchRedditDocument(new URL(LISTING)));
    assert.equal(doc.ok, true);
    assert.equal(doc.extractionMethod, "reddit-rss");
    assert.match(doc.text, /Water main break on Main St/);
    assert.match(doc.text, /resident1/);
    assert.match(doc.text, /Crews are on scene/);
    assert.match(doc.text, /Council votes on budget tonight/);
    assert.match(doc.text, /resident2/);
  });
});

// Wall-clock check of the original three-caller reproduction. Mocked DNS and
// a 150ms transport; this never contacts Reddit. Deeper cases above use fake time.
it("TR-001 real-clock three-caller transport regression", async (t) => {
  mock.method(dns, "lookup", async () => [{ address: "151.101.1.140", family: 4 }]);
  syncBuiltinESMExports();
  resetRedditPacing();
  resetArcticShiftPacing();
  const wallStarts: number[] = [];
  const elapsedStarts: number[] = [];
  let active = 0;
  let maxActive = 0;
  setFetchImplForTests(async () => {
    wallStarts.push(Date.now());
    elapsedStarts.push(performance.now());
    active++;
    maxActive = Math.max(maxActive, active);
    await pause(150);
    active--;
    return new Response(XML);
  });
  try {
    const docs = await Promise.all(
      Array.from({ length: 3 }, () => fetchRedditDocument(new URL(LISTING))),
    );
    assert.ok(docs.every((doc) => doc.ok));
    const wallOffsets = wallStarts.map((value) => value - wallStarts[0]!);
    const elapsedOffsets = elapsedStarts.map((value) => Math.round(value - elapsedStarts[0]!));
    t.diagnostic(
      `request offsets wall=${JSON.stringify(wallOffsets)} ms elapsed=${JSON.stringify(elapsedOffsets)} ms; max in flight ${maxActive}`,
    );
    assert.equal(elapsedStarts.length, 3);
    for (let i = 1; i < elapsedStarts.length; i++) {
      assert.ok(
        elapsedStarts[i]! - elapsedStarts[i - 1]! >= 8000,
        `monotonic request gap ${elapsedStarts[i]! - elapsedStarts[i - 1]!}ms must be >=8000ms; wall offsets ${JSON.stringify(wallOffsets)}`,
      );
    }
    assert.equal(maxActive, 1);
  } finally {
    setFetchImplForTests(null);
    resetRedditPacing();
    resetArcticShiftPacing();
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});
