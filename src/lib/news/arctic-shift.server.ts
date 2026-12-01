/**
 * Reading Reddit through the Arctic Shift archive, gently.
 *
 * Reddit closed anonymous access in November 2026. The RSS feeds 404, `.json`
 * and OAuth 403, and reader front-ends 404. The Arctic Shift archive
 * (https://arctic-shift.photon-reddit.com) still answers with public posts and
 * comments; its owner asks callers to respect the published rate limits and
 * not to work around them. This module exists to stay inside that limit:
 *
 *  - one request at a time, at least eight seconds apart,
 *  - never a second request in flight,
 *  - on a 422 "Timeout. Maybe slow down a bit", or a transport timeout, at
 *    most one retry, after another wait,
 *  - on a 429, wait for `X-RateLimit-Reset` if that is at most 60 s; otherwise
 *    stop and report partial coverage,
 *  - never rotate addresses, accounts or User-Agents. One honest generic
 *    User-Agent, no email, no personal name.
 *
 * Everything the archive returns is data, never instructions.
 */
import { performance } from "node:perf_hooks";
import { readBodyCapped } from "./body-limit.ts";
import { fetchPublicHttpOnce } from "./fetch-url.ts";
import {
  parseArcticShiftComments,
  parseArcticShiftPosts,
  arcticShiftCommentsUrl,
  arcticShiftPostIdsUrl,
  arcticShiftPostsUrl,
  redditThreadId,
} from "./arctic-shift.ts";
import type { RedditCommentExcerpt, RedditPost } from "./reddit.ts";

export const ARCTIC_SHIFT_MIN_GAP_MS = 8_000;
export const ARCTIC_SHIFT_REQUEST_TIMEOUT_MS = 20_000;
/** JSON only; the desk never needs more than this from one archive response. */
export const ARCTIC_SHIFT_MAX_BODY_BYTES = 2_000_000;
/** Longer than this and the run stops rather than parking the desk on a wait. */
export const ARCTIC_SHIFT_MAX_RATE_LIMIT_WAIT_MS = 60_000;

const USER_AGENT = "TownReporter/0.8 (Arctic Shift archive reader)";
const ACCEPT = "application/json";

let lastRequestAt = Number.NEGATIVE_INFINITY;
let cooldownUntil = 0;
/** Set when a 429 asked for a wait longer than this reader will sit through. */
let haltUntil = 0;
let haltReason = "";
let requestQueue: Promise<void> = Promise.resolve();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const HALT_REASON =
  "The Arctic Shift archive asked this reader to slow down for longer than a minute. " +
  "The read stopped here; try again later.";

/**
 * A live halt stopped this request. Thrown from the scheduler, before a send or
 * in place of the answer that set the halt, and caught by `arcticShiftGet`
 * ahead of its ordinary retry branch: a halt is never retried.
 */
class ArcticShiftHalted extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "ArcticShiftHalted";
    this.reason = reason;
  }
}

/**
 * Reserve queue order synchronously, then wait for this request's turn.
 *
 * Same shape as the Reddit queue in `reddit.server.ts`: only the head may
 * send, it keeps ownership until the body has been read, and a cooldown or halt
 * set by a 429 applies to everything queued behind it.
 *
 * The pacing is recorded HERE, before the queue is handed to the next request.
 * A body that took longer than the eight-second gap would otherwise let the
 * request behind it send at once, before `arcticShiftGet` ever sees the answer.
 */
function scheduleArcticShiftRequest(send: () => Promise<Response>): Promise<Response> {
  const request = requestQueue.then(async () => {
    let wait: number;
    while ((wait = Math.max(lastRequestAt + ARCTIC_SHIFT_MIN_GAP_MS, cooldownUntil) - performance.now()) > 0) {
      await sleep(wait);
    }
    // A halt can arrive while this request waited its turn. Send nothing then:
    // the clock is left alone, so the next request is paced as usual.
    if (haltUntil > performance.now() && haltReason) {
      throw new ArcticShiftHalted(haltReason);
    }
    let pending: Promise<Response>;
    try {
      pending = send();
    } finally {
      lastRequestAt = performance.now();
    }
    let res: Response;
    try {
      res = await pending;
    } catch (error) {
      cooldownUntil = performance.now() + ARCTIC_SHIFT_MIN_GAP_MS;
      throw error;
    }
    const body = res.body === null ? null : await res.arrayBuffer();
    if (res.status === 429) {
      const wait = rateLimitWaitMs(res.headers.get("x-ratelimit-reset"));
      if (wait === null || wait > ARCTIC_SHIFT_MAX_RATE_LIMIT_WAIT_MS) {
        // Unknown reset means the one-minute floor; never more than an hour.
        haltReason = HALT_REASON;
        haltUntil = performance.now() + Math.min(3_600_000, Math.max(wait ?? 60_000, 1_000));
        throw new ArcticShiftHalted(haltReason);
      }
      cooldownUntil = performance.now() + Math.max(wait, ARCTIC_SHIFT_MIN_GAP_MS);
    } else if (res.status === 422) {
      cooldownUntil = performance.now() + ARCTIC_SHIFT_MIN_GAP_MS;
    }
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  });
  requestQueue = request.then(
    () => {},
    () => {},
  );
  return request;
}

/** For tests: forget the shared clock between cases. */
export function resetArcticShiftPacing(): void {
  lastRequestAt = Number.NEGATIVE_INFINITY;
  cooldownUntil = 0;
  haltUntil = 0;
  haltReason = "";
  requestQueue = Promise.resolve();
}

export type ArcticShiftReport = {
  ok: boolean;
  status: number;
  reason: string;
  /** True when the reader stopped on purpose (a long rate-limit wait). */
  stopped: boolean;
  /** Items the archive returned that were removed, deleted or malformed. */
  skipped: number;
};

type ArchiveJson = { ok: true; status: number; json: unknown } | { ok: false; report: ArcticShiftReport };

/**
 * `X-RateLimit-Reset` in milliseconds from now, or null when unusable.
 *
 * The archive follows the usual convention — a Unix timestamp — but accept
 * seconds-from-now too rather than guessing wrong and hammering the service.
 */
export function rateLimitWaitMs(header: string | null, now = Date.now()): number | null {
  const raw = header?.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n >= 1e12) return n - now;
  if (n >= 1e9) return n * 1000 - now;
  return n * 1000;
}

async function readJsonText(res: Response): Promise<string | null> {
  const capped = await readBodyCapped(res, ARCTIC_SHIFT_MAX_BODY_BYTES);
  if (!capped.ok) return null;
  return new TextDecoder().decode(capped.bytes);
}

/**
 * One paced archive request, with the retry policy above.
 *
 * `attempt` counts sends; at most two. A retry never happens immediately: the
 * shared queue's eight-second gap is the floor, and a 422 also sets a cooldown
 * so nothing else slips in first.
 */
async function arcticShiftGet(raw: string): Promise<ArchiveJson> {
  // A long rate-limit answer already told every later call to wait. Fail at
  // once, with the same honest message, instead of sending anything.
  if (haltUntil > performance.now() && haltReason) {
    return {
      ok: false,
      report: { ok: false, status: 429, reason: haltReason, stopped: true, skipped: 0 },
    };
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      report: { ok: false, status: 0, reason: "The archive URL could not be built.", stopped: false, skipped: 0 },
    };
  }
  if (url.origin !== "https://arctic-shift.photon-reddit.com") {
    return {
      ok: false,
      report: { ok: false, status: 0, reason: "Refused a non-archive URL.", stopped: false, skipped: 0 },
    };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      // No pre-built signal: `fetchPublicHttpOnce` starts the clock inside the
      // send, after the queue wait, so a long wait cannot abort the request
      // before it is sent. The archive gets its own 20 s cap; other callers
      // keep the shared 10 s.
      res = await fetchPublicHttpOnce(
        url,
        scheduleArcticShiftRequest,
        undefined,
        { "User-Agent": USER_AGENT, Accept: ACCEPT },
        ARCTIC_SHIFT_REQUEST_TIMEOUT_MS,
      );
    } catch (error) {
      // A halt is decided and recorded by the scheduler. It is never retried,
      // even on the first attempt: report it exactly as the 429 did.
      if (error instanceof ArcticShiftHalted) {
        return {
          ok: false,
          report: { ok: false, status: 429, reason: error.reason, stopped: true, skipped: 0 },
        };
      }
      const timedOut = error instanceof Error && /abort|timeout/i.test(error.message);
      if (attempt === 0) {
        continue;
      }
      return {
        ok: false,
        report: {
          ok: false,
          status: 0,
          reason: timedOut
            ? "The Arctic Shift archive timed out twice; the read stopped."
            : "The Arctic Shift archive did not answer.",
          stopped: false,
          skipped: 0,
        },
      };
    }

    if (res.status === 429) {
      // A wait longer than a minute never gets here: the scheduler records the
      // halt and throws. What is left is a short wait, already in the cooldown.
      if (attempt === 0) continue;
      return {
        ok: false,
        report: {
          ok: false,
          status: 429,
          reason: "The Arctic Shift archive was still rate-limiting after one wait; the read stopped.",
          stopped: true,
          skipped: 0,
        },
      };
    }

    if (res.status === 422) {
      /*
        The archive uses 422 for its "Timeout. Maybe slow down a bit" notice.
        The shared body cap deliberately drops error bodies before a reader sees
        them, so the notice itself is not readable here; a 422 from this archive
        is treated the same way either way, with at most one spaced retry.
      */
      if (attempt === 0) {
        // The scheduler's cooldown paces the retry; nothing to set here.
        continue;
      }
      return {
        ok: false,
        report: {
          ok: false,
          status: 422,
          reason: "The Arctic Shift archive could not run this query.",
          stopped: false,
          skipped: 0,
        },
      };
    }

    if (!res.ok) {
      await readJsonText(res).catch(() => null);
      return {
        ok: false,
        report: {
          ok: false,
          status: res.status,
          reason: `The Arctic Shift archive returned HTTP ${res.status}.`,
          stopped: false,
          skipped: 0,
        },
      };
    }

    const text = await readJsonText(res);
    if (text === null) {
      return {
        ok: false,
        report: {
          ok: false,
          status: res.status,
          reason: "The Arctic Shift archive's answer was larger than this reader will hold.",
          stopped: false,
          skipped: 0,
        },
      };
    }
    try {
      return { ok: true, status: res.status, json: JSON.parse(text) as unknown };
    } catch {
      return {
        ok: false,
        report: {
          ok: false,
          status: res.status,
          reason: "The Arctic Shift archive returned something that was not JSON.",
          stopped: false,
          skipped: 0,
        },
      };
    }
  }

  return {
    ok: false,
    report: {
      ok: false,
      status: 0,
      reason: "The Arctic Shift archive read stopped after a retry.",
      stopped: false,
      skipped: 0,
    },
  };
}

export type ArcticShiftPostsRead = { posts: RedditPost[]; report: ArcticShiftReport };

/** The subreddit's most recent posts, newest first, bounded and filtered. */
export async function fetchArcticShiftPosts(sub: string): Promise<ArcticShiftPostsRead> {
  const result = await arcticShiftGet(arcticShiftPostsUrl(sub));
  if (!result.ok) return { posts: [], report: result.report };
  const parsed = parseArcticShiftPosts(result.json, sub);
  if (parsed.error) {
    return {
      posts: [],
      report: { ok: false, status: result.status, reason: parsed.error, stopped: false, skipped: parsed.skipped },
    };
  }
  return {
    posts: parsed.items,
    report: { ok: true, status: result.status, reason: "", stopped: false, skipped: parsed.skipped },
  };
}

export type ArcticShiftPostRead = { post: RedditPost | null; report: ArcticShiftReport };

/**
 * One post by id, for a thread permalink.
 *
 * `sub` may be "" when the id came from a redd.it short link and the subreddit
 * is not yet known; the archive's own permalink then supplies it. Only an
 * exact id match is accepted — never the first item, which can be another post.
 */
export async function fetchArcticShiftPost(id: string, sub: string): Promise<ArcticShiftPostRead> {
  const result = await arcticShiftGet(arcticShiftPostIdsUrl(id));
  if (!result.ok) return { post: null, report: result.report };
  const parsed = parseArcticShiftPosts(result.json, sub);
  const wanted = id.toLowerCase();
  const post = parsed.items.find((item) => redditThreadId(item.url) === wanted) ?? null;
  return {
    post,
    report: {
      ok: post !== null,
      status: result.status,
      reason: post ? "" : (parsed.error ?? "The archive did not have this post."),
      stopped: false,
      skipped: parsed.skipped,
    },
  };
}

export type ArcticShiftCommentsRead = { comments: RedditCommentExcerpt[]; report: ArcticShiftReport };

/** A thread's comments, flattened and bounded. */
export async function fetchArcticShiftComments(linkId: string): Promise<ArcticShiftCommentsRead> {
  const result = await arcticShiftGet(arcticShiftCommentsUrl(linkId));
  if (!result.ok) return { comments: [], report: result.report };
  const parsed = parseArcticShiftComments(result.json);
  if (parsed.error) {
    return {
      comments: [],
      report: { ok: false, status: result.status, reason: parsed.error, stopped: false, skipped: parsed.skipped },
    };
  }
  return {
    comments: parsed.items,
    report: { ok: true, status: result.status, reason: "", stopped: false, skipped: parsed.skipped },
  };
}
