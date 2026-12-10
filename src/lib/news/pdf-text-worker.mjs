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
import { extractText } from "unpdf";

try {
  const bytes = new Uint8Array(workerData.bytes);
  const result = await extractText(bytes, { mergePages: workerData.mergePages === true });
  parentPort?.postMessage({ ok: true, text: result?.text });
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}
