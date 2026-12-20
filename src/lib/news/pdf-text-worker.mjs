/**
 * PDF text extraction off the main thread (Dec 10 2026 incident).
 *
 * `unpdf`/pdf.js parses synchronously on whatever thread calls it. On the live
 * box a restarted scan burst parsed several large PDFs at once and blocked the
 * Node event loop long enough that pages stopped answering for ~80 s. This
 * worker is the parsing home for `pdf-text.ts`; it imports `unpdf` by name so
 * Node resolves it from the deployed `node_modules`, exactly like the main
 * bundle does.
 *
 * One request per worker. The parent copies the bytes before transfer because
 * pdf.js detaches the buffer it is given.
 */
import { parentPort, workerData } from "node:worker_threads";
import { extractText, getDocumentProxy } from "unpdf";

/**
 * @param {Uint8Array} bytes
 * @param {number} maxPages
 * @returns {Promise<string>}
 */
async function extractPages(bytes, maxPages) {
  const pdf = await getDocumentProxy(bytes);
  try {
    const pages = [];
    const last = Math.min(pdf.numPages, maxPages);
    for (let pageNumber = 1; pageNumber <= last; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = /** @type {{ str: string; hasEOL?: boolean }[]} */ (content.items)
        .filter((item) => item.str != null)
        .map((item) => item.str + (item.hasEOL ? "\n" : ""))
        .join("");
      pages.push(text);
    }
    // The form feed is what `minutesSectionFor` counts to report a page number.
    return pages.join("\n\f\n");
  } finally {
    try {
      await pdf.loadingTask?.destroy?.();
    } catch {
      // The text is already in hand; a document that will not close is not fatal.
    }
  }
}

try {
  const bytes = new Uint8Array(workerData.bytes);
  let text;
  if (workerData.mode === "pages") {
    text = await extractPages(bytes, workerData.maxPages);
  } else {
    const result = await extractText(bytes, { mergePages: workerData.mergePages === true });
    text = result?.text;
  }
  parentPort?.postMessage({ ok: true, text });
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}
