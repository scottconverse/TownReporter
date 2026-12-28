import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLocalMemo, runLocalNewsWriter } from "./local-news-writer.server.ts";
import { keepsQuotesAndNumbers, mergeRewording, repeatedPassages } from "./source-overlap.ts";

const dir = mkdtempSync(join(tmpdir(), "tr-local-writer-"));
const before = process.env.TOWNREPORTER_DATA_ROOT;
process.env.TOWNREPORTER_DATA_ROOT = dir;
after(() => {
  if (before === undefined) delete process.env.TOWNREPORTER_DATA_ROOT;
  else process.env.TOWNREPORTER_DATA_ROOT = before;
  rmSync(dir, { recursive: true, force: true });
});

const PAGE = 'The city will repave nine blocks of Main Street in March 2027 at a cost of $2 million. "We are ready," Lee said.';
const COPIED = 'The city will repave nine blocks of Main Street in March 2027 at a cost of $2 million. "We are ready," Lee said.';
const REWORDED = 'Nine blocks of Main Street get new pavement in March 2027. The price is $2 million, the city said. "We are ready," Lee said.';
const memo = (body: string) => JSON.stringify({
  facts: [{ fact: "Main Street gets paved.", source_url: "https://example.org/a", quote: "repave nine blocks" }],
  open_questions: ["Who does the work?"], story: { headline: "Main Street paving", dek: "Work starts in March.", body },
});

type Step = { text: string } | { tool: string; input: unknown } | { status: number };
async function serve(steps: Step[], run: (baseUrl: string, seen: any[]) => Promise<void>) {
  const seen: any[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
    const step = steps[Math.min(seen.length, steps.length) - 1]!;
    if ("status" in step) return void res.writeHead(step.status).end("no");
    const send = (event: object) => res.write(`event: x\ndata: ${JSON.stringify(event)}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": ping\n\n");
    send({ type: "message_start", message: { model: "served", usage: { input_tokens: 10 } } });
    send({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    send({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } });
    if ("tool" in step) {
      const args = JSON.stringify(step.input);
      send({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: step.tool, input: {} } });
      send({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: args.slice(0, 5) } });
      send({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: args.slice(5) } });
    } else {
      send({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
      send({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: step.text } });
    }
    send({ type: "message_stop" });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
const write = (baseUrl: string, extra: object = {}) => runLocalNewsWriter({
  sql: { query: async () => [] } as never, newsroomId: 1, jobId: "t", model: "m", baseUrl, contextTokens: 131_072,
  lead: { id: 1, headline: "Paving", why: "", topic: "", sourceUrls: ["https://example.org/a"], evidence: "", notesJson: null },
  tools: { search: async () => ({ hits: [] }), page: async () => PAGE }, ...extra,
});
const READ = { tool: "fetch_page", input: { url: "https://example.org/a" } };

test("reads a page, writes the story, and sends the copied words back to be reworded", async () => {
  await serve([READ, { text: memo(COPIED) }, { text: `Here it is:\n<story>\n${REWORDED}\n</story>\nDone.` }], async (baseUrl, seen) => {
    const result = await write(baseUrl);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.body, REWORDED);
    assert.equal(result.dek, "Work starts in March.");
    assert.match(result.claims, /^CLAIMS AND SOURCES\n1\. .*https:\/\/example\.org\/a/);
    assert.match(result.editorFile, /Who does the work\?/);
    assert.deepEqual(result.checks, []);
    assert.deepEqual(result.toolExecutions, { fetch_page: 1 });
    assert.equal(seen[0].url, "/v1/messages");
    assert.equal("thinking" in seen[0].body, false, "the model keeps its own thinking");
    assert.deepEqual(seen[0].body.tools.map((tool: { name: string }) => tool.name), ["web_search", "fetch_page"]);
    assert.equal(seen[1].body.messages[1].content[0].thinking, "hm", "its thinking goes back with the tool result");
    assert.match(seen[2].body.messages[0].content, /1\. The city will repave nine blocks/);
  });
});

test("a rewording that changes a number or a quotation is not used, and the editor is told", async () => {
  await serve([READ, { text: memo(COPIED) }, { text: `<story>${REWORDED.replace("$2 million", "$3 million")}</story>` }], async (baseUrl) => {
    const result = await write(baseUrl);
    assert.ok(result.ok);
    assert.equal(result.body, COPIED);
    assert.match(result.checks[0]!, /still match a source page/);
  });
});

test("the supplied-only scope opens the lead's own pages and nothing else", async () => {
  const opened: string[] = [];
  let searches = 0;
  await serve([
    { tool: "web_search", input: { query: "x" } }, { tool: "fetch_page", input: { url: "https://other.example/" } },
    READ, { text: memo(REWORDED) },
  ], async (baseUrl) => {
    const result = await write(baseUrl, {
      researchScope: "supplied",
      tools: { search: async () => { searches += 1; }, page: async (url: string) => { opened.push(url); return PAGE; } },
    });
    assert.ok(result.ok);
    assert.equal(searches, 0);
    assert.deepEqual(opened, ["https://example.org/a"]);
  });
});

test("no story, no page read, a refusing server and the time limit all come back as plain failures", async () => {
  for (const [steps, expected] of [
    [[READ, { text: "I cannot." }], /finished without a story/],
    [[{ text: memo(REWORDED) }], /without reading a page/],
    [[{ status: 500 }], /answered 500/],
  ] as Array<[Step[], RegExp]>) {
    await serve(steps, async (baseUrl) => {
      const result = await write(baseUrl);
      assert.equal(result.ok, false);
      assert.match((result as { error: string }).error, expected);
    });
  }
  await serve([READ], async (baseUrl) => {
    const result = await write(baseUrl, {
      limitMs: 300,
      tools: { search: async () => ({}), page: (_url: string, signal: AbortSignal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))) },
    });
    assert.match((result as { error: string }).error, /timed out/);
  });
});

test("a fact whose page was never opened is not called a source, and an address may differ by a slash", async () => {
  const other = memo(REWORDED).replace("https://example.org/a", "https://made-up.example/x");
  await serve([{ tool: "fetch_page", input: { url: "https://example.org/a/" } }, { text: other }], async (baseUrl) => {
    const result = await write(baseUrl, { researchScope: "supplied" });
    assert.ok(result.ok, JSON.stringify(result));
    assert.doesNotMatch(result.claims, /https:/);
    assert.match(result.checks[0]!, /One fact names a page the writer did not open/);
  });
});

test("the window guard stops the reading when the pages fill it", async () => {
  let reads = 0;
  await serve([READ, READ, { text: memo(REWORDED) }], async (baseUrl, seen) => {
    await write(baseUrl, {
      contextTokens: 6_000,
      tools: { search: async () => ({}), page: async () => { reads += 1; return "x ".repeat(7_000); } },
    });
    assert.equal(seen[0].body.max_tokens, 2_100);
    assert.equal(reads, 2);
    await write(baseUrl, { contextTokens: 10, tools: { search: async () => ({}), page: async () => { reads += 1; return PAGE; } } });
    assert.equal(reads, 2, "no page is opened once the window is full");
  });
});

test("a rewording changes only the copied paragraphs, and never adds a remark", () => {
  const page = "one two three four five six seven eight nine";
  const body = `So ${page}.\n\nA clean line stays.`;
  const good = "Fresh words say the very same thing here now.";
  assert.equal(mergeRewording(body, `<story>${good}\n\nChanged.</story>`, [page]), `${good}\n\nA clean line stays.`);
  assert.equal(mergeRewording(body, `${good}\n\nA clean line stays.`, [page]), body, "no tags");
  assert.equal(mergeRewording(body, `<story>Here is the story:\n\n${good}\n\nA clean line stays.</story>`, [page]), body);
  assert.equal(repeatedPassages(`"An open quotation\n\nThen ${page} and "more."`, [page]).passages.length, 1);
});

test("the copy check leaves quotations out, and the guard compares quotations and numbers", () => {
  assert.equal(repeatedPassages('Lee said, "one two three four five six seven eight nine."', ["one two three four five six seven eight nine"]).share, 0);
  assert.equal(repeatedPassages("one two three four five six seven", ["one two three four five six seven"]).share, 0);
  assert.deepEqual(repeatedPassages("So one two three four five six seven eight ends", ["one two three four five six seven eight"]).passages,
    ["one two three four five six seven eight"]);
  assert.equal(keepsQuotesAndNumbers('5 "a"', '"a" then 5'), true);
  assert.equal(keepsQuotesAndNumbers("5", "6"), false);
  assert.equal(parseLocalMemo("no json"), null);
});
