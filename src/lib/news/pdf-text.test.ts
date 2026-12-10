import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { extractText } from "unpdf";
import { extractPdfTextOffThread } from "./pdf-text.ts";
import { makeManyPagePdf } from "../test-support/many-page-pdf.ts";

const fixture = new Uint8Array(
  readFileSync(new URL("./fixtures/story-documents/multi-batch-packet.pdf", import.meta.url)),
);

describe("off-thread PDF text extraction (Dec 10 2026)", () => {
  it("returns exactly the text the in-thread call returns", async () => {
    const inThread = await extractText(Uint8Array.from(fixture), { mergePages: false });
    const offThread = await extractPdfTextOffThread(fixture, { mergePages: false });
    assert.deepEqual(offThread, inThread.text);
    const joined = (Array.isArray(offThread) ? offThread.join("\n") : String(offThread)).trim();
    assert.ok(joined.length > 100, `expected real text, got ${joined.length} chars`);
  });

  it("keeps mergePages behavior: one string for mergePages true", async () => {
    const text = await extractPdfTextOffThread(fixture, { mergePages: true });
    assert.equal(typeof text, "string");
  });

  it("keeps the event loop responsive while a large PDF parses", async () => {
    const histogram = monitorEventLoopDelay({ resolution: 5 });
    histogram.enable();
    // Yield first so the monitor's timer is armed, and again before disabling
    // so a late timer is recorded instead of being lost with the block.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const text = await extractPdfTextOffThread(makeManyPagePdf(600), { mergePages: false });
    await new Promise((resolve) => setTimeout(resolve, 30));
    histogram.disable();

    const joined = (Array.isArray(text) ? text.join("\n") : String(text)).trim();
    assert.ok(joined.length > 100_000, `expected the 600-page text, got ${joined.length} chars`);
    const maxMs = histogram.max / 1e6;
    assert.ok(
      maxMs < 200,
      `a large PDF must not block the event loop: max delay ${maxMs.toFixed(1)} ms`,
    );
  });
});
