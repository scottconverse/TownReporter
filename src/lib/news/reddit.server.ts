import { performance } from "node:perf_hooks";
import { fetchPublicHttpOnce } from "./fetch-url.ts";
import { htmlToPlainText } from "./html-text.ts";
import {
  civicScore,
  isRedditSubmissionUrl,
  isRedditThreadUrl,
  isRedditUrl,
  parseRedditFeed,
  threadFeed,
  type RedditCommentExcerpt,
  type RedditPost,
} from "./reddit.ts";
import { canonicalRedditThreadUrl, parseRedlibThreadHtml } from "./redlib.ts";
import {
  fetchArcticShiftComments,
  fetchArcticShiftPost,
  fetchArcticShiftPosts,
} from "./arctic-shift.server.ts";
import { redditThreadId } from "./arctic-shift.ts";
import { ARCTIC_SHIFT_ATTRIBUTION } from "./reddit.ts";

/**
 * Fetching Reddit at a pace that keeps working.
 *
 * Anonymous access allows roughly ten requests a minute per IP, and the limit
 * is per IP rather than per client — so being rate-limited does not just fail
 * this run, it degrades the path for every later one and for anything else on
 * this machine. Everything here exists to stay well inside that:
 *
 *  - at least eight seconds between any two requests,
 *  - strictly sequential; never two in flight,
 *  - a hard ceiling on requests per run,
 *  - on a 429, wait a minute and halve the pace,
 *  - after three 429s, stop and report what was actually collected.
 *
 * Partial coverage reported honestly beats complete coverage never delivered.
 */
const MIN_GAP_MS = 8_000;
const RATE_LIMIT_PAUSE_MS = 60_000;
const MAX_429 = 3;

/** One queue for this process; other processes on the same IP need coordination too. */
let lastRequestAt = Number.NEGATIVE_INFINITY;
let gapMs = MIN_GAP_MS;
let cooldownUntil = 0;
let requestQueue: Promise<void> = Promise.resolve();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Reserve queue order synchronously, before waiting. Only the queue head can
 * send, and it retains ownership until the response body finishes (or fails).
 * Check the current cooldown at the head, so a preceding 429 affects waiters.
 */
function scheduleRedditRequest(send: () => Promise<Response>): Promise<Response> {
  const request = requestQueue.then(async () => {
    let wait: number;
    while ((wait = Math.max(lastRequestAt + gapMs, cooldownUntil) - performance.now()) > 0) {
      await sleep(wait);
    }
    let pendingResponse: Promise<Response>;
    try {
      pendingResponse = send();
    } finally {
      // `send` starts the transport synchronously. Measure from that boundary,
      // after per-request setup, so setup variance cannot shorten the gap.
      lastRequestAt = performance.now();
    }
    const res = await pendingResponse;
    if (res.status === 429) {
      gapMs = Math.min(gapMs * 2, RATE_LIMIT_PAUSE_MS);
      cooldownUntil = performance.now() + RATE_LIMIT_PAUSE_MS;
    }
    // Buffer inside the queue: fetch resolves at headers, before the network
    // body finishes. Return a fresh readable response to existing consumers.
    const body = res.body === null ? null : await res.arrayBuffer();
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  });
  requestQueue = request.then(() => {}, () => {});
  return request;
}

/** Every hop stays on Reddit and retains the generic fetcher's DNS/rebinding guard. */
async function pacedRedditGet(
  raw: string,
  chain: string[] = [],
  resolveShortLink = false,
): Promise<Response> {
  let url = new URL(raw);
  const seen = new Set<string>();
  for (let hops = 0; ; hops++) {
    if (!isRedditUrl(url) || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Reddit redirect must use a public Reddit HTTP(S) URL");
    }
    if (seen.has(url.toString())) throw new Error("Reddit redirect loop");
    seen.add(url.toString());
    chain.push(url.toString());
    // Resolve the short URL to its canonical permalink, then request the RSS
    // directly rather than spending another request on the JavaScript shell.
    if (resolveShortLink && url.hostname !== "redd.it" && isRedditThreadUrl(url)) {
      url = new URL(threadFeed(url.toString()));
      resolveShortLink = false;
      if (chain[chain.length - 1] !== url.toString()) chain.push(url.toString());
    }
    const res = await fetchPublicHttpOnce(url, scheduleRedditRequest);
    if (![301, 302, 303, 307, 308].includes(res.status)) {
      if (resolveShortLink && res.ok) throw new Error("Reddit short link did not resolve to a thread");
      return res;
    }
    if (hops >= 4) throw new Error("Too many Reddit redirects");
    const location = res.headers.get("location");
    if (!location) throw new Error("Reddit redirect with no location");
    url = new URL(location, url);
  }
}

/**
 * Follow a redd.it short link to its canonical thread permalink.
 *
 * Only redd.it is contacted, and only to learn where the thread lives; the
 * thread itself is read from the archive. Every hop is re-checked as a public
 * Reddit HTTP(S) URL and goes through the shared Reddit queue.
 */
async function resolveRedditShortLink(raw: string): Promise<string> {
  let url = new URL(raw);
  const seen = new Set<string>();
  for (let hops = 0; hops <= 4; hops++) {
    if (!isRedditUrl(url) || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Reddit short link must use a public Reddit HTTP(S) URL");
    }
    if (url.hostname !== "redd.it" && isRedditThreadUrl(url)) return url.toString();
    if (seen.has(url.toString())) throw new Error("Reddit redirect loop");
    seen.add(url.toString());
    const res = await fetchPublicHttpOnce(url, scheduleRedditRequest);
    const location = res.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) {
      throw new Error("Reddit short link did not resolve to a thread");
    }
    url = new URL(location, url);
  }
  throw new Error("Too many Reddit redirects");
}

export type RedditFetchLog = {
  url: string;
  ok: boolean;
  status: number;
  posts: number;
  note?: string;
};

export type RedditSweep = {
  posts: RedditPost[];
  log: RedditFetchLog[];
  /** True when the sweep stopped early and did not cover what it meant to. */
  incomplete: boolean;
  reason?: string;
};

export type RedditEnrichmentReport = {
  adapter: "redlib" | "rss-only" | "arctic-shift";
  attempted: number;
  enriched: number;
  coverage: "complete" | "partial" | "unavailable";
  reason: string;
  version: string | null;
  instance: string | null;
};

const DEFAULT_LOCAL_REDLIB = "http://127.0.0.1:18080";

/**
 * Default to the editor's local Redlib. An explicit operator setting may name
 * another Redlib; the application does not substitute or rotate instances.
 */
export function redlibBaseUrl(raw = process.env.REDDIT_REDLIB_BASE_URL): URL | null {
  const value = raw?.trim();
  if (value && ["off", "false", "0"].includes(value.toLowerCase())) return null;
  const url = new URL(value || DEFAULT_LOCAL_REDLIB);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Redlib URL must use HTTP or HTTPS");
  if (url.username || url.password) throw new Error("Redlib URL cannot contain credentials");
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Redlib URL must be a base address with no path, query or fragment");
  }
  return url;
}

type RedlibFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type RedlibEnrichmentOptions = {
  baseUrl?: string | null;
  fetcher?: RedlibFetch;
  /** Tests can skip the global eight-second Reddit queue. Production never does. */
  paced?: boolean;
  timeoutMs?: number;
};

function localFetch(
  fetcher: RedlibFetch,
  url: URL,
  accept: string,
  timeoutMs: number,
): Promise<Response> {
  return fetcher(url, {
    method: "GET",
    redirect: "manual",
    headers: { Accept: accept, "User-Agent": "TownReporter/0.6 (+Redlib reader)" },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function redlibFailure(status: number): string {
  if (status === 429) return "Redlib was rate-limited by Reddit; the RSS results were kept.";
  if (status === 401 || status === 403) return "Redlib could not reach this discussion; the RSS results were kept.";
  if (status === 404) return "A selected Reddit discussion was unavailable; its RSS result was kept.";
  if (status >= 500) return "Redlib reported an upstream failure; the RSS results were kept.";
  return `Redlib returned HTTP ${status}; the RSS results were kept.`;
}

function redlibTransportFailure(error: unknown, stage: "info" | "thread"): string {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("Redlib ")) return message;
  if (message.startsWith("parse_failure:")) {
    return "Redlib returned a page TownReporter could not validate; the RSS result was kept.";
  }
  return stage === "info"
    ? "Redlib did not answer; RSS excerpts were used."
    : "Redlib could not read a selected discussion; its RSS result was kept.";
}

/**
 * Enrich the strongest RSS candidates with complete thread pages from a
 * validated Redlib. Each failure preserves the original RSS record.
 */
export async function enrichRedditPostsWithLocalRedlib(
  posts: RedditPost[],
  maxThreads = 3,
  options: RedlibEnrichmentOptions = {},
): Promise<{ posts: RedditPost[]; report: RedditEnrichmentReport }> {
  let base: URL | null;
  try {
    base = options.baseUrl === null
      ? null
      : redlibBaseUrl(options.baseUrl === undefined ? process.env.REDDIT_REDLIB_BASE_URL : options.baseUrl);
  } catch (error) {
    return {
      posts,
      report: {
        adapter: "rss-only",
        attempted: 0,
        enriched: 0,
        coverage: "unavailable",
        reason: error instanceof Error ? error.message : "Redlib is misconfigured.",
        version: null,
        instance: null,
      },
    };
  }
  if (!base) {
    return {
      posts,
      report: {
        adapter: "rss-only",
        attempted: 0,
        enriched: 0,
        coverage: "unavailable",
        reason: "Redlib is turned off; RSS excerpts were used.",
        version: null,
        instance: null,
      },
    };
  }

  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  let version: string | null = null;
  try {
    const infoUrl = new URL("/info.json", base);
    const infoResponse = await localFetch(fetcher, infoUrl, "application/json", Math.min(timeoutMs, 2_000));
    if (!infoResponse.ok || !infoResponse.headers.get("content-type")?.toLowerCase().includes("json")) {
      throw new Error(redlibFailure(infoResponse.status));
    }
    const info = await infoResponse.json() as { git_commit?: unknown; crate_version?: unknown };
    version = typeof info.git_commit === "string"
      ? info.git_commit.slice(0, 12)
      : typeof info.crate_version === "string" ? info.crate_version : null;
    if (!version) throw new Error("Redlib did not identify its version.");
  } catch (error) {
    return {
      posts,
      report: {
        adapter: "rss-only",
        attempted: 0,
        enriched: 0,
        coverage: "unavailable",
        reason: redlibTransportFailure(error, "info"),
        version: null,
        instance: base.origin,
      },
    };
  }

  const candidates = posts
    .filter((post) => canonicalRedditThreadUrl(post.url) !== null)
    .map((post) => ({ post, score: civicScore(post) }))
    .sort((a, b) => b.score - a.score || Date.parse(b.post.updated || "0") - Date.parse(a.post.updated || "0"))
    .slice(0, Math.max(0, maxThreads))
    .map(({ post }) => post);
  const replacements = new Map<string, RedditPost>();
  let attempted = 0;
  let enriched = 0;
  let partialThreads = 0;
  let lastFailure = "";

  for (const post of candidates) {
    const canonicalUrl = canonicalRedditThreadUrl(post.url);
    if (!canonicalUrl) continue;
    attempted += 1;
    const path = new URL(canonicalUrl).pathname;
    const url = new URL(`${path}?sort=confidence`, base);
    try {
      const send = () => localFetch(fetcher, url, "text/html", timeoutMs);
      const response = options.paced === false ? await send() : await scheduleRedditRequest(send);
      if (!response.ok) {
        lastFailure = redlibFailure(response.status);
        if (response.status === 429) break;
        continue;
      }
      if (!response.headers.get("content-type")?.toLowerCase().includes("text/html")) {
        lastFailure = "Redlib returned an unexpected document type; the RSS result was kept.";
        continue;
      }
      const thread = parseRedlibThreadHtml(await response.text(), canonicalUrl);
      replacements.set(post.url, {
        ...post,
        title: thread.title || post.title,
        author: thread.author || post.author,
        fullText: thread.bodyText || undefined,
        sourceAdapter: "redlib-html",
        redditScore: thread.score,
        upvoteRatio: thread.upvoteRatio,
        reportedCommentCount: thread.reportedCommentCount,
        retrievedCommentCount: thread.retrievedCommentCount,
        coverage: thread.coverage,
        enrichmentWarnings: thread.warnings,
        // The listing's own `.rss` never carries these, and on a local
        // subreddit the substance of a thread is usually in the replies.
        comments: thread.comments,
      });
      enriched += 1;
      if (thread.coverage !== "complete") partialThreads += 1;
    } catch (error) {
      lastFailure = redlibTransportFailure(error, "thread");
    }
  }

  const output = posts.map((post) => replacements.get(post.url) ?? { ...post, sourceAdapter: post.sourceAdapter ?? "reddit-rss" as const });
  const complete = attempted > 0 && enriched === attempted && partialThreads === 0;
  return {
    posts: output,
    report: {
      adapter: enriched > 0 ? "redlib" : "rss-only",
      attempted,
      enriched,
      coverage: complete ? "complete" : enriched > 0 ? "partial" : "unavailable",
      reason: complete
        ? `Redlib read ${enriched} selected discussion${enriched === 1 ? "" : "s"} in full.`
        : enriched === attempted && partialThreads > 0
          ? `Redlib read ${enriched} selected discussion${enriched === 1 ? "" : "s"}; Reddit omitted some comments.`
          : lastFailure || (attempted === 0 ? "No Reddit discussion permalinks were available to enrich." : "RSS excerpts were kept."),
      version,
      instance: base.origin,
    },
  };
}

/**
 * Fetch a list of feeds in order, pacing between them.
 *
 * `maxRequests` is a ceiling on this run, not a target: a caller asking for
 * more feeds than that gets the first few and an honest `incomplete`.
 */
export async function sweepRedditFeeds(
  urls: string[],
  maxRequests = 4,
): Promise<RedditSweep> {
  const log: RedditFetchLog[] = [];
  const posts: RedditPost[] = [];
  const seen = new Set<string>();
  let rateLimited = 0;

  const wanted = urls.slice(0, maxRequests);
  for (const url of wanted) {
    let res: Response;
    try {
      res = await pacedRedditGet(url);
    } catch (err) {
      log.push({
        url,
        ok: false,
        status: 0,
        posts: 0,
        note: err instanceof Error ? err.message.slice(0, 160) : "network error",
      });
      continue;
    }

    if (res.status === 429) {
      rateLimited += 1;
      log.push({ url, ok: false, status: 429, posts: 0, note: "rate limited" });
      if (rateLimited >= MAX_429) {
        return {
          posts,
          log,
          incomplete: true,
          reason: `Reddit rate-limited this machine ${rateLimited} times. Stopped rather than pushing. Try again in a few minutes.`,
        };
      }
      continue;
    }

    if (!res.ok) {
      log.push({ url, ok: false, status: res.status, posts: 0, note: `HTTP ${res.status}` });
      continue;
    }

    const xml = await res.text();
    const parsed = parseRedditFeed(xml);
    let added = 0;
    for (const p of parsed) {
      if (seen.has(p.url)) continue;
      seen.add(p.url);
      posts.push(p);
      added += 1;
    }
    log.push({ url, ok: true, status: res.status, posts: added });
  }

  return {
    posts,
    log,
    incomplete: urls.length > wanted.length,
    reason:
      urls.length > wanted.length
        ? `Only the first ${wanted.length} of ${urls.length} feeds were read, to stay inside Reddit's rate limit.`
        : undefined,
  };
}

/** For tests: forget the shared clock between cases. */
export function resetRedditPacing() {
  lastRequestAt = Number.NEGATIVE_INFINITY;
  gapMs = MIN_GAP_MS;
  cooldownUntil = 0;
  requestQueue = Promise.resolve();
}

export type RedditDocument = {
  ok: boolean;
  status: number;
  text: string;
  title: string;
  extras: string[];
  contentType: string;
  extractionMethod: string;
  redirectChain: string[];
};

/**
 * The `.rss` equivalent of a reddit.com URL, or `null` when the page truly
 * has none (a wiki page, `/r/<sub>/about`, a multireddit landing, the
 * reddit.com home page, and the like).
 *
 * Every one of these classes returns Atom XML `parseRedditFeed` already
 * parses, via the same browser-like-User-Agent `.rss` technique as a thread
 * permalink — Reddit does not special-case threads here, only this codebase
 * used to. Thread permalinks are handled by the caller before this is
 * reached (see `fetchRedditDocument`); this covers everything else
 * reddit-shaped:
 *
 *  - subreddit front page   `/r/<sub>/`               -> `/r/<sub>/.rss`
 *  - subreddit sort         `/r/<sub>/new`             -> `/r/<sub>/new/.rss`
 *                           `/r/<sub>/hot|rising`      -> matching `.rss`
 *                           `/r/<sub>/top`             -> `/r/<sub>/top/.rss?t=<period>`
 *  - subreddit search       `/r/<sub>/search?q=…`      -> `/r/<sub>/search.rss?q=…&restrict_sr=on[&sort=…]`
 *  - site search            `/search?q=…`              -> `/search.rss?q=…`
 *  - user page              `/user/<name>` or `/u/<name>` -> `/user/<name>/.rss`
 */
function redditFeedUrl(url: URL): string | null {
  if (isRedditThreadUrl(url)) return threadFeed(url.toString());

  // Raw path segments, still percent-encoded as Reddit expects them (e.g. a
  // multireddit's "+" must survive untouched, not become "%2B").
  const segments = url.pathname.split("/").filter(Boolean);

  if (segments.length === 2 && (segments[0] === "user" || segments[0] === "u")) {
    return `https://www.reddit.com/user/${segments[1]}/.rss`;
  }

  if (segments[0] === "search") {
    const q = url.searchParams.get("q");
    return q ? `https://www.reddit.com/search.rss?q=${encodeURIComponent(q)}` : null;
  }

  if (segments[0] === "r" && segments[1]) {
    const sub = segments[1];
    const rest = segments.slice(2);

    if (rest.length === 0) return `https://www.reddit.com/r/${sub}/.rss`;

    if (rest.length === 1 && (rest[0] === "new" || rest[0] === "hot" || rest[0] === "rising")) {
      return `https://www.reddit.com/r/${sub}/${rest[0]}/.rss`;
    }

    if (rest.length === 1 && rest[0] === "top") {
      const t = url.searchParams.get("t");
      return `https://www.reddit.com/r/${sub}/top/.rss${t ? `?t=${encodeURIComponent(t)}` : ""}`;
    }

    if (rest.length === 1 && rest[0] === "search") {
      const q = url.searchParams.get("q");
      if (!q) return null;
      const sort = url.searchParams.get("sort");
      return (
        `https://www.reddit.com/r/${sub}/search.rss?q=${encodeURIComponent(q)}&restrict_sr=on` +
        (sort ? `&sort=${encodeURIComponent(sort)}` : "")
      );
    }
  }

  return null;
}

/** A short, human-readable label for a listing feed — used as the document title/header. */
function redditListingTitle(url: URL): string {
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] === "user" || segments[0] === "u") return `u/${segments[1] ?? ""}`;
  if (segments[0] === "search") return `Reddit search: ${url.searchParams.get("q") ?? ""}`.trim();
  if (segments[0] === "r" && segments[1]) {
    const sub = segments[1];
    const rest = segments.slice(2);
    if (rest[0] === "search") return `r/${sub} search: ${url.searchParams.get("q") ?? ""}`.trim();
    if (rest[0]) return `r/${sub}/${rest[0]}`;
    return `r/${sub}`;
  }
  return url.hostname;
}

/**
 * Dark Desk F5: fetch a reddit.com/redd.it URL for the generic fetch/ingest
 * path (ingest.ts), the way `reddit.ts`'s doc comment says a curated source
 * already does it — browser-like User-Agent (fetchPublicHttp's default), the
 * `.rss` endpoint wherever one exists, paced through the same shared queue
 * and cooldown as `sweepRedditFeeds`, shared within this process.
 *
 * A thread permalink (`/r/<sub>/comments/<id>/...`) gets its `.rss` feed
 * parsed into post title + top comment excerpts. Everything else
 * reddit-shaped that `redditFeedUrl` can map — a subreddit front page or
 * sort, a subreddit or site search, a user page — gets its own `.rss`
 * listing feed, parsed the same way, one entry per post. Only a page
 * `redditFeedUrl` returns `null` for (a wiki page, `/about`, the reddit.com
 * home page, and similar pages with no feed) falls back to
 * `old.reddit.com`, which still serves plain server-rendered HTML
 * reddit.com does not. Short links resolve through paced, guarded Reddit
 * redirects to a canonical thread before fetching its RSS.
 */
/**
 * A single thread permalink, read through the Arctic Shift archive.
 *
 * Reddit's own thread `.rss` no longer answers anonymous requests, so the
 * archive is the reader here too. A redd.it short link is resolved first
 * (only redd.it is contacted, only to learn the canonical permalink), then the
 * post and its comments come from the archive, paced eight seconds apart.
 */
async function fetchRedditThreadDocument(url: URL, isShortLink: boolean): Promise<RedditDocument> {
  const redirectChain = [url.toString()];
  let threadUrl: string;
  try {
    threadUrl = isShortLink ? await resolveRedditShortLink(url.toString()) : url.toString();
  } catch (err) {
    return {
      ok: false,
      status: 0,
      text: err instanceof Error ? err.message : "network error",
      title: url.toString(),
      extras: [],
      contentType: "",
      extractionMethod: "arctic-shift",
      redirectChain,
    };
  }
  redirectChain.push(threadUrl);

  try {
    const thread = await readThreadThroughArchive(threadUrl);
    if (!thread.post) {
      return {
        ok: false,
        status: thread.log[0]?.status ?? 0,
        text: thread.reason,
        title: "Reddit thread",
        extras: [],
        contentType: "",
        extractionMethod: "arctic-shift",
        redirectChain,
      };
    }
    const title = thread.post.title || "Reddit thread";
    const author = thread.post.author ? `${thread.post.author}: ` : "";
    const body = (thread.post.fullText || thread.post.excerpt || "").trim();
    const comments = thread.comments
      .slice(0, 40)
      .map((comment) => `${comment.author ? `${comment.author}: ` : ""}${comment.bodyText}`)
      .join("\n\n");
    const text = [
      title,
      author ? `by ${thread.post.author}` : "",
      body,
      comments,
      ARCTIC_SHIFT_ATTRIBUTION,
    ]
      .filter(Boolean)
      .join("\n\n")
      .trim();
    return {
      ok: text.length >= 40,
      status: thread.log[0]?.status ?? 200,
      text,
      title,
      extras: [],
      contentType: "text/plain",
      extractionMethod: "arctic-shift",
      redirectChain,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      text: err instanceof Error ? err.message : "network error",
      title: "Reddit thread",
      extras: [],
      contentType: "",
      extractionMethod: "arctic-shift",
      redirectChain,
    };
  }
}

export async function fetchRedditDocument(url: URL): Promise<RedditDocument> {
  if (url.hostname === "redd.it" || isRedditThreadUrl(url)) {
    return fetchRedditThreadDocument(url, url.hostname === "redd.it");
  }

  const listingFeedUrl = redditFeedUrl(url);
  const isFeed = listingFeedUrl !== null;
  const fetchUrl = listingFeedUrl ?? oldRedditUrl(url);
  const redirectChain = [url.toString()];

  let res: Response;
  try {
    res = await pacedRedditGet(fetchUrl, redirectChain);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      text: err instanceof Error ? err.message : "network error",
      title: url.toString(),
      extras: [],
      contentType: "",
      extractionMethod: isFeed ? "reddit-rss" : "reddit-old",
      redirectChain,
    };
  }

  if (res.status === 429) {
    return {
      ok: false,
      status: 429,
      text: "Reddit rate-limited this request. No content was captured — try again later.",
      title: "Too many requests",
      extras: [],
      contentType: "",
      extractionMethod: isFeed ? "reddit-rss" : "reddit-old",
      redirectChain,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      text: `Reddit returned HTTP ${res.status}. No content was captured.`,
      title: url.hostname,
      extras: [],
      contentType: "",
      extractionMethod: isFeed ? "reddit-rss" : "reddit-old",
      redirectChain,
    };
  }

  if (isFeed) {
    const xml = await res.text();
    const posts = parseRedditFeed(xml);
    // A listing feed's entries are separate posts, not one thread's
    // comments — each becomes its own short block (title, author, excerpt)
    // rather than being read as a running conversation.
    const title = redditListingTitle(url);
    const body = posts
      .slice(0, 40)
      .map((p) => [p.title, p.author ? `by ${p.author}` : "", p.excerpt].filter(Boolean).join("\n"))
      .join("\n\n");
    const text = `${title}\n\n${body}`.trim();
    return {
      ok: text.length >= 40,
      status: res.status,
      text,
      title,
      extras: [],
      contentType: "text/plain",
      extractionMethod: "reddit-rss",
      redirectChain,
    };
  }

  const html = await res.text();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? titleMatch[1]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 140)
    : url.hostname;
  const text = htmlToPlainText(html).slice(0, 14000);
  return {
    ok: text.length >= 40,
    status: res.status,
    text,
    title,
    extras: [],
    contentType: "text/html",
    extractionMethod: "reddit-old",
    redirectChain,
  };
}

export type RedditSourceText = {
  ok: boolean;
  status: number;
  title: string;
  text: string;
  extractionMethod: "reddit-rss" | "reddit-thread-rss" | "arctic-shift";
};

/** How many posts a subreddit source hands the scan, and how much of each. */
const SOURCE_POSTS = 12;
const SOURCE_COMMENTS = 3;
const SOURCE_BODY_CHARS = 900;
const SOURCE_TEXT_CAP = 14_000;

/**
 * Said on every reddit source, in the text the model reads.
 *
 * The owner calls Reddit a primary source of leads. It is a primary source of
 * *tips*: what a resident posts is a reason to go find the record, and nothing
 * here may be repeated as fact. The wording has to survive being quoted out of
 * context by a model looking for something to write.
 */
const SOURCE_CONTRACT =
  "These are residents' own accounts, unverified — a lead, not a citation. " +
  "Find the document before writing anything.";

/**
 * A reddit URL as a *scan source*, rather than as one document.
 *
 * `ingestUrl` (ingest.ts) is the function the daily scan calls for every
 * accepted source. It routed YouTube and PrimeGov and had no reddit branch at
 * all, so a subreddit source fell into the generic fetch-and-strip-tags path —
 * which for reddit.com returns the JavaScript app shell. Live scan 52 lost
 * accepted source 2876 ("r/Longmont — community tips (unverified)",
 * https://www.reddit.com/r/Longmont/) to "Page had almost no readable text"
 * while `https://www.reddit.com/r/Longmont/new/.rss` answered 200 with 25 real
 * entries.
 *
 * What comes back is leads in the shape the desk already files them: title,
 * date, author, the exact permalink, the body the feed carried — or the
 * complete original post when a local Redlib is up — and, when Redlib is up,
 * the top comments, which is usually where the substance is. Coverage is
 * stated either way, so an RSS-only read says so instead of looking complete.
 *
 * Everything goes through `pacedRedditGet`: same eight-second gap, sequential,
 * same shared cooldown as the sweep.
 */
/** `/r/<sub>[/...]` → the subreddit name, or null. */
export function subredditFromRedditUrl(url: URL): string | null {
  const m = /^\/r\/([A-Za-z0-9_]{2,21})(?:\/|$)/.exec(url.pathname);
  return m ? m[1]! : null;
}

export type ArcticShiftSubredditRead = {
  posts: RedditPost[];
  report: RedditEnrichmentReport;
  log: RedditFetchLog[];
  incomplete: boolean;
  reason?: string;
};

/**
 * One archive read of a subreddit, then comments for the strongest threads.
 *
 * This replaces the old four-feed RSS sweep plus Redlib enrichment: the feeds
 * and Redlib no longer answer anonymous requests. One posts read returns up to
 * 100 recent posts, the desk's own `civicScore` orders them locally, and only
 * the strongest `maxThreads` get a second request for their comments. Removed
 * and deleted items are dropped by the parser before they reach the scorer.
 *
 * Coverage is always partial: the archive's comment count can be stale, and a
 * thread may have changed since it was archived.
 */
export async function readSubredditThroughArchive(
  sub: string,
  maxThreads = 3,
): Promise<ArcticShiftSubredditRead> {
  const postsRead = await fetchArcticShiftPosts(sub);
  const log: RedditFetchLog[] = [
    {
      url: `https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=${encodeURIComponent(sub)}`,
      ok: postsRead.report.ok,
      status: postsRead.report.status,
      posts: postsRead.posts.length,
      ...(postsRead.report.reason ? { note: postsRead.report.reason.slice(0, 200) } : {}),
    },
  ];
  const dropped = postsRead.report.skipped;
  const droppedNote = dropped > 0 ? ` ${dropped} removed, deleted or malformed item${dropped === 1 ? "" : "s"} were dropped.` : "";

  if (!postsRead.report.ok) {
    return {
      posts: [],
      log,
      incomplete: true,
      reason: postsRead.report.reason,
      report: {
        adapter: "arctic-shift",
        attempted: 0,
        enriched: 0,
        coverage: "unavailable",
        reason: postsRead.report.reason,
        version: null,
        instance: "arctic-shift",
      },
    };
  }

  const ordered = postsRead.posts
    .map((post) => ({ post, score: civicScore(post) }))
    .sort(
      (a, b) =>
        b.score - a.score || Date.parse(b.post.updated || "0") - Date.parse(a.post.updated || "0"),
    )
    .map(({ post }) => post);

  let attempted = 0;
  let enriched = 0;
  let retrievedComments = 0;
  let lastFailure = "";
  let stopped = postsRead.report.stopped;

  for (const post of ordered.slice(0, Math.max(0, maxThreads))) {
    const id = redditThreadId(post.url);
    if (!id) continue;
    attempted += 1;
    const commentsRead = await fetchArcticShiftComments(id);
    log.push({
      url: `https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=${id}`,
      ok: commentsRead.report.ok,
      status: commentsRead.report.status,
      posts: commentsRead.comments.length,
      ...(commentsRead.report.reason ? { note: commentsRead.report.reason.slice(0, 200) } : {}),
    });
    if (!commentsRead.report.ok || stopped) {
      lastFailure = commentsRead.report.reason;
      if (commentsRead.report.stopped) stopped = true;
      continue;
    }
    // Attached in place: `posts` is the desk's own array, already ordered.
    post.comments = commentsRead.comments;
    post.retrievedCommentCount = commentsRead.comments.length;
    post.coverage = "partial";
    retrievedComments += commentsRead.comments.length;
    enriched += 1;
  }

  const reasonBase =
    `The Arctic Shift archive read ${postsRead.posts.length} recent posts from r/${sub}` +
    ` and comments for ${enriched} of ${attempted} selected thread${attempted === 1 ? "" : "s"}` +
    ` (${retrievedComments} comment${retrievedComments === 1 ? "" : "s"} retrieved).` +
    droppedNote +
    " Comment counts may be wrong and are never complete.";
  const reason = stopped || (attempted > 0 && enriched < attempted)
    ? `${reasonBase}${lastFailure ? ` ${lastFailure}` : ""}`
    : reasonBase;

  return {
    posts: ordered,
    log,
    incomplete: stopped || (attempted > 0 && enriched < attempted),
    ...(stopped || (attempted > 0 && enriched < attempted) ? { reason } : {}),
    report: {
      adapter: "arctic-shift",
      attempted,
      enriched,
      coverage: enriched > 0 ? "partial" : "unavailable",
      reason,
      version: null,
      instance: "arctic-shift",
    },
  };
}

export type ArcticShiftThreadRead = {
  post: RedditPost | null;
  comments: RedditCommentExcerpt[];
  report: RedditEnrichmentReport;
  log: RedditFetchLog[];
  incomplete: boolean;
  reason: string;
};

/** The post from a permalink's slug, when the archive no longer has the post. */
function postFromPermalink(permalink: string): RedditPost | null {
  try {
    const url = new URL(permalink);
    const segments = url.pathname.split("/").filter(Boolean);
    const slug = segments[4] ?? "";
    if (!segments[3]) return null;
    const title = slug
      ? slug.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : "Reddit thread";
    return {
      title: title.slice(0, 300),
      url: `https://www.reddit.com${url.pathname.replace(/\/?$/, "/")}`,
      updated: "",
      author: "",
      excerpt: "",
      sourceAdapter: "arctic-shift",
    };
  } catch {
    return null;
  }
}

/**
 * Read one thread through the archive: its post, then its comments.
 *
 * Two requests, paced at least eight seconds apart by `arctic-shift.server.ts`.
 * The post read comes from `/api/posts/ids`; if the archive no longer holds the
 * post, the title is rebuilt from the permalink slug and the comments alone are
 * still useful. Either way the coverage is partial.
 */
export async function readThreadThroughArchive(permalink: string): Promise<ArcticShiftThreadRead> {
  const id = redditThreadId(permalink);
  const sub = subredditFromRedditUrl(new URL(permalink)) ?? "";
  const log: RedditFetchLog[] = [{ url: permalink, ok: false, status: 0, posts: 0 }];

  if (!id) {
    return {
      post: null,
      comments: [],
      log,
      incomplete: true,
      reason: "That link is not a Reddit thread permalink.",
      report: {
        adapter: "arctic-shift",
        attempted: 0,
        enriched: 0,
        coverage: "unavailable",
        reason: "That link is not a Reddit thread permalink.",
        version: null,
        instance: "arctic-shift",
      },
    };
  }

  const postRead = await fetchArcticShiftPost(id, sub);
  log[0] = {
    url: `https://arctic-shift.photon-reddit.com/api/posts/ids?ids=t3_${id}`,
    ok: postRead.report.ok,
    status: postRead.report.status,
    posts: postRead.post ? 1 : 0,
    ...(postRead.report.reason ? { note: postRead.report.reason.slice(0, 200) } : {}),
  };
  const commentsRead = await fetchArcticShiftComments(id);
  log.push({
    url: `https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=${id}`,
    ok: commentsRead.report.ok,
    status: commentsRead.report.status,
    posts: commentsRead.comments.length,
    ...(commentsRead.report.reason ? { note: commentsRead.report.reason.slice(0, 200) } : {}),
  });

  // The slug is only a fallback when the archive answered at least one of the
  // two reads. If nothing answered, there is no thread to report.
  const archiveAnswered = postRead.report.ok || commentsRead.report.ok;
  const post = postRead.post ?? (archiveAnswered ? postFromPermalink(permalink) : null);
  if (post) post.sourceAdapter = "arctic-shift";

  if (post) {
    post.comments = commentsRead.comments;
    post.retrievedCommentCount = commentsRead.comments.length;
    post.coverage = "partial";
  }

  const incomplete = !postRead.report.ok || !commentsRead.report.ok;
  const reason =
    `The Arctic Shift archive read this thread${post ? "" : " (its post was not available)"} ` +
    `and ${commentsRead.comments.length} comment${commentsRead.comments.length === 1 ? "" : "s"}. ` +
    "Comment counts may be wrong and are never complete." +
    (commentsRead.report.reason ? ` ${commentsRead.report.reason}` : "");

  return {
    post,
    comments: commentsRead.comments,
    log,
    incomplete,
    reason,
    report: {
      adapter: "arctic-shift",
      attempted: 1,
      enriched: commentsRead.report.ok ? 1 : 0,
      coverage: "partial",
      reason,
      version: null,
      instance: "arctic-shift",
    },
  };
}

/**
 * A reddit source as *scan text*, read through the Arctic Shift archive.
 *
 * The `.rss` feed and Redlib no longer answer anonymous requests, so neither is
 * called here. A subreddit source gets one archive read of up to 100 recent
 * posts plus comments for the three strongest threads; a thread source gets
 * that thread. Everything is Tier C and UNVERIFIED: a lead, never a citation.
 */
export async function fetchRedditSourceText(
  url: URL,
  _options: RedlibEnrichmentOptions = {},
): Promise<RedditSourceText> {
  const isThreadSource = url.hostname === "redd.it" || isRedditThreadUrl(url);
  const extractionMethod = "arctic-shift" as const;

  if (isThreadSource) {
    const threadUrl = url.hostname === "redd.it" ? await resolveRedditShortLink(url.toString()).catch(() => null) : url.toString();
    if (!threadUrl) {
      return {
        ok: false,
        status: 0,
        title: redditListingTitle(url),
        text: "The short Reddit link could not be resolved to a thread.",
        extractionMethod,
      };
    }
    const thread = await readThreadThroughArchive(threadUrl);
    if (!thread.post) {
      return {
        ok: false,
        status: thread.log[0]?.status ?? 0,
        title: "Reddit thread",
        text: thread.reason,
        extractionMethod,
      };
    }
    return {
      ok: true,
      status: 200,
      title: thread.post.title,
      text: renderRedditSourceText(new URL(threadUrl), "the Arctic Shift archive", [thread.post], thread.report, true),
      extractionMethod,
    };
  }

  const sub = subredditFromRedditUrl(url);
  if (!sub) {
    return {
      ok: false,
      status: 0,
      title: redditListingTitle(url),
      text:
        "This Reddit page is not a subreddit or a thread, so there is nothing the archive can read. " +
        "Point the source at a subreddit or a thread permalink.",
      extractionMethod,
    };
  }

  const read = await readSubredditThroughArchive(sub, 3);
  if (!read.posts.length) {
    return {
      ok: false,
      status: read.log[0]?.status ?? 0,
      title: redditListingTitle(url),
      text: read.reason ?? "The Arctic Shift archive returned no posts.",
      extractionMethod,
    };
  }
  return {
    ok: true,
    status: read.log[0]?.status ?? 200,
    title: redditListingTitle(url),
    text: renderRedditSourceText(url, "the Arctic Shift archive", read.posts, read.report, false),
    extractionMethod,
  };
}

function redditCommentLine(comment: { author: string | null; score: number | null; bodyText: string }): string {
  const who = comment.author ? `u/${comment.author}` : "a resident";
  const score = comment.score === null ? "" : ` (${comment.score})`;
  return `${who}${score}: ${comment.bodyText.slice(0, 400)}`;
}

function renderRedditPost(
  post: RedditPost,
  index: number,
  commentLimit: number,
): string {
  const lines = [
    `${index}. ${post.title}`,
    `   posted ${post.updated || "undated"}${post.author ? ` by ${post.author}` : ""}`,
    `   ${post.url}`,
  ];
  const body = (post.fullText || post.excerpt || "").trim();
  if (body) lines.push(`   ${body.slice(0, SOURCE_BODY_CHARS)}`);
  if (post.sourceAdapter === "redlib-html") {
    const ratio =
      typeof post.upvoteRatio === "number" ? `${Math.round(post.upvoteRatio * 100)}% upvoted` : "ratio hidden";
    lines.push(
      `   Redlib read this thread in full: ${post.redditScore ?? "score hidden"} points, ${ratio}, ` +
        `${post.reportedCommentCount ?? "unknown"} comments reported / ${post.retrievedCommentCount ?? 0} retrieved` +
        `${post.coverage === "complete" ? "" : ` — ${post.coverage ?? "unknown"} coverage`}.`,
    );
  } else if (post.sourceAdapter === "arctic-shift") {
    lines.push(`   ${ARCTIC_SHIFT_ATTRIBUTION}`);
    if (post.retrievedCommentCount !== undefined) {
      lines.push(
        `   ${post.retrievedCommentCount} comment${post.retrievedCommentCount === 1 ? "" : "s"} were in the archive; ` +
          "the reported count may be wrong, and coverage of comments is never complete.",
      );
    }
  }
  const comments = (post.comments ?? []).slice(0, commentLimit);
  if (comments.length) {
    lines.push("   top comments:");
    for (const comment of comments) lines.push(`   - ${redditCommentLine(comment)}`);
  }
  return lines.join("\n");
}

/**
 * The source text an editor's model actually reads. Kept as one pure function
 * so the framing — permalinks, coverage, the unverified contract — is asserted
 * in one place rather than reconstructed by each caller.
 */
export function renderRedditSourceText(
  url: URL,
  feedUrl: string,
  posts: RedditPost[],
  report: RedditEnrichmentReport,
  isThreadSource: boolean,
): string {
  const listing = redditListingTitle(url);
  const submission = isThreadSource
    ? posts.find((post) => {
        try {
          return isRedditSubmissionUrl(new URL(post.url));
        } catch {
          return false;
        }
      })
    : undefined;
  // A thread's feed carries the submission *and* its comments as entries; only
  // the submission is a post here, and the comments arrive through Redlib.
  const renderable = isThreadSource
    ? posts.filter((post) => {
        try {
          return isRedditSubmissionUrl(new URL(post.url));
        } catch {
          return false;
        }
      })
    : posts;
  const shown = renderable.slice(0, SOURCE_POSTS);

  const header = isThreadSource
    ? `${submission?.title ?? "Reddit thread"} — an unverified resident thread from ${listing}`
    : `${listing} — unverified resident posts read from ${feedUrl}`;
  const coverage =
    `Read ${shown.length} of ${renderable.length} ${isThreadSource ? "entries in this thread" : "posts"}, best leads first. ` +
    `${report.adapter === "arctic-shift" ? "Archive coverage" : "Reddit coverage"}: ${report.reason}`;

  const body = [
    header,
    "",
    coverage,
    SOURCE_CONTRACT,
    "",
    ...shown.map((post, i) => renderRedditPost(post, i + 1, SOURCE_COMMENTS)),
  ].join("\n\n");

  return body.slice(0, SOURCE_TEXT_CAP);
}

/**
 * Same path/query on old.reddit.com — still server-rendered HTML, unlike
 * reddit.com's JS app shell. Used only when `redditFeedUrl` returns `null`
 * — a page with no `.rss` equivalent (a wiki page, `/about`, the reddit.com
 * home page, and similar). Short links are resolved separately before this
 * fallback is even considered.
 */
function oldRedditUrl(url: URL): string {
  try {
    const u = new URL(url.toString());
    u.hostname = "old.reddit.com";
    return u.toString();
  } catch {
    return url.toString();
  }
}
