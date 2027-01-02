// guards: DeepSeek has any number of sources, asked in order, and a chat-only source serves the research writer.
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { grokChat } from "./ai.ts";
import { automaticFailoverReason } from "./automatic-failover.ts";
import { answerFromChatHome, toChatRequest, type MessagesPayload } from "./deepseek-chat-format.server.ts";
import { deepSeekRelayRoute, type DeepSeekRelayEvidence } from "./deepseek-relay.server.ts";
import { deepSeekBackupHomes } from "./provider-registry.ts";

type Seen = { path: string; auth?: string; body: Record<string, unknown> };
type Reply = (res: ServerResponse) => void;
const servers: Server[] = [];
const seen: Record<string, Seen[]> = {};
const reply: Record<string, Reply> = {};
const url: Record<string, string> = {};
const refuse = (status: number): Reply => (res) => void res.writeHead(status).end('{"error":{"message":"weekly usage limit"}}');
const say = (text: string): Reply => (res) =>
  void res.writeHead(200, { "content-type": "application/json" }).end(
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: text } }] }),
  );
const stream = (...chunks: unknown[]): Reply => (res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const all = chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("");
  // Cut in odd places: a real network does.
  for (let i = 0; i < all.length; i += 37) res.write(all.slice(i, i + 37));
  res.end();
};
const delta = (d: unknown, finish: string | null = null) => ({ choices: [{ delta: d, finish_reason: finish }] });

async function serve(name: string) {
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen[name]!.push({ path: req.url!, auth: req.headers.authorization, body: JSON.parse(raw) });
    reply[name]!(res);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url[name] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const savedEnv = { ...process.env };
const clear = () => {
  for (const key of Object.keys(process.env)) if (key.startsWith("TOWNREPORTER_DEEPSEEK_")) delete process.env[key];
};
const set = (values: Record<string, string>) => {
  for (const [key, value] of Object.entries(values)) process.env[`TOWNREPORTER_DEEPSEEK_${key}`] = value;
};
async function relay(payload: MessagesPayload, onEvidence?: (e: DeepSeekRelayEvidence) => void) {
  const route = await deepSeekRelayRoute({ baseUrl: `${url.one}/v1`, apiKey: "key-one", onEvidence });
  try {
    const res = await fetch(`${route.baseUrl}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash:1214-cloud", messages: [{ role: "user", content: "Hi" }], ...payload }),
    });
    return { status: res.status, text: await res.text() };
  } finally {
    route.release();
  }
}
const events = (text: string) =>
  text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as Record<string, never>);

before(async () => {
  for (const name of ["one", "two", "three", "four"]) {
    seen[name] = [];
    await serve(name);
  }
});
beforeEach(() => {
  clear();
  for (const name of Object.keys(seen)) {
    seen[name] = [];
    reply[name] = refuse(429);
  }
  set({
    SECOND_BASE_URL: `${url.two}/v1`, SECOND_MODEL: "two/deepseek", SECOND_API_KEY: "key-two",
    SOURCE_3_BASE_URL: `${url.three}/v1`, SOURCE_3_MODEL: "three/deepseek", SOURCE_3_API_KEY: "key-three", SOURCE_3_FORMAT: "chat",
  });
});
after(() => {
  clear();
  for (const [key, value] of Object.entries(savedEnv)) if (key.startsWith("TOWNREPORTER_DEEPSEEK_")) process.env[key] = value;
  for (const server of servers) server.close();
});

describe("the list of sources", () => {
  it("has no limit, goes from the lowest number up, and skips a half-set source", () => {
    set({ SOURCE_12_BASE_URL: "http://twelve", SOURCE_12_MODEL: "m12", SOURCE_4_BASE_URL: "http://four/v1/", SOURCE_4_MODEL: "m4", SOURCE_5_BASE_URL: "http://five" });
    assert.deepEqual(deepSeekBackupHomes().map((h) => [h.model, h.format]), [
      ["two/deepseek", "messages"], ["three/deepseek", "chat"], ["m4", "messages"], ["m12", "messages"],
    ]);
    assert.equal(deepSeekBackupHomes()[2]!.baseUrl, "http://four");
  });
  it("is empty when nothing is set, and works without a second", () => {
    clear();
    assert.deepEqual(deepSeekBackupHomes(), []);
    set({ SOURCE_3_BASE_URL: "http://three", SOURCE_3_MODEL: "m3" });
    assert.deepEqual(deepSeekBackupHomes().map((h) => h.model), ["m3"]);
  });
});

describe("the research writer's road", () => {
  it("asks one, two, three in order, each with its own key", async () => {
    reply.three = stream(delta({ content: "Hel" }), delta({ content: "lo" }, "stop"), "[DONE]");
    const got = await relay({ stream: true });
    assert.equal(got.status, 200);
    assert.deepEqual([seen.one!.length, seen.two!.length, seen.three!.length], [1, 1, 1]);
    assert.deepEqual([seen.one![0]!.auth, seen.two![0]!.auth, seen.three![0]!.auth], ["Bearer key-one", "Bearer key-two", "Bearer key-three"]);
    assert.equal(seen.three![0]!.path, "/v1/chat/completions");
    assert.equal(seen.three![0]!.body.model, "three/deepseek");
    const text = events(got.text).map((e) => (e as { delta?: { text?: string } }).delta?.text ?? "").join("");
    assert.equal(text, "Hello");
  });
  it("goes past a chat source that refuses, to a fourth", async () => {
    set({ SOURCE_4_BASE_URL: `${url.four}/v1`, SOURCE_4_MODEL: "four/deepseek" });
    reply.four = (res) => void res.writeHead(200).end("answer from four");
    assert.equal((await relay({})).text, "answer from four");
    assert.equal(seen.three!.length, 1);
    assert.equal(seen.four![0]!.path, "/v1/messages");
  });
  it("gives the last refusal when all refuse, without any key", async () => {
    reply.three = (res) => void res.writeHead(429).end("limit for key-three");
    const got = await relay({});
    assert.equal(got.status, 429);
    assert.match(got.text, /rate_limit_error/);
    assert.doesNotMatch(got.text, /key-three/);
  });
  it("turns a tool call into the Anthropic form and reports it", async () => {
    reply.three = stream(
      delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "Read", arguments: '{"file_' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'path":"a.txt"}' } }] }),
      delta({}, "tool_calls"),
      { choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } },
    );
    const evidence: DeepSeekRelayEvidence[] = [];
    const tools = [{ name: "Read", input_schema: { type: "object" } }];
    const plain = JSON.parse((await relay({ tools }, (e) => evidence.push(e))).text);
    assert.deepEqual(plain.content, [{ type: "tool_use", id: "c1", name: "Read", input: { file_path: "a.txt" } }]);
    assert.equal(plain.stop_reason, "tool_use");
    assert.deepEqual(plain.usage, { input_tokens: 9, output_tokens: 4 });
    assert.equal(evidence.at(-1)?.toolName, "Read");
    const streamed = events((await relay({ tools, stream: true })).text) as unknown as { type: string; delta?: { partial_json?: string } }[];
    assert.equal(streamed.map((e) => e.delta?.partial_json ?? "").join(""), '{"file_path":"a.txt"}');
    assert.equal(streamed.at(-1)?.type, "message_stop");
  });
  it("does not pass off a cut stream as a finished answer", async () => {
    reply.three = stream(delta({ content: "Half a sto" }));
    await assert.rejects(relay({ stream: true }));
    assert.equal((await relay({})).status, 429, "the first source's own refusal");
  });
});

describe("faults a chat source can have", () => {
  const callPiece = (index: number | undefined, id: string | undefined, name: string | undefined, args: string) =>
    ({ index, id, function: { name, arguments: args } });
  it("takes an unknown stop reason for a cut answer", async () => {
    reply.three = stream(delta({ content: "Half a story" }), delta({}, "insufficient_system_resource"));
    assert.equal((await relay({})).status, 429);
    await assert.rejects(relay({ stream: true }));
  });
  it("keeps mixed pieces of two tool calls apart, with or without an index", async () => {
    for (const [a, b] of [[0, 1], [undefined, undefined]] as const) {
      reply.three = stream(
        delta({ tool_calls: [callPiece(a, "c1", "Read", '{"p":')] }),
        ...(a === undefined ? [delta({ tool_calls: [callPiece(a, "c1", undefined, '"one"}')] })] : []),
        delta({ tool_calls: [callPiece(b, "c2", "Read", '{"p":"[DONE]')] }),
        ...(a === undefined ? [] : [delta({ tool_calls: [callPiece(a, undefined, undefined, '"one"}')] })]),
        delta({ tool_calls: [callPiece(b, undefined, undefined, '"}')] }, "tool_calls"),
      );
      const body = JSON.parse((await relay({})).text);
      assert.deepEqual(body.content.map((c: { input: unknown }) => c.input), [{ p: "one" }, { p: "[DONE]" }]);
      const starts = events((await relay({ stream: true })).text) as unknown as { type: string; index: number }[];
      assert.deepEqual(starts.filter((e) => /block/.test(e.type)).map((e) => `${e.type.slice(14)}${e.index}`),
        ["start0", "delta0", "stop0", "start1", "delta1", "stop1"]);
    }
  });
  it("goes to the next source when the refusal hides in a 200 answer", async () => {
    set({ SOURCE_4_BASE_URL: url.four!.replace("http://", ""), SOURCE_4_MODEL: "four/deepseek" });
    reply.four = (res) => void res.writeHead(200).end("answer from four");
    for (const hidden of [stream({ error: { message: "usage limit" } }), say("not a stream")]) {
      reply.three = hidden;
      assert.equal((await relay({ stream: true })).text, "answer from four");
    }
  });
  it("leaves out a tool call that ran out of room", async () => {
    reply.three = stream(delta({ content: "Saving." }), delta({ tool_calls: [callPiece(0, "c1", "Write", '{"text":"Hal')] }, "length"));
    const body = JSON.parse((await relay({})).text);
    assert.equal(body.stop_reason, "max_tokens");
    assert.deepEqual(body.content.map((c: { type: string }) => c.type), ["text"]);
  });
  it("hands a whole but badly written tool call to the writer program, which can correct it", async () => {
    reply.three = stream(delta({ tool_calls: [callPiece(undefined, "c1", "Write", '{"text":')] }), delta({ tool_calls: [callPiece(undefined, "", undefined, '"a "b""}')] }, "tool_calls"));
    const sent = events((await relay({ stream: true })).text) as unknown as { type: string; delta?: { partial_json?: string } }[];
    assert.equal(sent.map((e) => e.delta?.partial_json ?? "").join(""), '{"text":"a "b""}');
    assert.equal(sent.at(-1)?.type, "message_stop");
  });
  it("still moves the story to another model when no source answers", async () => {
    for (const format of ["chat", "messages"]) {
      set({ SOURCE_3_BASE_URL: "http://127.0.0.1:9", SOURCE_3_FORMAT: format });
      for (const [status, reason] of [[429, "quota"], [402, "unavailable"], [404, "unavailable"]] as const) {
        reply.one = reply.two = refuse(status);
        const got = await relay({});
        assert.equal(automaticFailoverReason(`API Error: ${got.status} ${got.text}`), reason, `${format} ${status}`);
      }
    }
  });
  it("does not use a source whose address is no address", () => {
    set({ SOURCE_3_BASE_URL: "http://", SECOND_BASE_URL: "127.0.0.1:8095/v1" });
    assert.deepEqual(deepSeekBackupHomes().map((h) => h.baseUrl), ["http://127.0.0.1:8095"]);
  });
});

describe("the request a chat source gets", () => {
  it("puts each tool answer right after its call, and says when a picture is not shown", () => {
    const chat = toChatRequest({
      system: [{ type: "text", text: "Be brief." }],
      thinking: { type: "disabled" },
      messages: [
        { role: "user", content: "Go" },
        { role: "assistant", content: [{ type: "text", text: "Reading." }, { type: "tool_use", id: "c1", name: "Read", input: { a: 1 } }] },
        { role: "user", content: [
          { type: "text", text: "And then?" },
          { type: "tool_result", tool_use_id: "c1", is_error: true, content: [{ type: "image" }] },
        ] },
      ],
    }, "m") as { messages: Record<string, unknown>[]; thinking: unknown };
    assert.deepEqual(chat.messages.map((m) => m.role), ["system", "user", "assistant", "tool", "user"]);
    assert.equal(chat.messages[3]!.content, "ERROR: [image not shown]");
    assert.deepEqual(chat.thinking, { type: "disabled" });
  });
});

describe("web search on a chat source", () => {
  const payload: MessagesPayload = {
    tools: [{ type: "web_search_20250305", name: "web_search" }],
    messages: [{ role: "user", content: "Perform a web search for the query: Longmont YMCA" }],
  };
  async function ask(search: () => Promise<{ title?: string; url: string; snippet?: string }[]>) {
    let asked = "";
    const server = createServer((_req, res) => {
      void answerFromChatHome({
        payload, home: { baseUrl: url.three!, model: "m", token: "t", format: "chat" }, res,
        signal: new AbortController().signal, tryNext: new Set(), search: (q) => { asked = q; return search(); },
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const body = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)).json() as { content: { type: string; text?: string; content?: unknown[] }[] };
    return { asked, body };
  }
  it("is answered by the paper's own search, never by the model", async () => {
    const { asked, body } = await ask(async () => [{ title: "City page", url: "https://example.gov/y", snippet: "The purchase closed." }]);
    assert.equal(asked, "Longmont YMCA");
    assert.equal(seen.three!.length, 0);
    assert.equal(body.content[1]!.content!.length, 1);
    assert.match(body.content[2]!.text!, /https:\/\/example\.gov\/y\nThe purchase closed\./);
  });
  it("says so when the search fails", async () => {
    const { body } = await ask(async () => { throw new Error("down"); });
    assert.match(body.content[2]!.text!, /search failed/i);
  });
});

it("the plain road asks every source in order too, and keeps the first refusal when all fail", async () => {
  process.env.TOWNREPORTER_DEEPSEEK_BASE_URL = `${url.one}/v1`;
  const call = () => grokChat("system", "user", 200, { choice: "deepseek-flash", timeoutMs: 20_000 }, { findClaudeCli: async () => null });
  reply.three = say("answer from three");
  const got = await call();
  assert.equal(got.ok && got.text, "answer from three");
  assert.equal(seen.three![0]!.auth, "Bearer key-three");
  reply.three = refuse(400);
  const failed = await call();
  assert.match(failed.ok ? "" : failed.error, /The first server said: .*usage limit/s);
});
