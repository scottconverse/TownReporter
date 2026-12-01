/**
 * Reading a subreddit through the Arctic Shift archive.
 *
 * Reddit closed anonymous access in November 2026: the `.rss` feeds answer 404,
 * `.json` and OAuth 403, and reader front-ends 404 too. The Arctic Shift
 * archive (https://arctic-shift.photon-reddit.com) still serves public posts
 * and comments with no login. Its owner asks callers to respect the published
 * rate limits and not to work around them — see `arctic-shift.server.ts` for
 * the pacing that keeps this one reader inside that request.
 *
 * This module is the pure half: URLs, validation, deletion filtering, and the
 * mapping into the desk's existing `RedditPost` shape. Everything the archive
 * returns is untrusted: it is bounded here, and anything shaped wrong is
 * skipped rather than thrown.
 *
 * The archive is a *copy*. A post may have been edited or removed since, and a
 * comment count may be stale. Nothing read here is a complete picture of a
 * thread, and nothing here is ever a citation — only a reason to go look.
 */
import type { RedditCommentExcerpt, RedditPost } from "./reddit.ts";

/** Fixed origin: https only, never derived from input. */
export const ARCTIC_SHIFT_ORIGIN = "https://arctic-shift.photon-reddit.com";

/**
 * Reddit subreddit names are letters, digits and underscores, 2–21 characters
 * (`/r/wa` and `/r/nj` are real two-letter state subreddits). Anything else —
 * a path, a query, a host, a space — is refused before a URL is built, so the
 * subreddit can never steer the request off the fixed origin.
 */
export function isSafeSubredditName(sub: unknown): sub is string {
  return typeof sub === "string" && /^[A-Za-z0-9_]{2,21}$/.test(sub) && !/^_+$/.test(sub);
}

/** A Reddit thing id (the `abc123` in a permalink): lowercase base36, bounded. */
export function isSafeRedditId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9]{1,16}$/i.test(id);
}

/** `https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=…&limit=100&sort=desc` */
export function arcticShiftPostsUrl(sub: string): string {
  if (!isSafeSubredditName(sub)) throw new Error("Unsafe subreddit name");
  const url = new URL("/api/posts/search", ARCTIC_SHIFT_ORIGIN);
  url.searchParams.set("subreddit", sub);
  url.searchParams.set("limit", "100");
  url.searchParams.set("sort", "desc");
  return url.toString();
}

/**
 * One post by id, for a thread permalink that is older than the latest page.
 *
 * The archive's own lookup for exactly this: `ids=t3_<id>`. Same fixed origin,
 * same validation as the listing read.
 */
export function arcticShiftPostIdsUrl(id: string): string {
  if (!isSafeRedditId(id)) throw new Error("Unsafe Reddit post id");
  const url = new URL("/api/posts/ids", ARCTIC_SHIFT_ORIGIN);
  url.searchParams.set("ids", `t3_${id.toLowerCase()}`);
  return url.toString();
}

/** `https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=…&limit=9999` */
export function arcticShiftCommentsUrl(linkId: string): string {
  if (!isSafeRedditId(linkId)) throw new Error("Unsafe Reddit post id");
  const url = new URL("/api/comments/tree", ARCTIC_SHIFT_ORIGIN);
  url.searchParams.set("link_id", linkId);
  url.searchParams.set("limit", "9999");
  return url.toString();
}

/** The `abc123` in `https://www.reddit.com/r/<sub>/comments/abc123/<slug>/`. */
export function redditThreadId(permalink: string): string | null {
  try {
    const url = new URL(permalink);
    if (url.hostname !== "reddit.com" && !url.hostname.endsWith(".reddit.com")) return null;
    const m = /^\/r\/[^/]+\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(url.pathname);
    return m && isSafeRedditId(m[1]) ? m[1]!.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * The id in a redd.it short link: `https://redd.it/<id>`.
 *
 * The id is in the path, so the archive can be asked directly and no Reddit
 * host is contacted. Only the plain one-segment shape is accepted; anything
 * else returns null so the caller can say plainly that it cannot be read.
 */
export function redditShortLinkId(shortUrl: string): string | null {
  try {
    const url = new URL(shortUrl);
    if (url.hostname !== "redd.it") return null;
    const m = /^\/([A-Za-z0-9]{4,12})\/?$/.exec(url.pathname);
    return m && isSafeRedditId(m[1]) ? m[1]!.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Subreddit and id from an archive `permalink`, or null when it is not thread-shaped. */
function permalinkSubAndId(raw: string): { sub: string; id: string } | null {
  const m = /^\/r\/([A-Za-z0-9_]+)\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(raw);
  return m ? { sub: m[1]!, id: m[2]!.toLowerCase() } : null;
}

/**
 * `[removed]`, `[deleted]`, and the longer markers Reddit really leaves behind:
 * `[ Removed by Reddit ]`, `[ removed by moderators ]`, and the very long
 * `[ Removed by Reddit on account of violating the [content policy](/help/contentpolicy). ]`
 * — in any case, with extra spaces, and even with a nested link in the reason.
 *
 * The whole value must be that bracketed marker: it opens with `[` and the
 * word removed/deleted, and the value ends with `]`. Text that only mentions
 * the word, or opens with `[removed]` but keeps talking, is not a removal.
 */
const REMOVED_MARKER = /^\[\s*(?:removed|deleted)\b(?:\s+by\b[\s\S]*)?\s*\]$/i;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function boundedString(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim().slice(0, max);
}

function boundedInt(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : null;
}

function boundedRatio(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

/** Seconds since the epoch → an ISO timestamp, or "" when implausible. */
function isoFromEpochSeconds(value: unknown): string {
  const n = boundedInt(value, 0, 4_102_444_800);
  if (n === null || n < 1_113_427_200) return "";
  return new Date(n * 1000).toISOString();
}

/**
 * True when a post or comment was removed or deleted.
 *
 * Checked before scoring, filing or saving. `author` and the body are both
 * tested because Reddit blanks one or the other depending on how it went, and
 * `removed_by_category` catches a removal that left the text in place.
 */
export function isRemovedOrDeleted(item: Record<string, unknown>): boolean {
  const author = boundedString(item.author, 80);
  const text = boundedString(item.selftext, 200) || boundedString(item.body, 200);
  const title = boundedString(item.title, 300);
  const removedBy = boundedString(item.removed_by_category, 80);
  return (
    REMOVED_MARKER.test(author) ||
    REMOVED_MARKER.test(text) ||
    REMOVED_MARKER.test(title) ||
    removedBy.length > 0
  );
}

export type ArcticShiftEnvelope = { data: unknown[] | null; error: string | null };

/** `{ data, error }` — data may legitimately be null, error may be absent. */
export function parseArcticShiftEnvelope(input: unknown): ArcticShiftEnvelope {
  // A bare array is accepted as the data, so one of the archive's other
  // endpoints returning a list directly cannot blank the read.
  if (Array.isArray(input)) return { data: input, error: null };
  const root = record(input);
  if (!root) return { data: null, error: "The archive did not return a JSON object." };
  const error =
    typeof root.error === "string" && root.error.trim()
      ? root.error.trim().slice(0, 300)
      : root.error != null && typeof root.error !== "object"
        ? String(root.error).slice(0, 300)
        : null;
  // The archive returns an array for both endpoints used here. A single-object
  // `data` (the shape some of its other endpoints use) is wrapped rather than
  // thrown away, so one post-by-id answer is still readable.
  const data = Array.isArray(root.data)
    ? root.data
    : root.data !== null && typeof root.data === "object"
      ? [root.data]
      : null;
  return { data, error };
}

export type ArcticShiftParseResult<T> = { items: T[]; error: string | null; skipped: number };

/**
 * A post's permalink is the durable citation; anything else is rebuilt from the
 * id. Returns "" when neither the archive nor the caller's subreddit can form a
 * real permalink (an id-only read with no subreddit and no archive permalink).
 */
function postPermalink(item: Record<string, unknown>, sub: string, id: string): string {
  const raw = boundedString(item.permalink, 300);
  if (permalinkSubAndId(raw)) {
    const path = raw.split("?")[0]!.split("#")[0]!;
    return `https://www.reddit.com${path}`;
  }
  if (!sub) return "";
  return `https://www.reddit.com/r/${sub}/comments/${id}/`;
}

/**
 * Map archive posts into the desk's `RedditPost`.
 *
 * Bounded field by field: a title over 300 characters is cut, a missing id or
 * title skips the item, an implausible timestamp becomes "" (the desk already
 * treats an undated post as manual-file-only). Removed or deleted posts never
 * reach the scorer.
 */
export function parseArcticShiftPosts(input: unknown, sub: string): ArcticShiftParseResult<RedditPost> {
  const { data, error } = parseArcticShiftEnvelope(input);
  // A non-empty error means the read failed, even when data came back too.
  if (error) return { items: [], error, skipped: 0 };
  if (!data) {
    return { items: [], error: "The archive returned no post data.", skipped: 0 };
  }
  const out: RedditPost[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  const wantedSub = sub ? sub.toLowerCase() : "";
  for (const raw of data) {
    const item = record(raw);
    if (!item || isRemovedOrDeleted(item)) {
      skipped += 1;
      continue;
    }
    const id = boundedString(item.id, 16) || (/^t3_([a-z0-9]+)$/i.exec(boundedString(item.name, 20))?.[1] ?? "");
    const title = boundedString(item.title, 300);
    if (!isSafeRedditId(id) || !title) {
      skipped += 1;
      continue;
    }
    const lowered = id.toLowerCase();
    // The archive's permalink is the authority on where the post belongs. A
    // listing item from another subreddit, or a permalink naming a different
    // id, is not the post that was asked for.
    const link = permalinkSubAndId(boundedString(item.permalink, 300));
    if (link) {
      if (wantedSub && link.sub.toLowerCase() !== wantedSub) {
        skipped += 1;
        continue;
      }
      if (link.id !== lowered) {
        skipped += 1;
        continue;
      }
    }
    const url = postPermalink(item, sub, lowered);
    if (!url || seen.has(url)) {
      skipped += 1;
      continue;
    }
    seen.add(url);
    const selftext = boundedString(item.selftext, 20_000);
    const author = boundedString(item.author, 80);
    out.push({
      title,
      url,
      updated: isoFromEpochSeconds(item.created_utc),
      author,
      excerpt: selftext.slice(0, 600),
      ...(selftext ? { fullText: selftext } : {}),
      sourceAdapter: "arctic-shift",
      redditScore: boundedInt(item.score, -1_000_000, 1_000_000),
      upvoteRatio: boundedRatio(item.upvote_ratio),
      reportedCommentCount: boundedInt(item.num_comments, 0, 1_000_000),
      // A stale count is not a retrieval: nothing has been read yet.
      coverage: "unknown",
    });
  }
  return { items: out, error: null, skipped };
}

const MAX_COMMENT_DEPTH = 6;
const MAX_COMMENTS_RETURNED = 200;

/**
 * Flatten the comment tree the archive returns.
 *
 * The tree endpoint nests replies under `replies` when it has them, and hands
 * back a flat array when it does not, so both shapes are walked. Removed and
 * deleted comments are dropped here, before they can be quoted. The result is
 * sorted by score, best first, because that is what the desk renders.
 */
export function parseArcticShiftComments(input: unknown): ArcticShiftParseResult<RedditCommentExcerpt> {
  const { data, error } = parseArcticShiftEnvelope(input);
  // A non-empty error means the read failed, even when data came back too.
  if (error) return { items: [], error, skipped: 0 };
  if (!data) {
    return { items: [], error: "The archive returned no comment data.", skipped: 0 };
  }
  const out: RedditCommentExcerpt[] = [];
  let skipped = 0;
  let visited = 0;

  const walk = (nodes: unknown[], depth: number): void => {
    if (depth > MAX_COMMENT_DEPTH) return;
    for (const raw of nodes) {
      if (visited >= 2_000) return;
      visited += 1;
      // A tree node is `{ kind: "t1", data: { …comment } }`; the flat shape is
      // the comment itself. Both are accepted.
      const wrapper = record(raw);
      const item = wrapper?.kind === "t1" ? record(wrapper.data) : wrapper;
      if (!item) {
        skipped += 1;
        continue;
      }
      // Replies are a Listing (`{ kind: "Listing", data: { children: […] } }`)
      // when present, an empty string or absent when not.
      const repliesRaw = item.replies;
      const listingData = record(record(repliesRaw)?.data);
      const listingChildren =
        listingData && Array.isArray(listingData.children) ? (listingData.children as unknown[]) : [];
      const replies = Array.isArray(repliesRaw) ? repliesRaw : listingChildren;
      if (isRemovedOrDeleted(item)) {
        skipped += 1;
      } else {
        const body = boundedString(item.body, 4_000);
        const author = boundedString(item.author, 80);
        if (body) {
          out.push({
            author: author || null,
            score: boundedInt(item.score, -1_000_000, 1_000_000),
            bodyText: body,
          });
        } else {
          skipped += 1;
        }
      }
      if (replies.length) walk(replies, depth + 1);
    }
  };
  walk(data, 0);
  out.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return { items: out.slice(0, MAX_COMMENTS_RETURNED), error: null, skipped };
}
