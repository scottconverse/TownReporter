import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { extractText, getDocumentProxy } from "unpdf";
import { extractPdfTextOffThread } from "./pdf-text.ts";
import { makeManyPagePdf } from "../test-support/many-page-pdf.ts";

const fixture = new Uint8Array(
  readFileSync(new URL("./fixtures/story-documents/multi-batch-packet.pdf", import.meta.url)),
);

/** The old main-thread page reader, kept here as the byte-for-byte oracle. */
async function oldPagesInThread(bytes: Uint8Array, maxPages: number): Promise<string> {
  const pdf = await getDocumentProxy(Uint8Array.from(bytes));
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
    return pages.join("\n\f\n");
  } finally {
    try {
      await (pdf as unknown as { loadingTask?: { destroy?: () => Promise<void> } }).loadingTask?.destroy?.();
    } catch {
      // The oracle is already done with the document.
    }
  }
}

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

  it("returns the old page-by-page text with the same cap and form-feed joins", async () => {
    const { extractPdfPagesOffThread } = await import("./pdf-text.ts");
    assert.equal(typeof extractPdfPagesOffThread, "function", "expected the off-thread page reader");
    const maxPages = 12;
    const expected = await oldPagesInThread(fixture, maxPages);
    const offThread = await extractPdfPagesOffThread(fixture, { maxPages });
    assert.equal(offThread, expected);
    assert.equal(offThread.split("\n\f\n").length, maxPages);
    assert.match(offThread, /Packet page 12/);
    assert.doesNotMatch(offThread, /Packet page 13/);
  });

  it("keeps line endings inside pages with EOL-marked text", async () => {
    const { extractPdfPagesOffThread } = await import("./pdf-text.ts");
    assert.equal(typeof extractPdfPagesOffThread, "function", "expected the off-thread page reader");
    const pages = makeManyPagePdf(4, 3);
    const maxPages = 3;
    const expected = await oldPagesInThread(pages, maxPages);
    const offThread = await extractPdfPagesOffThread(pages, { maxPages });
    assert.equal(offThread, expected);
    assert.match(offThread, /agenda\.\n/);
    assert.doesNotMatch(offThread, /Page 4 line/);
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
