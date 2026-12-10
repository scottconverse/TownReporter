import { startUnattendedScheduler } from "../../src/lib/news/unattended-scheduler.ts";
import { getSql } from "../../src/lib/db.ts";
import { getSchemaWarmupPromise } from "../../src/lib/schema-warmup.ts";
import { reconcileConfiguredMeetingArtifactStorage } from "../../src/lib/news/meeting-artifact-reconciliation.ts";

/**
 * Start the built server's unattended clock at boot (ENG-202).
 *
 * The import above is STATIC and RELATIVE on purpose -- the same shape as
 * server/plugins/schema-warmup.ts beside it, the pattern this repo has proven
 * for server files reaching app code in the built output. A previous version
 * of this plugin used a dynamic "@/" alias import, which Linux builds emitted
 * as a chunk that was never written; see unattended-scheduler.ts for the
 * full account. (The file this comment used to name, the Grok app builder's
 * server/middleware/grok-pwa.ts, is long gone.)
 *
 * No dev/prod gate: server/plugins/* only load in the built server at all
 * (vite.config.ts registers nitro() on build/preview only), and the dev
 * cadence is owned by the Vite plugin there. NODE_ENV is not consulted --
 * this deployment never sets it.
 */
export default async function unattendedClock() {
  const reconciliation = await reconcileConfiguredMeetingArtifactStorage(await getSql());
  if (reconciliation.failed.length) {
    console.error("[meeting-artifacts] startup reconciliation could not check every configured newsroom", reconciliation.failed);
  }
  // Resumed jobs wait for the schema warm-up plus a 20 s grace period
  // (Dec 10 2026) so the first page requests are served first. The warm-up is
  // already started by `server/plugins/schema-warmup.ts`; this shares it.
  startUnattendedScheduler({ waitForWarmup: getSchemaWarmupPromise });
}
