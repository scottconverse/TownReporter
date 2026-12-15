/**
 * Pages suggested on a website the paper already watches are READ by the scan.
 *
 * Spec 5f (source-intake.ts) attaches a suggestion on a held website to the
 * source that owns the site and leaves its status alone. That is right for the
 * source list, but it meant the page itself was never opened: a newsletter that
 * posts each issue at its own address (the Longmont Brief, "Longmont's Top News
 * - <date>") put every new issue on the list as a suggestion, and the desk only
 * ever read the front page. The digest issue is where the items are.
 *
 * So, while the scan reads a source, it also reads the NEW suggestions on that
 * source's website, as extra documents of that source:
 *   - only the source that owns the website does it (the lowest-id accepted,
 *     trial or dormant source on that site, the same owner intake uses);
 *   - only suggestions still waiting (`proposed`), never read before
 *     (`last_fetched_at` is null);
 *   - first the recent ones (made in the last few days), newest first, up to
 *     the per-site cap; then at most two older ones (still within the 45-day
 *     backlog window), newest first, while room remains under the same cap;
 *   - a page the source's own read already carried as a linked article is not
 *     read twice.
 * Nothing here changes a suggestion's status or accepts a source.
 *
 * Pure selection lives here so it can be tested without a scan; the reading
 * (politeness, retries, cancel) stays in the scan loop in desk.ts.
 */
import type { Sql } from "../db.ts";
import { normalizeSourceUrl } from "./lead-match.ts";
import { neverTry, siteOf } from "./source-intake.ts";

/** A suggestion older than this has waited too long to be "today's issue". */
export const SAME_SITE_MAX_AGE_DAYS = 3;
/** Older never-read suggestions are drained only from this recent a backlog. */
export const SAME_SITE_BACKLOG_MAX_AGE_DAYS = 45;
/** The most suggested pages read for one website in one scan. */
export const SAME_SITE_PER_SITE_CAP = 6;
/** The most OLDER suggestions read for one website in one scan. */
export const SAME_SITE_BACKLOG_PER_SITE_CAP = 2;

const OWNING_STATUSES = ["accepted", "trial", "dormant"];

export type SameSiteSuggestion = { id: number; url: string; title: string };

export type SameSiteSuggestionPlan = {
  /** website -> the source that owns it. */
  ownerBySite: Map<string, number>;
  /** website -> its recent waiting suggestions, newest first. */
  waitingBySite: Map<string, SameSiteSuggestion[]>;
  /** website -> older never-read suggestions (3 to 45 days old), newest first. */
  olderBySite: Map<string, SameSiteSuggestion[]>;
};

/**
 * Read, once per scan, who owns each website and which suggestions are waiting.
 * Two small reads of this newsroom's own rows; it writes nothing.
 */
export async function planSameSiteSuggestions(
  sql: Sql,
  newsroomId: number,
  maxAgeDays = SAME_SITE_MAX_AGE_DAYS,
): Promise<SameSiteSuggestionPlan> {
  const owners = await sql.query<{ id: number; url: string }>(
    "select id, url from sources where newsroom_id = $1 and status = any($2::text[]) order by id",
    [newsroomId, OWNING_STATUSES],
  );
  const ownerBySite = new Map<string, number>();
  for (const row of owners) {
    const site = siteOf(row.url);
    if (site && !ownerBySite.has(site)) ownerBySite.set(site, Number(row.id));
  }
  const recentDays = Math.max(0, Math.floor(maxAgeDays));
  const waiting = await sql.query<{ id: number; url: string; title: string | null }>(
    `select id, url, title from sources
      where newsroom_id = $1 and status = 'proposed' and last_fetched_at is null
        and created_at > now() - ($2::int * interval '1 day')
      order by created_at desc, id desc`,
    [newsroomId, recentDays],
  );
  const waitingBySite = new Map<string, SameSiteSuggestion[]>();
  const add = (
    map: Map<string, SameSiteSuggestion[]>,
    rows: readonly { id: number; url: string; title: string | null }[],
  ) => {
    for (const row of rows) {
      const site = siteOf(row.url);
      if (!site || neverTry(site) || !ownerBySite.has(site)) continue;
      const list = map.get(site) ?? [];
      list.push({ id: Number(row.id), url: row.url, title: (row.title ?? "").trim() });
      map.set(site, list);
    }
  };
  add(waitingBySite, waiting);
  /*
    The backlog: never-read suggestions older than the recent window but still
    inside 45 days. They are read only after the recent ones, newest first, up
    to two per website per scan (suggestionsToRead enforces the sub-cap).
  */
  const olderBySite = new Map<string, SameSiteSuggestion[]>();
  if (recentDays < SAME_SITE_BACKLOG_MAX_AGE_DAYS) {
    const older = await sql.query<{ id: number; url: string; title: string | null }>(
      `select id, url, title from sources
        where newsroom_id = $1 and status = 'proposed' and last_fetched_at is null
          and created_at <= now() - ($2::int * interval '1 day')
          and created_at > now() - ($3::int * interval '1 day')
        order by created_at desc, id desc`,
      [newsroomId, recentDays, SAME_SITE_BACKLOG_MAX_AGE_DAYS],
    );
    add(olderBySite, older);
  }
  return { ownerBySite, waitingBySite, olderBySite };
}

/**
 * The suggestions this source should read now: none unless it owns its website,
 * minus pages the source already carried, minus what this scan already took for
 * the site, capped. Pure.
 */
export function suggestionsToRead(
  plan: SameSiteSuggestionPlan,
  source: { id: number; url: string },
  alreadyCarried: readonly string[],
  takenForSite: number,
  cap = SAME_SITE_PER_SITE_CAP,
): SameSiteSuggestion[] {
  const site = siteOf(source.url);
  if (!site || plan.ownerBySite.get(site) !== source.id) return [];
  const room = Math.max(0, cap - takenForSite);
  if (room === 0) return [];
  const skip = new Set([source.url, ...alreadyCarried].map(normalizeSourceUrl));
  const out: SameSiteSuggestion[] = [];
  for (const suggestion of plan.waitingBySite.get(site) ?? []) {
    const key = normalizeSourceUrl(suggestion.url);
    if (skip.has(key)) continue;
    skip.add(key);
    out.push(suggestion);
    if (out.length >= room) break;
  }
  let olderTaken = 0;
  if (out.length < room) {
    for (const suggestion of plan.olderBySite.get(site) ?? []) {
      const key = normalizeSourceUrl(suggestion.url);
      if (skip.has(key)) continue;
      skip.add(key);
      out.push(suggestion);
      olderTaken += 1;
      if (out.length >= room || olderTaken >= SAME_SITE_BACKLOG_PER_SITE_CAP) break;
    }
  }
  return out;
}

/** The coverage sentence for a source that also read suggested pages. */
export function sameSiteCoverageNote(urls: readonly string[]): string {
  if (!urls.length) return "";
  const shown = urls.slice(0, SAME_SITE_PER_SITE_CAP).join(", ");
  return `Also read ${urls.length} new page${urls.length === 1 ? "" : "s"} suggested on this website: ${shown}.`;
}
