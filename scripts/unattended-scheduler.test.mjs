import assert from "node:assert/strict";
import { test } from "node:test";
import { moduleUrl, stubUrl } from "./dom-harness.mjs";

const noopUrl = stubUrl(`
export const tickNewsletterMailboxes = async () => {};
export const tickYoutubeCaptureRetries = async () => {};
export const tickAllDueMonitors = async () => {};
export const tickDailyScans = async () => {};
export const tickRoutineNoticeEditions = async () => {};
export const tickStatsReports = async () => {};
export const foldSmallPlaces = async () => {};
export const pruneLocationDaily = async () => {};
export const tickFollowUps = async () => {};
export const tickMinutesVotes = async () => {};
export const tickMeetingAutoDrafts = async () => {};
export const tickSourceYield = async () => {};
export const tickSourceTrials = async () => {};
export const restoreYoutubeCaptureRetries = async () => {};
`);

const jobsUrl = stubUrl(`
export async function reattachDurableJobsOnStartup() {
  globalThis.__dk2SchedulerEvents.push("reattach");
  if (globalThis.__dk2ReattachHangs) return new Promise(() => {});
  if (globalThis.__dk2ReattachFails) throw new Error("reattach failed");
}
export async function drainQueuedJobs() {
  globalThis.__dk2SchedulerEvents.push("drain");
}
`);

const schedulerUrl = await moduleUrl("src/lib/news/unattended-scheduler.ts", {
  "./monitors-cron.ts": noopUrl,
  "./jobs.ts": jobsUrl,
  "./daily-scan.server.ts": noopUrl,
  "./routine-notice-worker.server.ts": noopUrl,
  "./stats-reports.server.ts": noopUrl,
  "./source-yield.ts": noopUrl,
  "./source-trials.server.ts": noopUrl,
  "./reading.server.ts": noopUrl,
  "./follow-up-scheduler.ts": noopUrl,
  "./meeting-capture.ts": noopUrl,
  "../db.ts": stubUrl("export const getSql = async () => ({});"),
  "./meeting-minutes.server.ts": noopUrl,
  "./meeting-auto-draft-retry.server.ts": noopUrl,
  "./newsletter-poll.server.ts": noopUrl,
});

const flush = async () => {
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

function prepareEnvironment(t, reattachFails) {
  const events = [];
  const previousMeaningSearch = process.env.TOWNREPORTER_MEANING_SEARCH;
  globalThis.__dk2SchedulerEvents = events;
  globalThis.__dk2ReattachFails = reattachFails;
  delete globalThis.__unattendedSchedulerStarted__;
  process.env.TOWNREPORTER_MEANING_SEARCH = "off";
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  return {
    events,
    cleanup: () => {
      t.mock.timers.reset();
      delete globalThis.__unattendedSchedulerStarted__;
      delete globalThis.__dk2SchedulerEvents;
      delete globalThis.__dk2ReattachFails;
      delete globalThis.__dk2ReattachHangs;
      if (previousMeaningSearch === undefined) delete process.env.TOWNREPORTER_MEANING_SEARCH;
      else process.env.TOWNREPORTER_MEANING_SEARCH = previousMeaningSearch;
    },
  };
}

test("the job clock waits for the boot grace, then starts and keeps its 20-second cadence", async (t) => {
  const { events, cleanup } = prepareEnvironment(t, false);
  try {
    const { startUnattendedScheduler } = await import(schedulerUrl);
    startUnattendedScheduler({ waitForWarmup: async () => {} });
    await flush();

    t.mock.timers.tick(8_000);
    await flush();
    assert.deepEqual(events, [], "the old fixed 8-second tick must not drain durable jobs");

    t.mock.timers.tick(11_999);
    await flush();
    assert.deepEqual(events, [], "still inside the 20-second boot grace");

    t.mock.timers.tick(1);
    await flush();
    assert.deepEqual(
      events,
      ["reattach", "drain"],
      "reattach settles first, then the first job tick",
    );

    t.mock.timers.tick(20_000);
    await flush();
    assert.deepEqual(
      events,
      ["reattach", "drain", "drain"],
      "the 20-second interval still ticks after grace",
    );
  } finally {
    cleanup();
  }
});

test("a failed boot reattach still releases the first job tick after the grace", async (t) => {
  const { events, cleanup } = prepareEnvironment(t, true);
  const errorLog = t.mock.method(console, "error", () => {});
  try {
    const { startUnattendedScheduler } = await import(schedulerUrl);
    startUnattendedScheduler({ waitForWarmup: async () => {} });
    await flush();

    t.mock.timers.tick(19_999);
    await flush();
    assert.deepEqual(events, [], "a failed reattach must not release job work during the grace");

    t.mock.timers.tick(1);
    await flush();
    assert.deepEqual(
      events,
      ["reattach", "drain"],
      "the failure settles the gate and the first tick runs",
    );
    assert.equal(errorLog.mock.callCount(), 1);
  } finally {
    cleanup();
  }
});

test("a long boot reattach drain does not hold the 20-second job clock shut", async (t) => {
  const { events, cleanup } = prepareEnvironment(t, false);
  globalThis.__dk2ReattachHangs = true;
  try {
    const { startUnattendedScheduler } = await import(schedulerUrl);
    startUnattendedScheduler({ waitForWarmup: async () => {} });
    await flush();

    t.mock.timers.tick(20_000);
    await flush();
    assert.deepEqual(events, ["reattach"], "the resumed work is still running");

    t.mock.timers.tick(20_000);
    await flush();
    assert.deepEqual(events, ["reattach", "drain"], "the clock ticks while the reattach drain runs");
  } finally {
    cleanup();
  }
});