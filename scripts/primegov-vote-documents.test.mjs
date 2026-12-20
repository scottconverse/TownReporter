import assert from "node:assert/strict";
import { test } from "node:test";
import { moduleUrl, stubUrl } from "./dom-harness.mjs";

test("PrimeGov packet PDFs are parsed through the off-thread text reader", async () => {
  const calls = [];
  globalThis.__primeGovVoteOffThreadCalls = calls;
  const pdfTextUrl = stubUrl(`
export async function extractPdfTextOffThread(bytes, options) {
  globalThis.__primeGovVoteOffThreadCalls.push({ bytes, options });
  return "1. Approval of the plan\\nMotion by Alex, seconded by Blair, to approve the plan. Motion passed by vote 5-2.";
}
`);
  const unpdfUrl = stubUrl(`
export async function extractText() {
  globalThis.__primeGovVoteInThreadCalls = (globalThis.__primeGovVoteInThreadCalls ?? 0) + 1;
  return { text: "" };
}
`);
  const moduleUrlValue = await moduleUrl("src/lib/news/primegov-vote-documents.ts", {
    "./fetch-url.ts": stubUrl(`
export async function fetchPublicHttp() {
  return new Response(new Uint8Array([37, 80, 68, 70]), {
    status: 200,
    headers: { "content-type": "application/pdf" },
  });
}
`),
    "./primegov.ts": stubUrl(`
export function compiledDocumentUrl(origin, doc) {
  return origin + "/Public/CompiledDocument?meetingTemplateId=" + (doc.templateId || doc.id) + "&compileOutputType=" + (doc.compileOutputType || 1);
}
export function preferredDocuments(meeting) {
  return meeting.documentList ?? [];
}
`),
    "./meeting-minutes.server.ts": stubUrl(`
export async function minutesVoteRecordsForMeeting() {
  return { records: [], locator: null, reason: "" };
}
`),
    "./pdf-text.ts": pdfTextUrl,
    unpdf: unpdfUrl,
  });

  const module = await import(moduleUrlValue);

  try {
    const meeting = {
      id: 1,
      title: "City Council Regular Session",
      date: "2026-10-06",
      dateTime: "2026-10-06T19:00:00",
      time: "19:00",
      location: "Council Chambers",
      documentList: [
        { id: 2, templateId: 16844, compileOutputType: 1, templateName: "Packet", link: null },
      ],
    };
    const result = await module.primeGovVoteRecordsForMeeting(meeting, "https://city.primegov.com");
    assert.equal(calls.length, 1, "packet text must be read through extractPdfTextOffThread");
    assert.deepEqual(calls[0].options, { mergePages: true });
    assert.ok(calls[0].bytes instanceof Uint8Array);
    assert.equal(result.packet.length, 1);
    assert.equal(result.packet[0].tally, "5-2");
    assert.equal(result.packet[0].result, "Passed");
    assert.equal(
      globalThis.__primeGovVoteInThreadCalls,
      undefined,
      "the main-thread unpdf call must not run",
    );
  } finally {
    delete globalThis.__primeGovVoteOffThreadCalls;
    delete globalThis.__primeGovVoteInThreadCalls;
  }
});
