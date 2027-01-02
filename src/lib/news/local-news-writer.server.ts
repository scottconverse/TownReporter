/*
  The news writer for the operator's own model -- SERVER ONLY.

  WHY IT IS NOT THE SKILL WRITER. The report-local-news skill is a 118 KB rule
  file worked through a shell. A 35B local model spent its 45 minutes writing
  its own search commands. The setup that worked for the same model (measured
  Dec 15 2026, and again Dec 28 2026 on three leads the skill run had failed or
  copied) is small: one page of instructions, two web tools, the model's own
  thinking left ON, and an answer in JSON whose facts each carry a quotation.

  THE COPY CHECK. The model repeats its sources when it writes up a press
  release. The desk has every page the model read, so it finds the repeated
  passages itself and sends only those back to be reworded.
*/
import { throwIfJobAborted, withJobSignal } from "./job-abort.ts";
import http from "node:http";
import https from "node:https";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "../db.ts";
import { meetingRunRoot } from "./meeting-skill-writer.server.ts";
import type { MeetingSkillWriterResult } from "./meeting-skill-writer.server.ts";
import { EDITOR_FILE_MARKER, newsLeadFile } from "./meeting-skill-writer.ts";
import { withinDeadline } from "./model-tools.server.ts";
import { mergeRewording, paragraphsOf, quotationsIn, repeatedPassages } from "./source-overlap.ts";

const LIMIT_MS = 30 * 60_000;
const PAGE_CHARS = 15_000;
const CALLS_PER_TOOL = 25;
const MAX_TOKENS = 64_000;
/** Below this share of the window, no more pages: the answer still needs room. */
const WINDOW_SHARE = 0.65;
const SETUP_VERSION = "local-1";

type Block = { type: string; [key: string]: unknown };
type Message = { role: "user" | "assistant"; content: string | Block[] };
type Reply = { content: Block[]; inputTokens: number; model?: string };
export type LocalWriterTools = {
  search: (query: string, signal: AbortSignal) => Promise<unknown>;
  page: (url: string, signal: AbortSignal) => Promise<string>;
};

const TOOLS = [
  {
    name: "web_search",
    description: "Search the web. Returns the title, address and a snippet of the top results.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "fetch_page",
    description: "Read the text of one web page.",
    input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
];

const deskTools: LocalWriterTools = {
  search: async (query, signal) =>
    (await import("./search-web.ts")).searchWithFallback(query, undefined, undefined, undefined, signal),
  page: async (url, signal) => {
    try {
      return (await (await import("./fetch-url.ts")).fetchSourceText(url, signal)).text;
    } catch (error) {
      // An agenda or a packet is a PDF, which that reader refuses. Ingest reads it.
      if (!/^Unsupported content type: .*(?:pdf|octet-stream)/i.test(error instanceof Error ? error.message : "")) throw error;
      const { ingestUrl } = await import("./ingest.ts");
      return (await ingestUrl(url)).text;
    }
  },
};

/** One spelling for a web address, so a trailing slash is not another page. */
function sameUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    return url.href.replace(/\/$/, "");
  } catch {
    return raw.trim();
  }
}

/**
 * One streamed `/v1/messages` call. Streamed because a local model can think for
 * minutes, and node:http because the built-in fetch gives up on a silent server
 * after five. No `thinking` field is sent: the model keeps its own default.
 */
function ask(input: {
  baseUrl: string; apiKey?: string; model: string; messages: Message[]; tools?: unknown;
  contextTokens: number; signal: AbortSignal;
}): Promise<Reply> {
  const target = new URL(`${input.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1/messages`);
  const body = JSON.stringify({
    model: input.model,
    // The pages and the answer share one window.
    max_tokens: Math.min(MAX_TOKENS, Math.floor(input.contextTokens * (1 - WINDOW_SHARE))),
    stream: true,
    system: "You are a careful local news researcher.",
    messages: input.messages,
    ...(input.tools ? { tools: input.tools } : {}),
  });
  return new Promise((resolve, reject) => {
    const request = (target.protocol === "https:" ? https : http).request(target, {
      method: "POST",
      signal: input.signal,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        "anthropic-version": "2023-06-01",
        authorization: `Bearer ${input.apiKey || "not-needed"}`,
      },
    }, (response) => {
      let buffer = "";
      let raw = "";
      let ended = false;
      let failure = "";
      const reply: Reply = { content: [], inputTokens: 0 };
      const json: string[] = [];
      const read = (line: string) => {
        if (!line.startsWith("data:")) return;
        let event: any;
        try { event = JSON.parse(line.slice(5)); } catch { return; }
        if (event.type === "message_start") {
          const usage = event.message?.usage ?? {};
          reply.model = event.message?.model;
          reply.inputTokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        } else if (event.type === "content_block_start") {
          reply.content[event.index] = { ...event.content_block };
          json[event.index] = "";
        } else if (event.type === "content_block_delta") {
          const block = reply.content[event.index];
          const delta = event.delta ?? {};
          if (!block) return;
          if (delta.type === "text_delta") block.text = String(block.text ?? "") + delta.text;
          if (delta.type === "thinking_delta") block.thinking = String(block.thinking ?? "") + delta.thinking;
          if (delta.type === "signature_delta") block.signature = String(block.signature ?? "") + delta.signature;
          if (delta.type === "input_json_delta") json[event.index] += delta.partial_json;
        } else if (event.type === "message_delta") {
          const usage = event.usage ?? {};
          reply.inputTokens = Math.max(
            reply.inputTokens, (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
          );
        } else if (event.type === "message_stop") ended = true;
        else if (event.type === "error") failure = String(event.error?.message ?? "error");
      };
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        if (response.statusCode !== 200) { raw = (raw + chunk).slice(0, 400); return; }
        buffer += chunk;
        let at = buffer.indexOf("\n");
        while (at !== -1) {
          read(buffer.slice(0, at).trim());
          buffer = buffer.slice(at + 1);
          at = buffer.indexOf("\n");
        }
      });
      response.on("error", reject);
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error(`the model's server answered ${response.statusCode}: ${raw}`));
        if (failure || !ended) return reject(new Error(failure || "the model's server stopped before the answer was finished"));
        reply.content.forEach((block, index) => {
          if (block.type !== "tool_use") return;
          try { block.input = JSON.parse(json[index] || "{}"); } catch { block.input = {}; }
        });
        // After the inputs are read: a skipped index must not move them.
        reply.content = reply.content.filter(Boolean);
        resolve(reply);
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

const textOf = (reply: Reply) =>
  reply.content.filter((block) => block.type === "text").map((block) => String(block.text ?? "")).join("").trim();

type Memo = {
  facts: Array<{ fact: string; source_url: string; quote: string }>;
  questions: string[];
  headline: string;
  dek: string;
  body: string;
};

/** The JSON the assignment asks for, or null when the answer does not hold a story. */
export function parseLocalMemo(text: string): Memo | null {
  try {
    const parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as any;
    const said = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const memo: Memo = {
      facts: (Array.isArray(parsed.facts) ? parsed.facts : [])
        .map((item: any) => ({ fact: said(item?.fact), source_url: said(item?.source_url), quote: said(item?.quote) }))
        .filter((item: { fact: string }) => item.fact),
      questions: (Array.isArray(parsed.open_questions) ? parsed.open_questions : []).map(said).filter(Boolean),
      headline: said(parsed.story?.headline),
      dek: said(parsed.story?.dek),
      body: said(parsed.story?.body),
    };
    return memo.headline && memo.body ? memo : null;
  } catch {
    return null;
  }
}

export function localNewsPrompt(input: { today: string; lead: string; suppliedOnly: boolean }): string {
  return `# Local news research task

Today is ${input.today}. This is the desk's lead:

${input.lead}

**Task.** You are a local news researcher. Find what a reader needs: what happened and when, who is behind it and why, what it costs, what it means for local readers, and what comes next. If the editor's notes ask for something, do it.

${input.suppliedOnly
    ? "The editor chose supplied material only. Read the source URLs above with `fetch_page`. Do not search, and open no other page. Say in `open_questions` what the material does not show."
    : "Use `web_search` and `fetch_page`. Read the source URLs above first."} Only report a fact if a page you fetched supports it.

**Output.** Reply with ONLY a JSON object, no prose and no code fence:

{
  "facts": [ { "fact": string, "source_url": string, "quote": string } ],
  "open_questions": [ string ],
  "story": { "headline": string, "dek": string, "body": string }
}

\`quote\` must be text that appears on the page at \`source_url\`.

**Story.** Also write the news story for local readers in \`story\`: a plain, factual headline, a one-sentence \`dek\`, and a body of 250 to 450 words in AP style, with a blank line between paragraphs. Use only facts that are in your \`facts\` list, and attribute them. Write every sentence in your own words: do not repeat a sentence or a long phrase from a page unless it is a quotation in quotation marks. If a date has already passed, say what happened, not what was expected. Do not name this newsroom's own earlier stories as the source of a fact; use the original source. No opinion, no guessing, and do not mention AI, models or this task in the story.`;
}

function rewordPrompt(body: string, passages: string[]): string {
  return `Below is a news story. Some passages use the same words, in the same order, as the pages it came from. Reword each listed passage in plain words of your own: change the sentence structure, not only single words. Keep every fact, name, number, date and attribution the same. Do not add facts. Do not change text inside quotation marks. Leave all other sentences as they are.

Passages to reword:
${passages.map((passage, index) => `${index + 1}. ${passage}`).join("\n")}

Reply with the full story between <story> and </story>, with the same paragraphs in the same order and a blank line between them.

<story>
${body}
</story>`;
}

export async function runLocalNewsWriter(input: {
  sql: Sql;
  newsroomId: number;
  jobId: number | string;
  lead: {
    id: number | string; headline: string; why: string | null; topic: string | null;
    sourceUrls: string[]; evidence: string | null; notesJson: string | null;
  };
  model: string;
  baseUrl: string;
  apiKey?: string;
  contextTokens: number;
  researchScope?: string | null;
  onStage?: (text: string) => void;
  onServedModel?: (model: string) => void;
  tools?: LocalWriterTools;
  limitMs?: number;
}): Promise<MeetingSkillWriterResult> {
  const startedAt = Date.now();
  const tools = input.tools ?? deskTools;
  const suppliedOnly = input.researchScope === "supplied";
  const signal = withJobSignal(AbortSignal.timeout(input.limitMs ?? LIMIT_MS));
  const counts: Record<string, number> = {};
  const pages: string[] = [];
  const opened: string[] = [];
  let workDir: string | undefined;
  try {
    const root = await meetingRunRoot(input.sql, input.newsroomId, process.env);
    workDir = join(root, "news-runs", `newsroom-${input.newsroomId}`, `job-${input.jobId}`);
    mkdirSync(workDir, { recursive: true });
    const folder = workDir;
    const prompt = localNewsPrompt({
      suppliedOnly,
      today: new Date().toLocaleDateString("en-US", {
        weekday: "long", year: "numeric", month: "short", day: "numeric", timeZone: "America/Denver",
      }),
      lead: newsLeadFile({
        ...input.lead, why: input.lead.why ?? "", topic: input.lead.topic ?? "", evidence: input.lead.evidence ?? "",
      }),
    });
    writeFileSync(join(folder, "PROMPT.md"), prompt, "utf8");

    const call = async (messages: Message[], withTools: boolean) => {
      const reply = await ask({ ...input, messages, tools: withTools ? TOOLS : undefined, signal });
      if (reply.model) input.onServedModel?.(reply.model);
      return reply;
    };
    const runTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
      counts[name] = (counts[name] ?? 0) + 1;
      if (counts[name]! > CALLS_PER_TOOL) return "The budget for this tool is spent. Write the answer now.";
      const limit = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
      try {
        if (name === "web_search") {
          if (suppliedOnly) return "The editor chose supplied material only. Do not search.";
          input.onStage?.(`Search: ${String(args.query ?? "").slice(0, 100)}`);
          return JSON.stringify(await withinDeadline(limit, () => tools.search(String(args.query ?? ""), limit))).slice(0, PAGE_CHARS);
        }
        if (name === "fetch_page") {
          const url = String(args.url ?? "");
          if (suppliedOnly && !input.lead.sourceUrls.some((own) => sameUrl(own) === sameUrl(url))) return "The editor chose supplied material only. Do not open this page.";
          input.onStage?.(`Read ${url.slice(0, 110)}`);
          const text = (await withinDeadline(limit, () => tools.page(url, limit))).slice(0, PAGE_CHARS);
          pages.push(text);
          opened.push(url);
          writeFileSync(join(folder, `page-${pages.length}.txt`), `${url}\n\n${text}`, "utf8");
          return text;
        }
        return `Unknown tool: ${name}`;
      } catch (error) {
        signal.throwIfAborted();
        return `error: ${error instanceof Error ? error.message : String(error)}`;
      }
    };

    const messages: Message[] = [{ role: "user", content: prompt }];
    let memo: Memo | null = null;
    let askedAgain = false;
    while (!memo) {
      const reply = await call(messages, true);
      messages.push({
        role: "assistant",
        content: reply.content.length ? reply.content : [{ type: "text", text: "(no answer)" }],
      });
      const uses = reply.content.filter((block) => block.type === "tool_use");
      if (uses.length) {
        // About three characters to a token; a server that reports no usage is estimated the same way.
        let used = reply.inputTokens
          ? reply.inputTokens + JSON.stringify(reply.content).length / 3
          : JSON.stringify(messages).length / 3;
        // One at a time: the pages keep the order the model asked for them in.
        const results: Block[] = [];
        for (const use of uses) {
          const content = used + PAGE_CHARS / 3 > input.contextTokens * WINDOW_SHARE
            ? "There is no room for more pages. Write the answer now."
            : await runTool(String(use.name), (use.input ?? {}) as Record<string, unknown>);
          used += content.length / 3;
          results.push({ type: "tool_result", tool_use_id: use.id, content });
        }
        messages.push({ role: "user", content: results });
        // A model that keeps asking after both budgets are spent will not stop by itself.
        if (messages.length > 120) return { ok: false, error: "The writer kept reading and never wrote the story.", workDir };
        continue;
      }
      const answer = textOf(reply);
      writeFileSync(join(folder, "answer.json"), answer, "utf8");
      memo = parseLocalMemo(answer);
      if (memo) break;
      if (askedAgain) return { ok: false, error: "The writer finished without a story.", workDir };
      askedAgain = true;
      messages.push({ role: "user", content: "Reply with ONLY the JSON object the task describes, with the story in it." });
    }
    if (!pages.length) return { ok: false, error: "The writer wrote a story without reading a page.", workDir };

    let body = paragraphsOf(memo.body).join("\n\n");
    const written = paragraphsOf(body);
    let copied = repeatedPassages(body, pages);
    for (let pass = 0; pass < 2 && copied.passages.length; pass += 1) {
      input.onStage?.("Rewording passages that match a source");
      let next = "";
      try {
        next = textOf(await call([{ role: "user", content: rewordPrompt(body, copied.passages) }], false));
      } catch (error) {
        console.error(`[local-writer] job ${input.jobId}: the rewording stopped`, error);
        break;
      }
      body = mergeRewording(body, next, pages);
      copied = repeatedPassages(body, pages);
    }

    const flat = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const read = flat(pages.join("\n"));
    const onPage = (quote: string) => read.includes(flat(quote));
    const looseQuotes = quotationsIn(body).filter((quote) => quote.length >= 12 && !onPage(quote));
    // Only a page the writer opened is called a source: these links become the draft's sources.
    const wasOpened = new Set(opened.map(sameUrl));
    const unopened = memo.facts.filter((item) => !wasOpened.has(sameUrl(item.source_url)));
    if (unopened.length === memo.facts.length) {
      return { ok: false, error: "The writer named no page it had opened as a source.", workDir };
    }
    const checks = [
      ...(copied.passages.length
        ? [`These words still match a source page: "${[...copied.passages].sort((a, b) => b.length - a.length)[0]}"`]
        : []),
      ...(unopened.length
        ? [`${unopened.length === 1 ? "One fact names" : `${unopened.length} facts name`} a page the writer did not open. The first: ${unopened[0]!.fact}`]
        : []),
      ...looseQuotes.slice(0, 2).map((quote) => `This quotation was not found on a page the writer read: "${quote}"`),
    ].slice(0, 3);
    // The desk reads every link in the claims block as a source, so only the
    // opened page's own address may stand there as one.
    const unlinked = (text: string) => text.replace(/https?:\/\//gi, "");
    const link = (url: string) => url.replace(/\(/g, "%28").replace(/\)/g, "%29");
    const reworded = paragraphsOf(body)
      .flatMap((after, index) => (after === written[index] ? [] : [`Before: ${written[index]}`, `After: ${after}`, ""]));
    const claims = [
      "CLAIMS AND SOURCES",
      ...memo.facts.map((item, index) => [
        `${index + 1}. ${unlinked(item.fact)} (${unopened.includes(item) ? "the writer did not open the page it named" : link(item.source_url)})`,
        ...(item.quote ? [`   "${unlinked(item.quote)}"${onPage(item.quote) ? "" : " (these words were not found on a page the writer read)"}`] : []),
      ].join("\n")),
    ].join("\n");
    const editorFile = [
      EDITOR_FILE_MARKER,
      ...(memo.questions.length ? ["", "OPEN QUESTIONS", ...memo.questions.map((question) => `- ${question}`)] : []),
      ...(reworded.length ? ["", "PARAGRAPHS THE COPY CHECK CHANGED", ...reworded] : []),
      "", claims,
    ].join("\n");
    writeFileSync(
      join(folder, "story.txt"),
      [memo.headline, "", memo.dek, "", body, "", claims, "", editorFile].join("\n"),
      "utf8",
    );
    return {
      ok: true,
      headline: memo.headline,
      dek: memo.dek,
      body,
      claims,
      editorFile,
      checks,
      skillVersion: SETUP_VERSION,
      workDir,
      durationMs: Date.now() - startedAt,
      runNotes: `# Records opened\n${opened.map((url) => `- ${url}`).join("\n")}`,
      ...(Object.keys(counts).length ? { toolExecutions: counts } : {}),
    };
  } catch (error) {
    throwIfJobAborted();
    return {
      ok: false,
      error: signal.aborted
        ? `The writer timed out after ${Math.round((input.limitMs ?? LIMIT_MS) / 60_000)} minutes`
        : `The writer failed: ${error instanceof Error ? error.message : String(error)}`,
      workDir,
    };
  }
}
