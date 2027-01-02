/**
 * One AbortSignal per running job, carried down to every model call the job
 * makes, so a Cancel (or the job ending any other way) really ends the call.
 *
 * `executeJob` opens the scope; each transport asks for `jobSignal()`. Outside a
 * job there is no signal and nothing changes. `node:async_hooks` is read through
 * `process.getBuiltinModule`, not imported: jobs.ts reaches the client bundle.
 */
type Scope = import("node:async_hooks").AsyncLocalStorage<AbortSignal | undefined>;

const hooks = globalThis.process?.getBuiltinModule?.("node:async_hooks");
const scope: Scope | null = hooks ? new hooks.AsyncLocalStorage<AbortSignal | undefined>() : null;

export function runInJobScope<T>(signal: AbortSignal, work: () => T): T {
  return scope ? scope.run(signal, work) : work();
}

/** For work a job starts but does not own (the next drain, a background check). */
export function outsideJobScope<T>(work: () => T): T {
  return scope ? scope.run(undefined, work) : work();
}

export function jobSignal(): AbortSignal | undefined {
  return scope?.getStore();
}

/** A call's own time limit, plus this job's end. */
export function withJobSignal(own: AbortSignal): AbortSignal {
  const job = jobSignal();
  return job ? AbortSignal.any([own, job]) : own;
}

/** Throws the job's reason (a `JobCancelledError`) once the job is over. */
export function throwIfJobAborted(): void {
  jobSignal()?.throwIfAborted();
}

/**
 * Run one model call for the current job. A call that ends because the job did
 * is thrown as the job's own reason, never handed back as a model failure that
 * could be retried, failed over or noted against the provider.
 */
export async function asJobCall<T>(call: () => Promise<T>): Promise<T> {
  throwIfJobAborted();
  try {
    return await call();
  } finally {
    throwIfJobAborted();
  }
}

/** Run `end` if the job ends while a call is open. Returns the unsubscribe. */
export function onJobAbort(end: () => void): () => void {
  const job = jobSignal();
  if (!job) return () => {};
  if (job.aborted) {
    // After the caller has its unsubscribe and timer in place: `end` uses both.
    let off = false;
    queueMicrotask(() => { if (!off) end(); });
    return () => { off = true; };
  }
  job.addEventListener("abort", end, { once: true });
  return () => job.removeEventListener("abort", end);
}
