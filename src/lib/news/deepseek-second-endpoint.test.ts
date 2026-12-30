// guards: DeepSeek's second endpoint answers when the first refuses, never sees the first one's key, and never answers for another model.
import { after, before, beforeEach, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { grokChat } from "./ai.ts";
import { pendingOllamaCloudCalls } from "./ollama-cloud-readiness.server.ts";
import { automaticFailoverReason } from "./automatic-failover.ts";
import { deepSeekRelayRoute } from "./deepseek-relay.server.ts";

type Seen = { model: string; auth: string | undefined; template?: unknown };
const KEYS = ["BASE_URL", "MODEL", "API_KEY"].map((key) => `TOWNREPORTER_DEEPSEEK_SECOND_${key}`);
const saved = KEYS.map((key) => process.env[key]);
let firstStatus = 429;
let secondStatus = 200;
const seen: { first: Seen[]; second: Seen[] } = { first: [], second: [] };
const servers: Server[] = [];
let firstUrl = "";
let secondUrl = "";

async function stub(name: "first" | "second", status: () => number): Promise<string> {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { model, chat_template_kwargs: template } = JSON.parse(raw);
    seen[name].push({ model, auth: req.headers.authorization, ...(template ? { template } : {}) });
    res.writeHead(status(), { "content-type": "application/json" }).end(JSON.stringify({
      from: name, choices: [{ finish_reason: "stop", message: { content: `answer from ${name}` } }],
    }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}
async function ask(model: string, baseUrl = firstUrl) {
  const relay = await deepSeekRelayRoute({ baseUrl, apiKey: "first-key" });
  try {
    const response = await fetch(`${relay.baseUrl}/v1/messages`, {
      method: "POST", body: JSON.stringify({ model, messages: [] }),
    });
    return { status: response.status, text: await response.text() };
  } finally {
    relay.release();
  }
}

before(async () => {
  firstUrl = await stub("first", () => firstStatus);
  secondUrl = await stub("second", () => secondStatus);
});
beforeEach(() => {
  firstStatus = 429;
  secondStatus = 200;
  seen.first = [];
  seen.second = [];
  process.env[KEYS[0]!] = secondUrl;
  process.env[KEYS[1]!] = "other/deepseek";
  delete process.env[KEYS[2]!];
});
after(() => {
  KEYS.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  });
  for (const server of servers) server.close();
});

it("moves a request the first endpoint refuses, under the second one's name and without the first one's key", async () => {
  const got = await ask("deepseek-v4.1-flash:1214-cloud");
  assert.equal(got.status, 200);
  assert.match(got.text, /second/);
  assert.equal(seen.first.length, 1);
  assert.deepEqual(seen.second, [{ model: "other/deepseek", auth: "Bearer not-needed" }]);
});
it("moves a request when the first endpoint cannot be reached", async () => {
  assert.match((await ask("deepseek-v4.1-flash:1214-cloud", "http://127.0.0.1:9/v1")).text, /second/);
});
it("stays on the first endpoint while it answers", async () => {
  firstStatus = 200;
  assert.match((await ask("deepseek-v4.1-flash:1214-cloud")).text, /first/);
  assert.equal(seen.second.length, 0);
});
it("never answers for another model, and does nothing when it is not set", async () => {
  assert.equal((await ask("server/qwen-test")).status, 429);
  assert.equal((await ask("server/deepseek-r1")).status, 429);
  delete process.env[KEYS[1]!];
  assert.equal((await ask("deepseek-v4.1-flash:1214-cloud")).status, 429);
  assert.equal(seen.second.length, 0);
});
it("moves a call that goes to the first endpoint without the Claude Code program", async () => {
  const before = process.env.TOWNREPORTER_DEEPSEEK_BASE_URL;
  process.env.TOWNREPORTER_DEEPSEEK_BASE_URL = firstUrl;
  try {
    const got = await grokChat("system", "user", 200, { choice: "deepseek-flash", timeoutMs: 20_000 }, {
      findClaudeCli: async () => null,
    });
    assert.equal(got.ok && got.text, "answer from second");
    assert.deepEqual(pendingOllamaCloudCalls(), [], "DeepSeek stays ready on the desk");
    assert.equal(seen.first.length, 1);
    assert.deepEqual(seen.second, [{ model: "other/deepseek", auth: "Bearer not-needed" }]);
  } finally {
    if (before === undefined) delete process.env.TOWNREPORTER_DEEPSEEK_BASE_URL;
    else process.env.TOWNREPORTER_DEEPSEEK_BASE_URL = before;
  }
});
it("still says why the first server failed when the second fails too", async () => {
  const before = process.env.TOWNREPORTER_DEEPSEEK_BASE_URL;
  const nowhere = "http://127.0.0.1:9/v1";
  try {
    for (const [first, second, reason] of [
      [firstUrl, secondUrl, "quota"],
      [firstUrl, nowhere, "quota"],
      [nowhere, secondUrl, "unavailable"],
    ] as const) {
      process.env.TOWNREPORTER_DEEPSEEK_BASE_URL = first;
      process.env[KEYS[0]!] = second;
      secondStatus = 400;
      const got = await grokChat("system", "user", 200, { choice: "deepseek-flash", timeoutMs: 20_000 }, {
        findClaudeCli: async () => null,
      });
      assert.equal(got.ok, false);
      assert.equal(automaticFailoverReason(got.ok ? "" : got.error), reason, got.ok ? "" : got.error);
    }
  } finally {
    if (before === undefined) delete process.env.TOWNREPORTER_DEEPSEEK_BASE_URL;
    else process.env.TOWNREPORTER_DEEPSEEK_BASE_URL = before;
  }
});
