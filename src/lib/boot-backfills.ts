import { getSql } from "./db.ts";
import { backfillMeetingLeadScores } from "./news/meeting-lead-backfill.server.ts";

/**
 * One-time data repairs that must happen when the server starts, not on a
 * hand-run SQL step.
 *
 * Each task guards itself with `runOncePerDatabase` (db.ts), so every boot is
 * cheap after the first: one marker lookup per task and nothing else. A task
 * either finishes and marks itself done, or throws and is retried next boot.
 *
 * Callers: `server/plugins/schema-warmup.ts` (built server) and the Vite
 * `configureServer` bootstrap in `vite.config.ts` (dev) -- the same two
 * places the schema warm-up runs, and for the same reason.
 */
export async function runBootBackfills(log: (line: string) => void = (line) => console.log(line)): Promise<void> {
  const sql = await getSql();
  try {
    const report = await backfillMeetingLeadScores(sql);
    if (report.ran) {
      log(
        `[boot-backfill] meeting lead scores: ${report.scored} scored, ` +
          `${report.headlined} re-headlined, ${report.noCaptureData} re-scored only (no stored capture)`,
      );
    }
  } catch (error) {
    // A backfill is a repair, never a boot gate: log it and let the server
    // serve. The marker was not written, so the next boot tries again.
    log(`[boot-backfill] meeting lead scores failed; will retry on next boot: ${String(error)}`);
  }
}
