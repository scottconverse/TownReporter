#!/usr/bin/env node
/**
 * Backfill the state ground for stories already on the paper.
 *
 * Tags published rows whose `area` is still null and whose headline/body now
 * classify as `colorado`. Only `colorado` rows move; everything else (including
 * rows already filed) is left alone. Skips routine roundup publications.
 * Idempotent: a second run finds no null-area Colorado story left to tag.
 *
 * Usage (loads DATABASE_URL from .env through with-app-env):
 *   npm run db:backfill-colorado-area -- --dry-run
 *   npm run db:backfill-colorado-area
 */
import { closePoolForTests } from "../src/lib/db.ts";
import { backfillColoradoArea } from "../src/lib/news/story-area-backfill.server.ts";

const prefix = "[backfill-colorado-area]";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const result = await backfillColoradoArea({ dryRun });
  console.log(
    `${prefix} scanned ${result.scanned} published row(s) with no area; ` +
      `matched ${result.matched.length}; skipped ${result.skippedRoutine} routine roundup(s).`,
  );
  for (const match of result.matched) {
    console.log(
      `${prefix} ${dryRun ? "would update" : "updated"} article ${match.id} (newsroom ${match.newsroomId}): ${match.headline}`,
    );
  }
  if (dryRun) {
    console.log(`${prefix} dry run — no rows changed.`);
  } else {
    console.log(`${prefix} updated ${result.updated} row(s) to colorado.`);
  }
}

main()
  .catch((err) => {
    console.error(`${prefix} failed:`, err?.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePoolForTests();
  });
