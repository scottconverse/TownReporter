/**
 * Shared off-thread PDF text extraction.
 *
 * Text callers (`ingest.ts`, `meeting-agenda-items.ts`, `libreoffice.server.ts`,
 * `primegov-vote-documents.ts`) and the page-by-page minutes reader
 * (`meeting-minutes.server.ts`) go through here. Parsing big PDFs on the main
 * thread blocked the Node event loop, and at the Dec 10 2026 restart a
 * reattached scan's burst of PDF parses left pages unanswered for ~80 s. The
 * parse now runs in `pdf-text-worker.mjs`; the main thread only waits on a
 * message.
 *
 * Contract kept from the in-thread days: same `extractText` call and options,
 * the same `text` value (string or string[] per `mergePages`) is returned, and
 * errors still throw so each caller's own fallback is unchanged. The page mode
 * keeps the minutes reader's per-page text, cap, line endings and form-feed
 * joins byte-for-byte. A worker that cannot start at all falls back to the old
 * in-thread path and logs once.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

/** Cap on a single extraction. A hung worker is terminated and the caller's
 * existing failure path runs; it never holds a request open forever. */
export const PDF_WORKER_TIMEOUT_MS = 60_000;

/** A restart can resume a scan with many sources due at once. Four threads is
 * enough to stop PDF parsing touching the event loop, without spawning one
 * thread per document (356 sources would otherwise mean 356 threads). */
export const PDF_WORKER_MAX_CONCURRENCY = 4;

export interface PdfTextOptions {
  mergePages?: boolean;
  timeoutMs?: number;
}

export interface PdfPagesOptions {
  /** Read at most this many pages, starting at page 1. */
  maxPages: number;
  timeoutMs?: number;
}

type PdfWorkerRequest =
  | { mode: "text"; mergePages: boolean }
  | { mode: "pages"; maxPages: number };

let cachedWorkerPath: URL | null | undefined;

/**
 * Find the worker file in the source tree (dev, tests) or in the built server
 * (self-hosted `.output/server`, copied there by `scripts/copy-runtime-assets.mjs`).
 * The bundle may split this module into a chunk, so a cwd-relative candidate is
 * checked too rather than trusting `import.meta.url`'s directory.
 */
function resolveWorkerPath(): URL | null {
  if (cachedWorkerPath !== undefined) return cachedWorkerPath;
  const candidates = [
    // Source tree and dev/test runs.
    new URL("./pdf-text-worker.mjs", import.meta.url),
    // Built server: Nitro puts this module in `.output/server/_chunks/`, so the
    // copied worker at `.output/server/` is one directory up. `import.meta.url`
    // beats cwd, which a service manager may not set to the repo root.
    new URL("../pdf-text-worker.mjs", import.meta.url),
    pathToFileURL(join(process.cwd(), ".output/server/pdf-text-worker.mjs")),
    pathToFileURL(join(process.cwd(), "src/lib/news/pdf-text-worker.mjs")),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      cachedWorkerPath = candidate;
      return cachedWorkerPath;
    }
  }
  cachedWorkerPath = null;
  return null;
}

let loggedFallback = false;
function logFallbackOnce(error: unknown) {
  if (loggedFallback) return;
  loggedFallback = true;
  console.error(
    "[pdf-text] PDF worker could not start; extracting on the main thread:",
    error instanceof Error ? error.message : error,
  );
}

let active = 0;
const waiting: Array<() => void> = [];

async function acquire() {
  if (active < PDF_WORKER_MAX_CONCURRENCY) {
    active += 1;
    return;
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
  active += 1;
}

function release() {
  active -= 1;
  const next = waiting.shift();
  if (next) next();
}

type WorkerFailure = Error & { workerStartFailure?: boolean };

function runInWorker(
  workerPath: URL,
  buf: Uint8Array,
  request: PdfWorkerRequest,
  timeoutMs: number,
): Promise<string | string[]> {
  return new Promise((resolve, reject) => {
    // Copy: pdf.js detaches (transfers) the buffer, and callers still need
    // their original for the regex/OCR fallback and the raw-byte receipt.
    const copy = Uint8Array.from(buf);
    const worker = new Worker(workerPath, {
      workerData: { bytes: copy.buffer, ...request },
      transferList: [copy.buffer],
    });
    let settled = false;
    let online = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const fail = (error: unknown, startFailure: boolean) => {
      finish(() => {
        const err = (error instanceof Error ? error : new Error(String(error))) as WorkerFailure;
        if (startFailure) err.workerStartFailure = true;
        reject(err);
      });
    };

    const timer = setTimeout(() => {
      finish(() => {
        void worker.terminate();
        reject(new Error(`PDF text extraction timed out after ${timeoutMs} ms`));
      });
    }, timeoutMs);
    timer.unref?.();

    worker.once("online", () => {
      online = true;
    });
    worker.once("message", (message: { ok?: boolean; text?: unknown; error?: string }) => {
      if (message?.ok) {
        finish(() => resolve(message.text as string | string[]));
      } else {
        fail(new Error(message?.error || "PDF text extraction failed"), false);
      }
    });
    worker.once("error", (error) => fail(error, !online));
    worker.once("exit", (code) => {
      if (!settled) fail(new Error(`PDF worker exited with code ${code}`), !online);
    });
  });
}

async function extractInThread(buf: Uint8Array, mergePages: boolean): Promise<string | string[]> {
  const { extractText } = await import("unpdf");
  const result = await extractText(Uint8Array.from(buf), { mergePages });
  return result.text as string | string[];
}

async function extractPagesInThread(buf: Uint8Array, maxPages: number): Promise<string> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(Uint8Array.from(buf));
  try {
    const pages: string[] = [];
    const last = Math.min(pdf.numPages, maxPages);
    for (let pageNumber = 1; pageNumber <= last; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = (content.items as { str?: string; hasEOL?: boolean }[])
        .filter((item) => item.str != null)
        .map((item) => item.str! + (item.hasEOL ? "\n" : ""))
        .join("");
      pages.push(text);
    }
    // The form feed is what `minutesSectionFor` counts to report a page number.
    return pages.join("\n\f\n");
  } finally {
    try {
      await (pdf as unknown as { loadingTask?: { destroy?: () => Promise<void> } }).loadingTask?.destroy?.();
    } catch {
      // The text is already in hand; a document that will not close is not fatal.
    }
  }
}

async function extractOffThread<T extends string | string[]>(
  buf: Uint8Array,
  request: PdfWorkerRequest,
  timeoutMs: number,
  fallback: () => Promise<T>,
): Promise<T> {
  const workerPath = resolveWorkerPath();
  if (!workerPath) {
    logFallbackOnce(new Error("worker file not found"));
    return fallback();
  }
  await acquire();
  try {
    return (await runInWorker(workerPath, buf, request, timeoutMs)) as T;
  } catch (error) {
    if ((error as WorkerFailure)?.workerStartFailure) {
      logFallbackOnce(error);
      return fallback();
    }
    throw error;
  } finally {
    release();
  }
}

export async function extractPdfTextOffThread(
  buf: Uint8Array,
  opts: PdfTextOptions = {},
): Promise<string | string[]> {
  const mergePages = opts.mergePages === true;
  const timeoutMs = opts.timeoutMs ?? PDF_WORKER_TIMEOUT_MS;
  return extractOffThread(
    buf,
    { mode: "text", mergePages },
    timeoutMs,
    () => extractInThread(buf, mergePages),
  );
}

export async function extractPdfPagesOffThread(
  buf: Uint8Array,
  opts: PdfPagesOptions,
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? PDF_WORKER_TIMEOUT_MS;
  return extractOffThread(
    buf,
    { mode: "pages", maxPages: opts.maxPages },
    timeoutMs,
    () => extractPagesInThread(buf, opts.maxPages),
  );
}
