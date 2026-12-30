/**
 * How old is the page a story came from?
 *
 * Dec 29 2026: a scan opened a Sept. 2 article, was never told its date, and
 * filed three "new" leads from it. The page stated its own date all along.
 * These helpers read that date and answer one question: is this old news?
 *
 * Every rule leans the same way: a page with no date, or a story that is still
 * to come, is never called old.
 */
export type PageDates = { published: string | null; modified: string | null };

/** A lead whose pages are all older than this is held as old news. */
export const OLD_NEWS_DAYS = 45;
/** The simpler writer warns about a source older than this. */
export const DATED_SOURCE_DAYS = 14;
/** Starts the `why` of a lead held as old news; the automatic draft rule reads it. */
export const OLD_NEWS_MARK = "Old news: ";

/** Marks a watched list or home page in the map of pages read: its own date says nothing. */
export const WATCHED_PAGE = "";

/**
 * One page's key in that map. The query stays, because `story?id=1` and
 * `story?id=2` are two pages. (The two `normalizeSourceUrl` functions in this
 * app differ from each other, so the scan and the filing both use this one.)
 */
export function pageKey(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\/(www\.)?/i, "")
    .replace(/#.*$/, "")
    .replace(/\/+(?=\?|$)/, "")
    .toLowerCase();
}
const hostOf = (url: string) => pageKey(url).split(/[/?]/)[0]!;

/** The reason a scan held this lead, for the Queue, or null. */
export function oldNewsReason(why: string | null | undefined): string | null {
  return why?.match(/^Old news: the source page is dated [^.]*\./)?.[0] ?? null;
}
/** The lead's own summary, without that reason. */
export function withoutOldNewsReason(why: string): string {
  const reason = oldNewsReason(why);
  return reason ? why.slice(reason.length).trim() : why;
}

const DAY_MS = 86_400_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function isoDay(year: number, month: number, day: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  return at.toISOString().slice(0, 10);
}

function dayOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const iso = raw.trim().match(/^(20\d\d)-(\d\d)-(\d\d)/);
  return iso ? isoDay(Number(iso[1]), Number(iso[2]), Number(iso[3])) : null;
}

const latest = (days: (string | null)[]): string | null =>
  days.filter((day): day is string => Boolean(day)).sort().at(-1) ?? null;

function metaDays(html: string, names: RegExp): string[] {
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!names.test(tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1] ?? "")) continue;
    const day = dayOf(tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1]);
    if (day) out.push(day);
  }
  return out;
}

/** The page's own nodes only: a nested "related stories" list is not its date. */
function jsonLdNodes(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const blocks = html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi);
  for (const block of blocks) {
    try {
      const parsed: unknown = JSON.parse(block[1]!);
      for (const node of Array.isArray(parsed) ? parsed : [parsed]) {
        if (!node || typeof node !== "object") continue;
        const graph = (node as Record<string, unknown>)["@graph"];
        out.push(node as Record<string, unknown>);
        if (Array.isArray(graph)) out.push(...graph.filter((n) => n && typeof n === "object"));
      }
    } catch {
      /* A broken block is no date. */
    }
  }
  return out;
}

export function readPageDates(html: string): PageDates {
  const nodes = jsonLdNodes(html);
  return {
    published: latest([
      ...metaDays(html, /^(article:published_time|datePublished|parsely-pub-date)$/i),
      ...nodes.map((node) => dayOf(node.datePublished)),
    ]),
    modified: latest([
      ...metaDays(html, /^(article:modified_time|og:updated_time|dateModified)$/i),
      ...nodes.map((node) => dayOf(node.dateModified)),
    ]),
  };
}

/** The date in an address such as /2026/12/24/story or /news/2026-12-24/story. */
export function urlDay(url: string): string | null {
  const m = url.match(/\/(20\d\d)[/-](\d{1,2})[/-](\d{1,2})(?=\/|$)/);
  return m ? isoDay(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

export function pageDay(url: string, dates?: PageDates | null): string | null {
  return latest([dates?.published ?? null, dates?.modified ?? null]) ?? urlDay(url);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** "Sept. 2, 2026"-style words for an ISO day. */
export function plainDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });
}

/** The PUBLISHED line of one page in the scan prompt, or "" when it states no date. */
export function publishedLine(url: string, dates: PageDates | null | undefined, today: string): string {
  const published = dates?.published ?? urlDay(url);
  const newest = pageDay(url, dates);
  if (!published || !newest) return "";
  const updated = newest > published ? `, updated ${newest}` : "";
  const age = daysBetween(newest, today);
  return `PUBLISHED: ${published}${updated}${age > OLD_NEWS_DAYS ? ` (OLD ARTICLE: ${age} days ago)` : ""}\n`;
}

/**
 * The last day the event could be, or null when the words give none. A date
 * with no year is read as the first such date after the article (less a few
 * months, for an article that looks back).
 */
export function eventDay(raw: string | null | undefined, published: string): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const lastOfMonth = (y: number, m: number) => isoDay(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate());
  const found: (string | null)[] = [
    ...[...text.matchAll(/\b20\d\d-\d\d-\d\d/g)].map((m) => dayOf(m[0])),
    ...[...text.matchAll(/\b(20\d\d)-(\d\d)\b(?!-\d)/g)].map((m) => lastOfMonth(Number(m[1]), Number(m[2]))),
    ...[...text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g)].map((m) =>
      isoDay(Number(m[3]), Number(m[1]), Number(m[2])),
    ),
  ];
  const year = text.match(/\b(20\d\d)\b(?!-\d)/)?.[1];
  const named = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{1,2})(?!\d))?/gi;
  for (const m of text.matchAll(named)) {
    const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1;
    const on = (y: number) =>
      m[2] ? isoDay(y, month, Number(m[2])) : lastOfMonth(y, month);
    if (year) {
      found.push(on(Number(year)));
      continue;
    }
    const base = Number(published.slice(0, 4));
    found.push(
      [on(base - 1), on(base), on(base + 1)].find((day) => day && daysBetween(day, published) <= 120) ?? null,
    );
  }
  // A bare year says little; only a year after the article is still to come.
  if (!found.some(Boolean) && year && year > published.slice(0, 4)) found.push(`${year}-12-31`);
  return latest(found);
}

/**
 * Is this lead old news? Only when every page it cites that the scan can date
 * is older than OLD_NEWS_DAYS, no page the scan read is undated, and its event
 * is not recent or still to come. Returns the page's day, for the reason.
 *
 * `read` holds every page the scan opened, by `pageKey`; null marks one with no
 * date. A watched list page on the old article's own site is only where the
 * article was listed, so it does not make the article fresh.
 */
export function oldNewsDay(input: {
  urls: readonly string[];
  eventDate?: string | null;
  read: ReadonlyMap<string, string | null>;
  today: string;
}): string | null {
  const days: string[] = [];
  const datedHosts = new Set<string>();
  const watchedHosts: string[] = [];
  for (const url of input.urls) {
    const known = input.read.get(pageKey(url));
    if (known === null) return null;
    if (known === WATCHED_PAGE) {
      watchedHosts.push(hostOf(url));
      continue;
    }
    const day = known ?? urlDay(url);
    if (!day) continue;
    days.push(day);
    datedHosts.add(hostOf(url));
  }
  if (watchedHosts.some((host) => !datedHosts.has(host))) return null;
  const newest = latest(days);
  if (!newest || daysBetween(newest, input.today) <= OLD_NEWS_DAYS) return null;
  const event = eventDay(input.eventDate, newest);
  if (event && daysBetween(event, input.today) <= OLD_NEWS_DAYS) return null;
  return newest;
}
