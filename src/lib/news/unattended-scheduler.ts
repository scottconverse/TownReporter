import { tickAllDueMonitors } from "./monitors-cron.ts";
import { drainQueuedJobs, reattachDurableJobsOnStartup } from "./jobs.ts";
import { reattachAfterBootGrace } from "./startup-reattach.ts";
import { tickDailyScans } from "./daily-scan.server.ts";
import { tickRoutineNoticeEditions } from "./routine-notice-worker.server.ts";
import { tickStatsReports } from "./stats-reports.server.ts";
import { tickSourceYield } from "./source-yield.ts";
import { tickSourceTrials } from "./source-trials.server.ts";
import { foldSmallPlaces, pruneLocationDaily } from "./reading.server.ts";
import { tickFollowUps } from "./follow-up-scheduler.ts";
import { restoreYoutubeCaptureRetries, tickYoutubeCaptureRetries } from "./meeting-capture.ts";
import { getSql } from "../db.ts";
import { tickMinutesVotes } from "./meeting-minutes.server.ts";
import { tickMeetingAutoDrafts } from "./meeting-auto-draft-retry.server.ts";
import { tickNewsletterMailboxes } from "./newsletter-poll.server.ts";

/**
 * The built server's unattended clock: monitors recapture, job reclaim, and
 * (via the monitors tick) trash purge, with no CRON_SECRET and no operator
 * setup (ENG-202).
 *
 * Where this lives, and why, is the whole story:
 *
 *  - A Nitro plugin that dynamically imported "@/lib/news/jobs" built fine on
 *    Windows; on CI's Linux runner the build emitted the import as a chunk it
 *    never wrote. Every tick logged ERR_MODULE_NOT_FOUND and the damaged
 *    chunk graph silently emptied the archive search's server function too.
 *  - Starting it from src/lib/db.ts instead pulled this module toward the
 *    CLIENT build (db.ts is client-reachable) and tripped TanStack's
 *    import-protection three hops later.
 *
 *  So: every import in this file is STATIC and RELATIVE, and the ONLY thing
 *  that imports this file is server/plugins/unattended-clock.ts -- the same
 *  shape as server/plugins/schema-warmup.ts, the server-plugin pattern this
 *  repo has proven in the built output. Nothing client-reachable imports it.
 *  (The file this comment used to name, the Grok app builder's
 *  server/middleware/grok-pwa.ts, is long gone.)
 *
 * Cadence mirrors the dev Vite plugin exactly (which owns dev --
 * `apply: "serve"` -- so the two can never double-drain): monitors first tick
 * 45s then every 5 minutes; the job drain first runs when the boot reattach
 * settles, then every 20 seconds.
 * One clock per process, guarded on globalThis.
 */

const globalClock = globalThis as typeof globalThis & {
  __unattendedSchedulerStarted__?: boolean;
};

export interface UnattendedSchedulerOptions {
  /**
   * Resolves when the boot-time schema warm-up has finished attempting.
   * Injected by `server/plugins/unattended-clock.ts` so this module does not
   * import `schema-warmup.ts` (whose registry graph would drag every
   * `ensure*Schema` module into every consumer, including DOM fixtures).
   * Defaults to already-resolved for callers with no warm-up to wait for.
   */
  waitForWarmup?: () => Promise<unknown>;
}

export function startUnattendedScheduler(options: UnattendedSchedulerOptions = {}): void {
  if (typeof window !== "undefined") return;
  if (globalClock.__unattendedSchedulerStarted__) return;
  globalClock.__unattendedSchedulerStarted__ = true;

  let ticking = false;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      try { await tickNewsletterMailboxes(); }
      catch { console.error("[townreporter] newsletter mailbox check could not run."); }
      await tickYoutubeCaptureRetries();
      await tickAllDueMonitors();
      await tickDailyScans();
      await tickRoutineNoticeEditions();
      /*
        Follow-ups last, and on this same five-minute clock rather than the
        twenty-second job drain: one is started per newsroom per tick, and the
        job it enqueues is picked up by `tickJobs` below within twenty seconds.
        Putting the tick on the fast clock would re-run the two fences every
        twenty seconds to learn the same answer.
      */
      await tickFollowUps();
    } catch (err) {
      console.error("[townreporter] monitor tick failed:", err);
    } finally {
      ticking = false;
    }
  };

  let jobsTicking = false;
  let bootGraceDone = false;
  const tickJobs = async () => {
    if (!bootGraceDone || jobsTicking) return;
    jobsTicking = true;
    try {
      await drainQueuedJobs();
    } catch (err) {
      console.error("[townreporter] job drain failed:", err);
    } finally {
      jobsTicking = false;
    }
  };

  let statsTicking = false;
  const tickStats = async () => {
    if (statsTicking) return;
    statsTicking = true;
    try {
      /*
        THREE INDEPENDENT JOBS ON ONE HOURLY CLOCK, and each gets its own
        try/catch (unit U17d). They used to share one: `tickStatsReports()` sat
        in the same `try` as the fold and the prune, so a report tick that threw
        -- its own `getSql()` or its per-newsroom query is enough -- skipped the
        other two entirely, which is the opposite of what the comment beside
        them promised. A failed report must not cost the day's retention work,
        and a failed fold must not cost the prune.
      */
      try {
        await tickStatsReports();
      } catch (err) {
        console.error("[townreporter] stats report tick failed:", err);
      }

      /*
        Retention (unit U17b/U17c). `location_daily` is the one Stats table with
        a finite life -- twelve months, the longest range the Stats screen
        offers -- and the one that describes a place a reader was in rather than
        a page, so it is also the one that folds its small places away.

        The fold runs BEFORE the prune, and both are idempotent, so the order is
        only about not doing wasted work: a place old enough to be pruned is
        never also folded. Fold first and the prune sees fewer rows; prune first
        and the fold would fold rows the prune was about to delete. Neither
        order is wrong, and neither loses a visit -- a folded row is carried by
        a row that lives as long as the rows it came from.

        Both are cheap and quiet: a query each on an hour when there is nothing
        to do, and a row count to log when there is.
      */
      try {
        await foldSmallPlaces();
      } catch (err) {
        console.error("[townreporter] stats location fold failed:", err);
      }
      try {
        await pruneLocationDaily();
      } catch (err) {
        console.error("[townreporter] stats location prune failed:", err);
      }
      /*
        Dynamic sources unit 2 (D169): the per-source news score in
        source_yield, recomputed about once a day (each newsroom whose rows
        are older than 20 hours). Its own try/catch, like the jobs above.
      */
      try {
        await tickSourceYield(await getSql());
      } catch (err) {
        console.error("[townreporter] source yield tick failed:", err);
      }
      // Unit 6 (D169): the light pass reads trial and dormant sources, no model.
      try {
        await tickSourceTrials();
      } catch (err) {
        console.error("[townreporter] source trial tick failed:", err);
      }
      /*
        Goal C unit C2 (D214 amendment): meetings captured before the minutes
        reader existed learn the votes their official minutes recorded. Its own
        try/catch, like the jobs above: a portal that is slow or down must not
        cost the day's retention work. Each newsroom is held to one run per six
        hours inside the tick, so the hourly clock cannot re-read a packet it
        has just read.
      */
      try {
        await tickMinutesVotes(await getSql());
      } catch (err) {
        console.error("[townreporter] minutes vote catch-up failed:", err);
      }
      /*
        A council meeting's automatic draft, retried (Dec 4 2026). The capture
        path starts it once; if that one attempt was refused because the model
        was not ready yet, this hourly tick gives it up to three more tries and
        records each attempt as a `meeting-auto-draft` audit. Its own try/catch:
        a missing model must never cost the day's other hourly work.
      */
      try {
        await tickMeetingAutoDrafts(await getSql());
      } catch (err) {
        console.error("[townreporter] meeting auto-draft retry failed:", err);
      }
    } finally {
      statsTicking = false;
    }
  };

  /*
    Reattach durable work at process start — but only after the schema warm-up
    and a short grace period (Dec 10 2026: an immediate reattach let a resumed
    356-source scan burst share the main thread with the warm-up, and pages
    timed out for ~80 s after the port opened). The ordinary job clock below
    still handles later kicks and stale reclaim; this first sweep is what
    prevents a restarted server from leaving already-durable queued/running
    work stranded until a human click or the first post-grace job tick.

    It is idempotent and safe under concurrent starts: reattachment goes
    through the existing claim-token conditional update, so only one process
    can claim any row. It never signals a persisted PID (ENG-06).
  */
  void reattachAfterBootGrace({
    warmup: options.waitForWarmup ?? (() => Promise.resolve()),
    // Open the job clock when the grace ends, not when the reattach drain
    // finishes: that drain runs resumed jobs to the end (a whole scan), and
    // the 20 s tick must keep serving other lanes and stale rows meanwhile.
    reattach: () => {
      bootGraceDone = true;
      return reattachDurableJobsOnStartup();
    },
  })
    .catch((err) => {
      console.error("[townreporter] startup job reattachment failed:", err);
    })
    .finally(() => {
      bootGraceDone = true;
      void tickJobs();
    });
  void getSql().then((sql) => restoreYoutubeCaptureRetries(sql)).catch((err) => {
    console.error("[townreporter] startup meeting retries failed:", err);
  });

  const intervalMs = 5 * 60 * 1000;
  // unref: a background clock must never hold the process open on its own
  // (a test that imports the server would otherwise hang at exit).
  setTimeout(() => {
    void tick();
  }, 45_000).unref?.();
  setInterval(() => {
    void tick();
  }, intervalMs).unref?.();
  setInterval(() => {
    void tickJobs();
  }, 20_000).unref?.();
  setTimeout(() => {
    void tickStats();
  }, 60_000).unref?.();
  setInterval(
    () => {
      void tickStats();
    },
    60 * 60 * 1000,
  ).unref?.();

  /*
    Evidence search by meaning (D286): give new evidence excerpts a vector, a
    batch at a time, and once an hour drop vectors whose excerpt no longer
    exists. First pass three minutes after boot so start-up work (monitors,
    job reattachment) has the machine to itself. One fill at a time, and a
    failed load backs off for half an hour instead of retrying every minute.
    Everything is caught: a background clock never throws into the process.
  */
  if (process.env.TOWNREPORTER_MEANING_SEARCH !== "off") {
    let filling = false;
    let backoffUntil = 0;
    let storyBackoffUntil = 0;
    const tickEvidenceVectors = async () => {
      if (filling) return;
      filling = true;
      try {
        if (Date.now() >= backoffUntil) {
          try {
            const { fillEvidenceVectorsOnce } = await import("./evidence-vector-fill.server.ts");
            await fillEvidenceVectorsOnce({ batch: 32 });
          } catch (err) {
            backoffUntil = Date.now() + 30 * 60 * 1000;
            console.error("[townreporter] evidence vector fill failed; waiting 30 minutes:", err);
          }
        }
        /*
          DEF-1: the same clock also gives our published stories and the files
          editors uploaded a vector (a few at a time, newest first). Its own
          back-off, so a missing table or model cannot stall the evidence fill.
        */
        if (Date.now() >= storyBackoffUntil) {
          try {
            const { fillStoryMeaningOnce } = await import("./story-meaning-fill.server.ts");
            await fillStoryMeaningOnce({ articles: 6, documents: 1 });
          } catch (err) {
            storyBackoffUntil = Date.now() + 30 * 60 * 1000;
            console.error("[townreporter] story meaning fill failed; waiting 30 minutes:", err);
          }
        }
      } finally {
        filling = false;
      }
    };
    const pruneEvidenceVectors = async () => {
      try {
        const { pruneEvidenceVectorsOnce } = await import("./evidence-vector-fill.server.ts");
        await pruneEvidenceVectorsOnce();
      } catch (err) {
        console.error("[townreporter] evidence vector prune failed:", err);
      }
      try {
        const { pruneStoryMeaningOnce } = await import("./story-meaning-fill.server.ts");
        await pruneStoryMeaningOnce();
      } catch (err) {
        console.error("[townreporter] story meaning prune failed:", err);
      }
    };
    setTimeout(() => {
      void tickEvidenceVectors();
    }, 3 * 60 * 1000).unref?.();
    setInterval(() => {
      void tickEvidenceVectors();
    }, 60 * 1000).unref?.();
    setInterval(() => {
      void pruneEvidenceVectors();
    }, 60 * 60 * 1000).unref?.();
  }
}
