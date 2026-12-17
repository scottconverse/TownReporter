import { getSql, type Sql } from "../db.ts";
import { PAPER } from "../paper.ts";
import { defaultStoryArea } from "../story-area.ts";

export type BackfillMatch = {
  id: number;
  newsroomId: number;
  headline: string;
};

export type BackfillResult = {
  dryRun: boolean;
  scanned: number;
  updated: number;
  skippedRoutine: number;
  matched: BackfillMatch[];
};

type Place = { city: string; state: string; county: string | null };

type SettingsRow = {
  newsroom_id: number;
  onboarded: boolean;
  city: string | null;
  state: string | null;
  county: string | null;
};

type ArticleRow = {
  id: number;
  newsroom_id: number;
  headline: string;
  body: string;
  routine: boolean;
};

const EMPTY_PLACE: Place = { city: "", state: "", county: null };

/*
  The same identity `getPaperPlace` reads, without importing the server-fn
  module so this can run from a plain node script and a node --test file.
  A newsroom that has not finished setup names no place, just as the public
  identity does not; an onboarded row with a null city/state falls back to the
  shipped paper the way `getPaperConfig` does.
*/
async function loadPlaces(sql: Sql): Promise<Map<number, Place>> {
  const rows = await sql<SettingsRow>`
    select ps.newsroom_id,
           coalesce(ps.onboarded, false) as onboarded,
           ps.city,
           ps.state,
           (select ds.county from dark_settings ds
             where ds.newsroom_id = ps.newsroom_id limit 1) as county
    from paper_settings ps
  `;
  const places = new Map<number, Place>();
  for (const row of rows) {
    if (!row.onboarded) {
      places.set(row.newsroom_id, EMPTY_PLACE);
      continue;
    }
    places.set(row.newsroom_id, {
      city: (row.city ?? PAPER.city).trim(),
      state: (row.state ?? PAPER.state).trim(),
      county: row.county?.trim() || null,
    });
  }
  return places;
}

/**
 * One-time, idempotent backfill for the state ground: published stories whose
 * `area` is still null and whose own words now classify as `colorado` are
 * tagged. Every other null row (home town, Nearby, county, or still no ground)
 * is left untouched, so the owner's "no area counts as the home town" rule
 * holds for the archive.
 *
 * Routine roundup publications are skipped and counted separately: their body
 * can mention Colorado without the roundup itself being a Colorado story.
 */
export async function backfillColoradoArea(options: {
  dryRun?: boolean;
  newsroomId?: number;
} = {}): Promise<BackfillResult> {
  const sql = await getSql();
  const dryRun = Boolean(options.dryRun);
  const newsroomId = options.newsroomId ?? null;

  const rows = await sql<ArticleRow>`
    select a.id, a.newsroom_id, a.headline, a.body,
           exists (
             select 1 from routine_notice_publications p
             where p.article_id = a.id
               and p.newsroom_id = a.newsroom_id
               and p.channel in ('today', 'weekend', 'deadlines')
           ) as routine
    from articles a
    where a.status = 'published'
      and a.area is null
      and (${newsroomId}::integer is null or a.newsroom_id = ${newsroomId}::integer)
    order by a.id
  `;

  const places = await loadPlaces(sql);
  const result: BackfillResult = {
    dryRun,
    scanned: rows.length,
    updated: 0,
    skippedRoutine: 0,
    matched: [],
  };

  for (const row of rows) {
    if (row.routine) {
      result.skippedRoutine += 1;
      continue;
    }
    const place = places.get(row.newsroom_id) ?? EMPTY_PLACE;
    const area = defaultStoryArea(
      { headline: String(row.headline ?? ""), body: String(row.body ?? "") },
      place,
    );
    if (area !== "colorado") continue;
    result.matched.push({ id: row.id, newsroomId: row.newsroom_id, headline: row.headline });
    if (dryRun) continue;
    const changed = await sql<{ id: number }>`
      update articles
      set area = 'colorado'
      where id = ${row.id} and area is null
      returning id
    `;
    result.updated += changed.length;
  }

  return result;
}
