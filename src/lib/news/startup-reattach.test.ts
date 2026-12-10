import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { STARTUP_REATTACH_GRACE_MS, reattachAfterBootGrace } from "./startup-reattach.ts";

describe("startup job reattachment waits for boot (Dec 10 2026)", () => {
  it("waits for the warm-up, then the grace period, then reattaches", async () => {
    const events: string[] = [];
    let releaseWarmup: (() => void) | undefined;
    const sleeps: number[] = [];

    const running = reattachAfterBootGrace({
      warmup: () =>
        new Promise<void>((resolve) => {
          events.push("warmup");
          releaseWarmup = resolve;
        }),
      reattach: async () => {
        events.push("reattach");
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        events.push("sleep");
      },
    });

    // Nothing may run while the warm-up is still pending.
    await Promise.resolve();
    assert.deepEqual(events, ["warmup"]);

    releaseWarmup?.();
    await running;

    assert.deepEqual(events, ["warmup", "sleep", "reattach"]);
    assert.deepEqual(sleeps, [STARTUP_REATTACH_GRACE_MS]);
    assert.equal(STARTUP_REATTACH_GRACE_MS, 20_000);
  });

  it("still reattaches when the warm-up fails", async () => {
    const events: string[] = [];
    await reattachAfterBootGrace({
      warmup: async () => {
        events.push("warmup");
        throw new Error("warm-up failed");
      },
      reattach: async () => {
        events.push("reattach");
      },
      sleep: async () => {
        events.push("sleep");
      },
      graceMs: 1,
    });
    assert.deepEqual(events, ["warmup", "sleep", "reattach"]);
  });
});
