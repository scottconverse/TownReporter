#!/usr/bin/env node
/**
 * Measure the Node event-loop delay a PDF text parse causes.
 *
 * Dec 10 2026: after a restart, pages did not answer for ~80 s while resumed
 * scan work parsed PDFs on the main thread. Run this before/after the worker
 * change:
 *
 *   node --experimental-strip-types scripts/measure-pdf-event-loop.mjs
 *
 * "in-thread" is the old call (`unpdf` extractText on the main thread);
 * "worker" is `extractPdfTextOffThread`. A generated 600-page PDF is used
 * because the repo fixtures are small and pdf.js caches a parsed document, so
 * one parse would finish in tens of milliseconds and prove nothing.
 */
import { monitorEventLoopDelay } from "node:perf_hooks";
import { readFileSync } from "node:fs";
import { extractText } from "unpdf";
import { extractPdfTextOffThread } from "../src/lib/news/pdf-text.ts";
import { makeManyPagePdf } from "../src/lib/test-support/many-page-pdf.ts";

const fixturePath = new URL(
  "../src/lib/news/fixtures/story-documents/multi-batch-packet.pdf",
  import.meta.url,
);
const fixture = new Uint8Array(readFileSync(fixturePath));
const large = makeManyPagePdf(600);

async function measure(label, fn) {
  const histogram = monitorEventLoopDelay({ resolution: 5 });
  histogram.enable();
  // Let the monitor's own timer arm before the work starts; a synchronous
  // parse in the same tick would otherwise run before the monitor could sample.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const started = Date.now();
  const result = await fn();
  // Let the monitor sample the last (late) timer before disabling; without
  // this yield a synchronous block is never recorded.
  await new Promise((resolve) => setTimeout(resolve, 30));
  histogram.disable();
  const elapsed = Date.now() - started;
  const text = Array.isArray(result?.text) ? result.text.join("\n") : String(result?.text ?? result ?? "");
  console.log(
    `${label}: max=${(histogram.max / 1e6).toFixed(1)}ms ` +
      `mean=${(histogram.mean / 1e6).toFixed(1)}ms ` +
      `elapsed=${elapsed}ms chars=${text.length}`,
  );
  return histogram.max / 1e6;
}

console.log(`large PDF: generated ${large.length} bytes, 600 pages`);
const beforeSingle = await measure("in-thread single", () =>
  extractText(Uint8Array.from(large), { mergePages: false }),
);
const afterSingle = await measure("worker single", () =>
  extractPdfTextOffThread(large, { mergePages: false }),
);
// Distinct copies of a small fixture so the burst is not served from pdf.js's
// document cache.
const afterBurst = await measure("worker burst x4 (repo fixture)", () =>
  Promise.all(Array.from({ length: 4 }, () => extractPdfTextOffThread(fixture, { mergePages: false }))),
);
console.log(
  `max event-loop delay: in-thread ${beforeSingle.toFixed(1)}ms -> ` +
    `worker ${Math.max(afterSingle, afterBurst).toFixed(1)}ms`,
);
