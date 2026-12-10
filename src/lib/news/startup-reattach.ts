/**
 * Boot grace before durable jobs are reattached (Dec 10 2026 incident).
 *
 * At the 07:38:12 restart the server opened port 3000 at 07:38:21, but every
 * page timed out until ~07:39:40. Seven desk jobs were open (the daily scan
 * plus six story drafts): `reattachDurableJobsOnStartup()` ran immediately,
 * the resumed scan restarted from source 1 of 356 with a burst of concurrent
 * reads and PDF parses, and that burst shared the main thread with the schema
 * warm-up. The warm-up gate (`server/middleware/00-schema-warmup.ts`) holds
 * every request until the warm-up finishes, so readers waited behind it all.
 *
 * The fix is ordering only: wait for the schema warm-up promise, then a short
 * grace period, before reattaching. The first page requests are served while
 * the box is quiet, and the resumed jobs start 20 s later. What is reattached
 * and the stale-reclaim rules are unchanged.
 */

/**
 * How long to stay quiet after the schema warm-up resolves. 20 s covers the
 * first page requests and the boot backfills that follow the warm-up in
 * `server/plugins/schema-warmup.ts`; the scan's own restart is durable, so a
 * 20 s pause loses nothing. Named so the incident and the test agree.
 */
export const STARTUP_REATTACH_GRACE_MS = 20_000;

export interface StartupReattachOptions {
  /** Resolves when the boot-time schema warm-up has finished attempting. */
  warmup: () => Promise<unknown>;
  /** The existing reattachment; unchanged. */
  reattach: () => Promise<unknown>;
  graceMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    // unref: a background pause must never hold the process open on its own
    // (a test that imports the server would otherwise hang at exit).
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Await the warm-up, pause for the grace period, then reattach.
 *
 * A warm-up rejection is swallowed here: `runSchemaWarmup` already logs each
 * module's failure and the gate lets requests through, so resumed work must
 * still start. The reattachment's own rejection reaches the caller.
 */
export async function reattachAfterBootGrace(opts: StartupReattachOptions): Promise<void> {
  await opts.warmup().catch(() => undefined);
  const sleep = opts.sleep ?? defaultSleep;
  await sleep(opts.graceMs ?? STARTUP_REATTACH_GRACE_MS);
  await opts.reattach();
}
