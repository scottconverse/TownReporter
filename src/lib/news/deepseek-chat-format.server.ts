/**
 * A DeepSeek source that answers only the OpenAI chat format.
 *
 * The research writer runs in the Claude Code program, which speaks Anthropic
 * /v1/messages. Some DeepSeek sources (OpenCode Go, measured Jan 1 2027) answer
 * /v1/chat/completions and nothing else. This file turns one request into that
 * format and turns the streamed answer back, tool calls included.
 *
 * Web search: the Claude Code program asks the model's own server to search
 * ("web_search" with no schema). A chat source has no such service, and a model
 * asked to "perform a web search" without one makes results up. So the paper's
 * own search answers that request, and the model is not asked.
 */
import type { ServerResponse } from "node:http";
import type { DeepSeekHome } from "./provider-registry.ts";

type Block = {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string | Block[];
  is_error?: boolean;
};
type Message = { role: string; content: string | Block[] };
type Tool = { type?: string; name: string; description?: string; input_schema?: unknown };
export type MessagesPayload = {
  model?: string;
  system?: string | Block[];
  messages?: Message[];
  tools?: Tool[];
  tool_choice?: { type?: string; name?: string };
  max_tokens?: number;
  temperature?: number;
  stream?: boolean;
  thinking?: { type?: string };
  output_config?: { effort?: string };
};
type ChatMessage = Record<string, unknown> & { role: string };
type SearchHit = { title?: string; url: string; snippet?: string };
export type ChatFormatSearch = (query: string, signal: AbortSignal) => Promise<SearchHit[]>;

const textOf = (content: string | Block[] | undefined): string =>
  typeof content === "string"
    ? content
    : (content ?? [])
        .map((b) => (b.type === "text" ? (b.text ?? "") : b.type === "image" || b.type === "document" ? `[${b.type} not shown]` : ""))
        .filter(Boolean)
        .join("\n");

/** One Anthropic request as an OpenAI chat request. */
export function toChatRequest(payload: MessagesPayload, model: string): Record<string, unknown> {
  const messages: ChatMessage[] = [];
  const system = textOf(payload.system);
  if (system) messages.push({ role: "system", content: system });
  for (const message of payload.messages ?? []) {
    if (typeof message.content === "string") {
      messages.push({ role: message.role, content: message.content });
      continue;
    }
    if (message.role === "assistant") {
      const calls = message.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      const thinking = message.content.filter((b) => b.type === "thinking").map((b) => b.thinking ?? "").join("\n");
      const text = textOf(message.content.filter((b) => b.type === "text"));
      messages.push({
        role: "assistant",
        content: text || (calls.length ? null : ""),
        ...(thinking ? { reasoning_content: thinking } : {}),
        ...(calls.length ? { tool_calls: calls } : {}),
      });
      continue;
    }
    // Every tool answer must directly follow the call it answers.
    for (const b of message.content) {
      if (b.type !== "tool_result") continue;
      messages.push({
        role: "tool",
        tool_call_id: b.tool_use_id,
        content: `${b.is_error ? "ERROR: " : ""}${textOf(b.content) || "(empty)"}`,
      });
    }
    const text = textOf(message.content.filter((b) => b.type !== "tool_result"));
    if (text) messages.push({ role: message.role, content: text });
  }
  const tools = (payload.tools ?? [])
    .filter((t) => t.input_schema)
    .map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const choice = payload.tool_choice;
  const thinks = payload.thinking?.type === "enabled";
  return {
    model,
    messages,
    max_tokens: payload.max_tokens,
    stream: true,
    stream_options: { include_usage: true },
    ...(payload.temperature === undefined ? {} : { temperature: payload.temperature }),
    thinking: { type: thinks ? "enabled" : "disabled" },
    ...(thinks && payload.output_config?.effort ? { reasoning_effort: payload.output_config.effort } : {}),
    ...(tools.length ? { tools } : {}),
    ...(tools.length && choice?.type === "any" ? { tool_choice: "required" } : {}),
    ...(tools.length && choice?.type === "none" ? { tool_choice: "none" } : {}),
    ...(tools.length && choice?.type === "tool" ? { tool_choice: { type: "function", function: { name: choice.name } } } : {}),
  };
}

const CUT_OFF = "The source stopped in the middle of its answer.";

const STOP_REASON: Record<string, string> = {
  stop: "end_turn",
  tool_calls: "tool_use",
  length: "max_tokens",
  content_filter: "refusal",
};

/** Writes one Anthropic answer, as events or as one body, whichever was asked for. */
class MessagesAnswer {
  private index = -1;
  private open = false;
  private readonly blocks: Record<string, unknown>[] = [];
  private readonly args = new Map<number, string>();
  private readonly res: ServerResponse;
  private readonly model: string;
  private readonly stream: boolean;

  constructor(res: ServerResponse, model: string, stream: boolean) {
    this.res = res;
    this.model = model;
    this.stream = stream;
    if (!stream) return;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    this.event("message_start", {
      message: { ...this.head(), content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } },
    });
  }

  private head() {
    return { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: this.model, stop_sequence: null };
  }
  private event(type: string, data: Record<string, unknown>) {
    if (this.stream) this.res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  }
  start(block: Record<string, unknown>): number {
    this.stop();
    this.index += 1;
    this.open = true;
    this.blocks.push({ ...block });
    this.event("content_block_start", { index: this.index, content_block: block });
    return this.index;
  }
  stop() {
    if (this.open) this.event("content_block_stop", { index: this.index });
    this.open = false;
  }
  add(kind: "text" | "thinking", piece: string) {
    const block = this.blocks[this.index]!;
    block[kind] = `${(block[kind] as string) ?? ""}${piece}`;
    this.event("content_block_delta", { index: this.index, delta: { type: `${kind}_delta`, [kind]: piece } });
  }
  addInput(index: number, piece: string) {
    this.args.set(index, `${this.args.get(index) ?? ""}${piece}`);
    this.event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: piece } });
  }
  ping() {
    this.event("ping", {});
  }
  isOpen(type: string): boolean {
    return this.open && this.blocks[this.index]?.type === type;
  }
  finish(stopReason: string, usage: { input_tokens: number; output_tokens: number }) {
    this.stop();
    if (this.stream) {
      this.event("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage });
      this.event("message_stop", {});
      this.res.end();
      return;
    }
    const content = this.blocks.map((block, i) => (this.args.has(i) ? { ...block, input: JSON.parse(this.args.get(i)!) } : block));
    this.res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ ...this.head(), content, stop_reason: stopReason, usage }));
  }
}

async function paperSearch(query: string, signal: AbortSignal): Promise<SearchHit[]> {
  const { searchWithFallback } = await import("./search-web.ts");
  // With the relevance check on: a search engine that blocks robots answers with
  // pages about something else (Jan 1 2027: weather in Lodi for a Longmont query).
  const found = await searchWithFallback(query, undefined, { officialDomains: [] }, undefined, signal);
  if (found.relevance?.decision === "relevant") return found.hits;
  if (found.state === "SEARCH_SUCCESS_ZERO_RESULTS" && !found.lineage?.some((a) => a.state !== "SEARCH_SUCCESS_ZERO_RESULTS")) return [];
  throw new Error("No search engine gave a usable answer.");
}

/** The query inside the Claude Code program's "Perform a web search for the query: ..." */
function searchQuery(payload: MessagesPayload): string {
  return textOf(payload.messages?.at(-1)?.content).replace(/^[\s\S]*?query:\s*/i, "").trim().slice(0, 300);
}

async function answerSearch(payload: MessagesPayload, model: string, res: ServerResponse, signal: AbortSignal, search: ChatFormatSearch) {
  const query = searchQuery(payload);
  let hits: SearchHit[] = [];
  let failed = false;
  try {
    hits = (await search(query, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))).slice(0, 10);
  } catch {
    signal.throwIfAborted();
    failed = true;
  }
  const id = `srvtoolu_${Date.now()}`;
  const answer = new MessagesAnswer(res, model, payload.stream === true);
  const call = answer.start({ type: "server_tool_use", id, name: "web_search", input: {} });
  answer.addInput(call, JSON.stringify({ query }));
  answer.start({
    type: "web_search_tool_result",
    tool_use_id: id,
    content: hits.map((h) => ({ type: "web_search_result", title: h.title || h.url, url: h.url, encrypted_content: "", page_age: null })),
  });
  answer.start({ type: "text", text: "" });
  answer.add(
    "text",
    hits.length
      ? hits.map((h) => [h.title || h.url, h.url, h.snippet ?? ""].filter(Boolean).join("\n")).join("\n\n")
      : failed
        ? "The search failed: no search engine gave a usable answer. This does not mean that nothing exists. Open likely pages directly."
        : "The search returned no results.",
  );
  answer.finish("end_turn", { input_tokens: 0, output_tokens: 0 });
}

type ChatDelta = {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
};
type ChatChunk = {
  error?: unknown;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  choices?: { delta?: ChatDelta; finish_reason?: string | null }[];
};

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatChunk> {
  const decoder = new TextDecoder();
  let pending = "";
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    pending += done ? "\n" : decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      if (line.startsWith("data:") && line.slice(5).trim() !== "[DONE]") yield JSON.parse(line.slice(5)) as ChatChunk;
    }
    if (done) return;
  }
}

/**
 * Ask a chat-format source and answer in the Anthropic format.
 *
 * Returns false, with nothing written to `res`, when the source refuses with a
 * status in `tryNext` or cannot be reached: the caller then asks the next one.
 */
export async function answerFromChatHome(input: {
  payload: MessagesPayload;
  home: DeepSeekHome;
  res: ServerResponse;
  signal: AbortSignal;
  /** Statuses that hand the request to the next source. Empty for the last source. */
  tryNext: ReadonlySet<number>;
  onToolUse?: (id: string, name: string) => void;
  search?: ChatFormatSearch;
}): Promise<boolean> {
  const { payload, home, res, signal } = input;
  if ((payload.tools ?? []).some((t) => t.type?.startsWith("web_search"))) {
    await answerSearch(payload, home.model, res, signal, input.search ?? paperSearch);
    return true;
  }
  let upstream: Response;
  try {
    upstream = await fetch(`${home.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${home.token}` },
      body: JSON.stringify(toChatRequest(payload, home.model)),
      signal,
    });
  } catch (err) {
    signal.throwIfAborted();
    if (input.tryNext.size) return false;
    throw err;
  }
  if (!upstream.ok || !upstream.body) {
    const said = (await upstream.text().catch(() => "")).split(home.token).join("[key]").slice(0, 600);
    if (input.tryNext.has(upstream.status)) return false;
    const status = upstream.ok ? 502 : upstream.status;
    res.writeHead(status, { "content-type": "application/json" }).end(
      JSON.stringify({ type: "error", error: { type: status === 429 ? "rate_limit_error" : "api_error", message: said || "No answer." } }),
    );
    return true;
  }
  let answer: MessagesAnswer | undefined;
  // Nothing is written until the source says something, so a refusal inside a
  // 200 answer still goes to the next source.
  const begin = () => (answer ??= new MessagesAnswer(res, home.model, payload.stream === true));
  const thinks = payload.thinking?.type === "enabled";
  const calls: { key: number | string; id: string; name: string; args: string }[] = [];
  let stop = "";
  let usage = { input_tokens: 0, output_tokens: 0 };
  try {
    for await (const chunk of chunksOf(upstream.body)) {
      if (chunk.error) throw new Error(CUT_OFF);
      if (chunk.usage) usage = { input_tokens: chunk.usage.prompt_tokens ?? 0, output_tokens: chunk.usage.completion_tokens ?? 0 };
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      const thought = delta.reasoning_content || delta.reasoning;
      if (thought && thinks) {
        if (!begin().isOpen("thinking")) begin().start({ type: "thinking", thinking: "", signature: "" });
        begin().add("thinking", thought);
      }
      if (delta.content) {
        if (!begin().isOpen("text")) begin().start({ type: "text", text: "" });
        begin().add("text", delta.content);
      }
      // Pieces of several calls can arrive mixed. Each call is collected whole
      // and written once, at the end; the pings keep the line alive until then.
      for (const piece of delta.tool_calls ?? []) {
        const key = piece.index ?? (piece.id || undefined) ?? calls.at(-1)?.key ?? 0;
        let call = calls.find((c) => c.key === key);
        if (!call) {
          call = { key, id: piece.id || `call_${Date.now()}_${calls.length}`, name: piece.function?.name ?? "", args: "" };
          calls.push(call);
        }
        call.args += piece.function?.arguments ?? "";
        begin().ping();
      }
      if (choice.finish_reason) {
        stop = STOP_REASON[choice.finish_reason] ?? "";
        // Any other reason (DeepSeek's "insufficient_system_resource") is a cut answer.
        if (!stop) throw new Error(CUT_OFF);
      }
    }
    // So is a stream that ends without a reason. Half a story must not pass as a whole one.
    if (!stop) throw new Error(CUT_OFF);
  } catch (err) {
    signal.throwIfAborted();
    if (!answer && input.tryNext.size) return false;
    throw err;
  }
  for (const call of calls) {
    const args = call.args || "{}";
    try {
      JSON.parse(args);
    } catch {
      // Out of room in the middle of a call: the stop reason says so, and the half call is not run.
      if (stop === "max_tokens") continue;
      // A whole call with a slip in it goes on as it is: the writer program tells the model to correct it.
      if (!payload.stream) throw new Error(CUT_OFF);
    }
    begin().addInput(begin().start({ type: "tool_use", id: call.id, name: call.name, input: {} }), args);
    input.onToolUse?.(call.id, call.name);
  }
  begin().finish(calls.length && stop === "end_turn" ? "tool_use" : stop, usage);
  return true;
}
