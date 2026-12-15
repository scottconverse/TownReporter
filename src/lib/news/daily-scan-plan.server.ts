import { orderAcceptedSources } from "./scan-supply.ts";
import type { Sql } from "../db.ts";
import { ensureDailyScanPolicySchema, planDailySourceRotation } from "./daily-scan.ts";
import { loadSourceScanPreferences } from "./source-scan-preferences.server.ts";
import { scheduledScanCoverage } from "./scan-source-coverage.ts";
import { siteOf } from "./source-intake.ts";
import { yieldScore, type YieldRow } from "./source-yield.ts";
import { looksLikeHomeOrListPage } from "./lead-source-page.ts";

/**
 * Spec 5a: a source's score for ordering, with the website fallback. A source
 * with fewer than 3 reads has no score of its own and uses the best score of
 * the other sources on its website (`siteOf`, max of `yieldScore` per site).
 * A source with its own score keeps it, even a score of 0.
 */
export function yieldScoresByWebsite(
  pool: ReadonlyArray<{ id: number; url: string }>,
  yields: ReadonlyArray<YieldRow>,
): Map<number, number | null> {
  const urlById = new Map(pool.map((source) => [source.id, source.url]));
  const own = new Map<number, number | null>();
  const bestBySite = new Map<string, number>();
  for (const row of yields) {
    const score = yieldScore(row);
    own.set(row.source_id, score);
    if (score == null) continue;
    const site = siteOf(urlById.get(row.source_id) ?? "");
    if (!site) continue;
    const best = bestBySite.get(site);
    if (best == null || score > best) bestBySite.set(site, score);
  }
  const scores = new Map<number, number | null>();
  for (const source of pool) {
    const site = siteOf(source.url);
    scores.set(source.id, own.get(source.id) ?? (site ? bestBySite.get(site) ?? null : null));
  }
  return scores;
}

/** Both scheduled and editor-started daily scans use this saved policy plan. */
export async function dailyScanPlan(sql: Sql, newsroomId: number, policy?: any, allAccepted = false) {
  await ensureDailyScanPolicySchema(sql);
  const p = policy ?? (await sql.query<any>(
    "select * from daily_scan_policies where newsroom_id=$1", [newsroomId],
  ))[0];
  if (!p) throw new Error("Save the daily scan settings before running a daily scan.");
  const pool = await sql.query<any>(
    "select id,url,title,kind,tier,status,last_hash,last_fetched_at,last_error,last_ok_at,retry_after,retry_after_note,blocked_at,blocked_attempts,consecutive_failures,next_due_at from sources where newsroom_id=$1 and status='accepted' order by id",
    [newsroomId],
  );
  // Dynamic sources unit 5 (D169): each source's news score from the nightly source_yield.
  const yields = await sql.query<YieldRow>(
    "select source_id,reads_90,leads_per_read,published_per_read,bad_source_kills_90 from source_yield where newsroom_id=$1",
    [newsroomId],
  );
  const scoreById = yieldScoresByWebsite(pool, yields);
  const preferences = await loadSourceScanPreferences(sql, newsroomId);
  const preferenceById = new Map(preferences.map((preference) => [preference.sourceId, preference]));
  /*
    Scott's Nov 20 2026 order: every registry source is in the scheduled daily
    scan and re-read at least weekly. Pinning them here, rather than trusting
    the general rotation, is what makes that true on a newsroom with more news
    sources than the cap.
  */
  const registrySourceIds = (
    await sql.query<{ source_id: number }>(
      "select distinct source_id from resource_sources where newsroom_id = $1",
      [newsroomId],
    )
  ).map((row) => Number(row.source_id));
  const rotation = planDailySourceRotation({
    facts: pool.map((source: any) => ({
      ...source,
      next_due_at: source.next_due_at ? new Date(source.next_due_at).toISOString() : null,
      yield_score: scoreById.get(source.id) ?? null,
      purpose_preference: preferenceById.get(source.id)?.purpose ?? null,
    })),
    selectedSourceIds: p.selected_source_ids ?? [],
    everyDayCount: p.every_day_source_count ?? 8,
    preferences,
    registrySourceIds,
    cap: (p.source_cap_override ?? p.source_cap),
  });
  const prioritySources = rotation.sourceIds.map((id: number) => pool.find((source: any) => source.id === id)).filter(Boolean);
  const sources = allAccepted ? orderAcceptedSources(pool, (p.selected_source_ids ?? []).slice(0, p.every_day_source_count ?? 8)) :
    rotation.sourceIds.length === pool.length
      ? pool
      : rotation.sourceIds
    .map((id: number) => pool.find((row: { id: number }) => row.id === id))
    .filter(Boolean);
  return {
    sources,
    prioritySources,
    coverage: scheduledScanCoverage(pool, allAccepted ? sources.map((source: any) => source.id) : rotation.sourceIds, allAccepted ? [] : rotation.deferrals),
    policy: {
      daily: true,
      // The priority snapshot stays compatible; execution carries the complete pinned pool.
      ...(allAccepted ? { acceptedSources: sources } : {}),
      revision: p.revision,
      sourceCap: (p.source_cap_override ?? p.source_cap),
      everyDaySourceCount: p.every_day_source_count ?? 8,
      rotatingSourceCount: Math.max(0, (p.source_cap_override ?? p.source_cap) - (p.every_day_source_count ?? 8)),
    },
  };
}

/**
 * Optional midday pass: a lighter version of the same daily rotation, aimed at
 * accepted sources most likely to change again today. The main pass keeps its
 * existing plan and cap; this one is used only by the separate midday
 * reservation table.
 */
export async function dailyMiddayScanPlan(
  sql: Sql,
  newsroomId: number,
  policy?: any,
  nowMs = Date.now(),
) {
  await ensureDailyScanPolicySchema(sql);
  const p =
    policy ??
    (
      await sql.query<any>("select * from daily_scan_policies where newsroom_id=$1", [
        newsroomId,
      ])
    )[0];
  if (!p) throw new Error("Save the daily scan settings before running a daily scan.");
  const pool = await sql.query<any>(
    "select id,url,title,kind,tier,status,last_hash,last_fetched_at,last_error,last_ok_at,retry_after,retry_after_note,blocked_at,blocked_attempts,consecutive_failures,next_due_at,newsletter_url,newsletter_sender,newsletter_signup_url from sources where newsroom_id=$1 and status='accepted' order by id",
    [newsroomId],
  );
  const yields = await sql.query<YieldRow>(
    "select source_id,reads_90,leads_per_read,published_per_read,bad_source_kills_90 from source_yield where newsroom_id=$1",
    [newsroomId],
  );
  const scoreById = yieldScoresByWebsite(pool, yields);
  const preferences = await loadSourceScanPreferences(sql, newsroomId);
  const preferenceById = new Map(preferences.map((preference) => [preference.sourceId, preference]));

  // Source observations in the last 24 hours are the same-day signal. Keep the
  // most recent observation per source and let URL shape/newsletter fields
  // narrow it to pages that can carry a new item rather than a static notice.
  const recentChanges = await sql.query<{ source_id: number; changed_at: string | Date }>(
    `select source_id, max(created_at) as changed_at
       from source_observations
      where newsroom_id=$1
        and kind in ('changed','changed-content')
        and created_at >= $2::timestamptz
        and created_at <= $3::timestamptz
      group by source_id
      order by max(created_at) desc, source_id asc`,
    [
      newsroomId,
      new Date(nowMs - 24 * 60 * 60 * 1000).toISOString(),
      new Date(nowMs).toISOString(),
    ],
  );
  const changedAt = new Map<number, number>();
  for (const row of recentChanges) {
    const id = Number(row.source_id);
    const at = Date.parse(String(row.changed_at));
    if (Number.isFinite(id) && Number.isFinite(at) && !changedAt.has(id)) changedAt.set(id, at);
  }
  const priorityIds = pool
    .filter((source: any) => {
      if (!changedAt.has(source.id)) return false;
      const newsletter = Boolean(
        String(source.newsletter_url ?? "").trim() ||
          String(source.newsletter_sender ?? "").trim() ||
          String(source.newsletter_signup_url ?? "").trim(),
      );
      return newsletter || looksLikeHomeOrListPage(source.url);
    })
    .map((source: any) => Number(source.id))
    .sort((a: number, b: number) => (changedAt.get(b)! - changedAt.get(a)!) || a - b);

  const rawCap = p.second_source_cap ?? 40;
  const cap =
    Number.isInteger(rawCap) && rawCap >= 1 && rawCap <= 200 ? rawCap : 40;
  const rotation = planDailySourceRotation({
    facts: pool.map((source: any) => ({
      ...source,
      next_due_at: source.next_due_at ? new Date(source.next_due_at).toISOString() : null,
      yield_score: scoreById.get(source.id) ?? null,
      purpose_preference: preferenceById.get(source.id)?.purpose ?? null,
    })),
    selectedSourceIds: priorityIds,
    everyDayCount: priorityIds.length,
    preferences,
    cap,
    nowMs,
  });
  const sourceById = new Map(pool.map((source: any) => [Number(source.id), source]));
  const prioritySet = new Set(priorityIds);
  const sources = rotation.sourceIds
    .map((id: number) => sourceById.get(id))
    .filter(Boolean);
  const prioritySources = rotation.sourceIds
    .filter((id: number) => prioritySet.has(id))
    .map((id: number) => sourceById.get(id))
    .filter(Boolean);
  return {
    sources,
    prioritySources,
    coverage: scheduledScanCoverage(pool, rotation.sourceIds, rotation.deferrals),
    policy: {
      daily: true,
      slot: "midday",
      revision: p.revision,
      sourceCap: cap,
    },
  };
}
