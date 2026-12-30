import { createServerOnlyFn } from "@tanstack/react-start";
import { parseHTML } from "linkedom";
import { looksLikeSoft404, type FetchOutcome } from "./fetch-outcome.ts";
import { assertPublicHttpUrl, fetchPublicHttp, fetchPublicHttpTracked } from "./fetch-url.ts";
import { htmlToPlainText } from "./html-text.ts";
import { extractArticleText, extractSiteNotices } from "./article-extract.ts";
import { storableText } from "./storable-text.ts";
import { needsRenderedFetch } from "./render-detect.ts";
import { ingestYoutube, isYoutubeUrl, type YoutubeIngest } from "./youtube.ts";
import { ingestPrimeGov, PrimeGovPortalError } from "./primegov.ts";
import { FetchResponseRefusal, limitFor, readBodyCapped, refusedPageHtml } from "./body-limit.ts";
import { mustNotRetryImmediately, retryAfterFromHeaders } from "./fetch-politeness.ts";
import { HostGate, type FetchSchedule } from "./host-gate.ts";
import type { RenderedPage } from "./render-fetch.ts";
import { libreOfficeKindForMime, libreOfficeKindForName } from "./story-document-text.ts";
import {
  BLOCKED_AFTER_RENDER_MESSAGE,
  isPrivatePage,
  looksLikeBotWall,
  publicPageRoutes,
} from "./refusal-routes.ts";
import { characterLength, pdfTextPreview } from "./pdf-read.ts";
import { readPageDates, type PageDates } from "./page-date.ts";

/** Archive cap. Planner context is sliced at retrieval, never here. */
export const ARCHIVE_TEXT_CAP = 2_000_000;
export const CHUNK_SIZE = 2000;
export const PLANNER_TEXT_CAP = 1800;
/** D182: enough of a page's full text to find a city named in its furniture. */
export const RAW_TEXT_CAP = 200_000;

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

/**
 * One retry, for one bad moment -- and never for a refusal that was aimed at
 * us.
 *
 * The 400 ms second attempt is right for a timeout or a 500: the host was
 * having a bad moment and a single extra ask is not an imposition. It is wrong
 * for a 429, where the site has explicitly told us to slow down, and for a
 * 401/403, where the answer is not going to change in 400 ms -- in both cases
 * the retry is a second entry in their log against us and it buys nothing.
 * Those now fall straight through to the caller, which records the wait or the
 * block instead of hammering (see `fetch-politeness.ts`).
 *
 * The same applies to ANY status that arrived with a usable `Retry-After` --
 * a 503 among them. A server that named a wait has told us when to come back,
 * and a second ask 400 ms later both contradicts it and, when it succeeds,
 * throws away the exception that carried the delay, so the wait never reaches
 * the row.
 */
export async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/not fetchable|Invalid URL|Only http/i.test(msg)) throw err;
    if (err instanceof BlockedAfterRenderError) throw err;
    if (err instanceof IngestFetchError && err.fallbackAttempted) throw err;
    if (err instanceof IngestFetchError && mustNotRetryImmediately(err.status, err.retryAfterMs))
      throw err;
    await new Promise((r) => setTimeout(r, 400));
    return fn();
  }
}

/**
 * Decode one PDF literal string's escapes.
 *
 * Single pass, deliberately. Chained `.replace()` calls re-scan text they have
 * already produced, so `\\n` (an escaped backslash followed by the letter n)
 * was consumed by the `\n` rule and became a newline — `C:\\newdocs` came out
 * as `C:` + newline + `ewdocs` and went to the model as evidence that way.
 * Matching each backslash-escape exactly once removes the ordering question.
 */
export function decodePdfString(raw: string): string {
  return raw.replace(/\\(\d{1,3}|[\s\S])/g, (_, esc: string) => {
    if (/^\d{1,3}$/.test(esc)) return String.fromCharCode(parseInt(esc, 8) & 0xff);
    switch (esc) {
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "\n":
      case "\r":
        return ""; // line continuation inside a literal string
      default:
        // Covers \( \) \\ and, per spec, any other escaped char is itself.
        return esc;
    }
  });
}

/** Best-effort text from a PDF without a native parser. Civic packets are often uncompressed. */
export function extractPdfText(buf: Uint8Array): string {
  const latin = new TextDecoder("latin1").decode(buf);
  const chunks: string[] = [];
  const tj = /\((?:\\.|[^\\)]){2,}\)(?:\s*Tj|\s*TJ)/g;
  let m: RegExpExecArray | null;
  while ((m = tj.exec(latin))) {
    const inner = m[0].slice(1, m[0].lastIndexOf(")"));
    chunks.push(decodePdfString(inner));
  }
  const hex = /<([0-9A-Fa-f]{4,})>\s*Tj/g;
  while ((m = hex.exec(latin))) {
    const hexStr = m[1]!;
    if (hexStr.length % 2) continue;
    const bytes = hexStr.match(/.{2}/g)!.map((h) => parseInt(h, 16));
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      const chars: string[] = [];
      for (let i = 2; i + 1 < bytes.length; i += 2) {
        chars.push(String.fromCharCode((bytes[i]! << 8) + bytes[i + 1]!));
      }
      chunks.push(chars.join(""));
    }
  }
  return chunks.join(" ").replace(/\s+/g, " ").trim().slice(0, ARCHIVE_TEXT_CAP);
}

export type PdfPage = {
  /** Null when extraction cannot associate this text with an actual PDF page. */
  page: number | null;
  /** Extraction sequence, not PDF page order. Used for embedded-image OCR. */
  imageIndex?: number;
  /** Original line/layout structure where available; `text` stays flattened for legacy readers. */
  layoutText?: string;
  text: string;
  confidence?: number;
};
export type PdfExtract = {
  text: string;
  /** Full extracted text length before the archive storage cap. */
  totalCharacters: number;
  method: "unpdf" | "tj-regex" | "ocr" | "none";
  needsOcr: boolean;
  pages: PdfPage[];
  /** Who read the scan, when `method === "ocr"`: "Claude", "Codex", or a local model id. */
  ocrProvider?: string;
  ocrPagesRead?: number;
  ocrPagesTotal?: number;
  /** OCR returned usable text but did not complete every PDF page. */
  ocrIncompleteReason?: string;
  /** Set when `needsOcr` is true and OCR was attempted (or refused) — the honest reason why. */
  needsOcrReason?: string;
};

/**
 * The editor's model choice and per-run identifiers, passed down to a scanned
 * PDF's OCR pass so it honours the same picker the rest of the desk does
 * (see docs/setup.md's per-run picker). `provider` is a `PickerProviderId`
 * (./provider-registry.ts) or "auto"/undefined for the same Automatic ladder
 * every other AI call falls back to. Left undefined by every caller that has
 * not been taught to pass a newsroom's actual pick — Automatic still reads
 * every scan, it just cannot yet honour a *chosen* provider from here.
 */
export type OcrOptions = {
  provider?: string;
  reasoningEffort?: import("./provider-registry.ts").ModelEffort | null;
  onProviderSwitch?: (receipt: {
    transport: "anthropic" | "codex" | "claude-code" | "openai" | "local";
    model: string;
    reason: import("./automatic-failover.ts").AutomaticFailoverReason;
  }) => Promise<void>;
  /** Editor-requested inclusive PDF pages. Omitted keeps the ordinary first-12 read. */
  pageRange?: { start: number; end: number };
  newsroomId?: string;
  jobLabel?: string;
  localModel?: { baseUrl: string; id: string } | null;
  /** Immutable batch/scheduled transport. Bypasses API-key and Automatic selection. */
  forcedPlan?:
    | { kind: "claude-code" | "codex"; model: string }
    | { kind: "local"; baseUrl: string; model: string };
  /** Test seam containing only plans already verified as vision-capable. */
  visionFallbackPlans?: Array<
    | { kind: "claude-code" | "codex"; model: string }
    | { kind: "local"; baseUrl: string; model: string }
  >;
  beforeModelCall?: () => Promise<void>;
  /** Internal cooperative deadline shared by a durable multi-batch OCR job. */
  startedAt?: number;
  /** Deterministic clock for deadline tests. Production always uses Date.now. */
  now?: () => number;
  /** Maximum actual transcription attempts for this OCR call, including fallbacks. */
  maxModelCalls?: number;
  /** Test-only seam for proving newsroom-scoped custom OCR resolution. */
  resolveCustom?: (
    newsroomId: number,
    id: string,
  ) => Promise<{ baseUrl: string; apiKey: string | null; modelId: string }>;
  /**
   * Test-only per-transport override (mirrors ai.ts's `GrokChatAdapters`),
   * keyed by the transport kind ("anthropic" | "codex" | "claude-code" |
   * "local"). Typed loosely here so this module never has to import
   * provider-registry.ts's `ProviderKind` just for a test seam — see
   * ocr.ts's `OcrAdapters` for the real, narrower type real callers use.
   */
  adapters?: Partial<
    Record<
      string,
      (
        image: { bytes: Uint8Array; mime: "image/jpeg" | "image/png" },
        timeoutMs: number,
        selected?: {
          transport: "anthropic" | "codex" | "claude-code" | "openai" | "local";
          model: string;
        },
      ) => Promise<string>
    >
  >;
};

export type IngestOptions = OcrOptions & {
  /** A caller may accept bounded raw HTML without a rendered-page fallback. */
  acceptRawHtml?: (html: string) => boolean;
  /** False for mechanical readers such as reporting-line Pull, which must never spend model tokens. */
  allowModelOcr?: boolean;
};
export type OcrResult = {
  text: string;
  pages: PdfPage[];
  /** Set when OCR actually read at least one page. */
  provider?: string;
  pagesRead?: number;
  pagesTotal?: number;
  /** Actual page-transcription attempts, including technical fallbacks. */
  modelCalls?: number;
  /** Set when OCR could not run at all — the honest, editor-facing reason. */
  reason?: string;
};
export type OcrImpl = (buf: Uint8Array, opts?: OcrOptions) => Promise<OcrResult>;

let ocrImpl: OcrImpl | null = null;
export function setOcrImpl(impl: OcrImpl | null) {
  ocrImpl = impl;
}
export function getOcrImpl() {
  return ocrImpl;
}

async function loadDefaultOcr(): Promise<OcrImpl | null> {
  if (ocrImpl) return ocrImpl;
  try {
    const mod = (await import("./ocr.ts")) as { productionOcr: OcrImpl };
    ocrImpl = mod.productionOcr;
    return ocrImpl;
  } catch {
    return null;
  }
}

export async function extractPdfBetter(
  buf: Uint8Array,
  impl: OcrImpl | undefined | null = undefined,
  opts?: OcrOptions,
): Promise<PdfExtract> {
  const ocr = impl === undefined ? (ocrImpl ?? (await loadDefaultOcr())) : impl;
  try {
    // Parsed in a worker thread (Dec 10 2026): a big PDF on the main thread
    // stopped pages answering after a restart. The helper copies the bytes
    // before transfer, so `buf` survives for the regex/OCR fallback and the
    // captured raw-byte receipt.
    //
    // Imported here, not at the top of the file: this module is reachable from
    // client code (`dark.ts` is in the browser bundle), and `pdf-text.ts`
    // imports `node:fs`, which Vite externalizes and which throws on any
    // access in the browser. A dynamic import keeps it on the server path,
    // like `ocr.ts` above.
    const { extractPdfTextOffThread } = await import("./pdf-text.ts");
    const rawText = await extractPdfTextOffThread(buf, { mergePages: false });
    const pagesRaw = Array.isArray(rawText) ? rawText : [String(rawText ?? "")];
    const pages: PdfPage[] = pagesRaw.map((t, i) => {
      const layoutText = String(t ?? "").trim();
      return {
        page: i + 1,
        layoutText,
        text: layoutText.replace(/\s+/g, " ").trim(),
      };
    });
    const text = pages
      .map((p) => p.text)
      .filter(Boolean)
      .join("\n\n")
      .trim();
    if (text.length >= 40) {
      return { text: text.slice(0, ARCHIVE_TEXT_CAP), totalCharacters: characterLength(text), method: "unpdf", needsOcr: false, pages };
    }
  } catch {
    /* fall through to regex */
  }
  const fallback = extractPdfText(buf);
  if (fallback.length >= 40) {
    return {
      text: fallback.slice(0, ARCHIVE_TEXT_CAP),
      totalCharacters: characterLength(fallback),
      method: "tj-regex",
      needsOcr: false,
      pages: [{ page: null, text: fallback.slice(0, ARCHIVE_TEXT_CAP) }],
    };
  }
  if (ocr) {
    try {
      const ocrResult = await ocr(buf, opts);
      if (ocrResult.text.trim().length >= 40) {
        return {
          text: ocrResult.text.slice(0, ARCHIVE_TEXT_CAP),
          totalCharacters: characterLength(ocrResult.text),
          method: "ocr",
          needsOcr: false,
          pages: ocrResult.pages.length
            ? ocrResult.pages
            : [{ page: null, text: ocrResult.text.slice(0, ARCHIVE_TEXT_CAP) }],
          ocrProvider: ocrResult.provider,
          ocrPagesRead: ocrResult.pagesRead,
          ocrPagesTotal: ocrResult.pagesTotal,
          ocrIncompleteReason: ocrResult.reason,
        };
      }
      return {
        text: fallback,
        totalCharacters: characterLength(fallback),
        method: "none",
        needsOcr: true,
        pages: [],
        needsOcrReason: ocrResult.reason,
      };
    } catch {
      /* OCR failed — still report needs-ocr */
    }
  }
  return { text: fallback, totalCharacters: characterLength(fallback), method: "none", needsOcr: true, pages: [] };
}

/**
 * `IngestDocument.extractionMethod` for a scanned page read by OCR, in a
 * form that survives the plain-text `extraction_method` DB column
 * unchanged (see investigate.ts) and still says who read it and how much.
 */
export function encodeOcrExtractionMethod(
  provider: string | undefined,
  pagesRead: number | undefined,
  pagesTotal: number | undefined,
): string {
  return `ocr:${provider ?? "unknown"}:${pagesRead ?? 0}/${pagesTotal ?? 0}`;
}

/** A page-aware OCR record; legacy `ocr:` values remain extracted-image records. */
export function encodeOcrPageExtractionMethod(
  provider: string | undefined,
  pagesRead: number | undefined,
  pagesTotal: number | undefined,
  incompleteReason?: string,
): string {
  return `ocr-pages${incompleteReason ? "-partial" : ""}:${provider ?? "unknown"}:${pagesRead ?? 0}/${pagesTotal ?? 0}`;
}

/**
 * The editor-facing sentence for a stored `extraction_method` value. Lives
 * in extraction-label.ts (a dependency-free module, unlike this one) so
 * browser route components can import it directly; re-exported here so
 * every existing `from "./ingest.ts"` import keeps working unchanged.
 */
export { describeExtractionMethod } from "./extraction-label.ts";

export type TextChunk = {
  index: number;
  excerpt: string;
  locator: string;
  page_number: number | null;
  section: string;
};

export function chunkText(text: string, size = CHUNK_SIZE): TextChunk[] {
  const out: TextChunk[] = [];
  if (!text) return out;
  for (let i = 0, idx = 0; i < text.length; i += size, idx += 1) {
    const excerpt = text.slice(i, i + size);
    out.push({
      index: idx,
      excerpt,
      locator: `char:${i}-${i + excerpt.length}`,
      page_number: null,
      section: "",
    });
  }
  return out;
}

export function chunksFromEvidence(text: string, pages?: PdfPage[]): TextChunk[] {
  if (pages && pages.some((p) => p.text.trim())) {
    const out: TextChunk[] = [];
    let idx = 0;
    for (const p of pages) {
      const body = p.text.trim();
      if (!body) continue;
      const locator =
        p.imageIndex != null
          ? `image:${p.imageIndex}`
          : p.page != null
            ? `page:${p.page}`
            : "extracted-text";
      const pageNumber = p.imageIndex != null ? null : p.page;
      if (body.length <= CHUNK_SIZE) {
        out.push({
          index: idx++,
          excerpt: body,
          locator,
          page_number: pageNumber,
          section: "",
        });
      } else {
        for (const c of chunkText(body)) {
          out.push({
            ...c,
            index: idx++,
            page_number: pageNumber,
            locator: `${locator}:${c.locator}`,
          });
        }
      }
    }
    return out;
  }
  return chunkText(text);
}

export function parseRssItems(xml: string): { title: string; link: string; summary: string }[] {
  const items: { title: string; link: string; summary: string }[] = [];
  const blocks = xml.split(/<item[\s>]/i).slice(1);
  const entries = blocks.length ? blocks : xml.split(/<entry[\s>]/i).slice(1);
  for (const block of entries.slice(0, 8)) {
    const title = (block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")
      .replace(/<!\[CDATA\[|\]\]>/g, "")
      .replace(/<[^>]+>/g, "")
      .trim();
    const link =
      block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ??
      block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]?.trim() ??
      "";
    const summary = (
      block.match(
        /<(?:description|summary|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i,
      )?.[1] ?? ""
    )
      .replace(/<!\[CDATA\[|\]\]>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 800);
    if (title || link) items.push({ title, link, summary });
  }
  return items;
}

const DOC_HREF =
  /\.pdf(?:$|[?#])|agenda|minutes|packet|staff.?report|ordinance|resolution|budget|attachment/i;
const FEED_HREF = /(?:\/feed\/?|\/rss\/?|\/atom\/?|\/atom\.xml|\.rss|\/feed\.xml|\/rss\.xml)$/i;

/**
 * Link discovery should read the page's news, not its menus. Strip structural
 * navigation before searching, but keep the original when the remaining page
 * has no links (some small sites put their whole listing in a header).
 */
export function stripNavigationBlocks(html: string): string {
  const { document } = parseHTML(html);
  for (const el of Array.from(document.querySelectorAll("nav, aside"))) el.remove();
  // A story headline often lives in `<article><header>...`; that header is
  // article metadata, not site navigation. Only strip headers/footers outside
  // an article boundary.
  for (const el of Array.from(document.querySelectorAll("header, footer"))) {
    if (!el.closest("article")) el.remove();
  }
  for (const el of Array.from(document.querySelectorAll("[role]"))) {
    if (el.getAttribute("role")?.trim().toLowerCase() === "navigation") el.remove();
  }
  const stripped = document.toString();
  return /<a\s[^>]*href\s*=/i.test(stripped) ? stripped : html;
}

function isFeedUrl(url: string): boolean {
  try {
    return FEED_HREF.test(new URL(url).pathname.replace(/\/+$/, "/"));
  } catch {
    return false;
  }
}

function isDocumentUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      DOC_HREF.test(parsed.pathname + parsed.search) ||
      parsed.pathname.toLowerCase().endsWith(".pdf")
    );
  } catch {
    return false;
  }
}

function dateKeyForPath(pathname: string): number | null {
  const match =
    pathname.match(/(?:^|\/)(\d{4})\/(\d{2})\/(\d{2})(?=\/|$)/) ??
    pathname.match(/(?:^|\/)(\d{4})-(\d{2})-(\d{2})(?=\/|$)/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return year * 10000 + month * 100 + day;
}

function uniqueUrls(urls: string[]): string[] {
  return [...new Set(urls)];
}

export function discoverFeedLinks(html: string, base: URL): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = m[1]!;
    if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("javascript:"))
      continue;
    try {
      const abs = new URL(href, base);
      if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
      if (!isFeedUrl(abs.toString())) continue;
      const key = abs.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    } catch {
      /* skip */
    }
    if (out.length >= 10) break;
  }
  return out;
}

export function discoverDocLinks(html: string, base: URL): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  const searchHtml = stripNavigationBlocks(html);
  let m: RegExpExecArray | null;
  while ((m = re.exec(searchHtml))) {
    const href = m[1]!;
    if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("javascript:"))
      continue;
    try {
      const abs = new URL(href, base);
      if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
      if (!isDocumentUrl(abs.toString())) continue;
      const key = abs.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    } catch {
      /* skip */
    }
  }
  return out;
}

export function looksLikeArticlePath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return false;
  if (
    /^\/(local-news|local|news|newsroom|stories|latest|section|category|tag|topics?)(\/)?$/i.test(
      path,
    )
  ) {
    return false;
  }
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const last = parts[parts.length - 1] ?? "";
  if (last.length < 12) return false;
  return /[-_]/.test(last) || /\d{4}/.test(path) || last.length >= 24;
}

/**
 * Same-host article links on a listing page, each with the words the page
 * printed for it (the anchor text, tags stripped). The URL alone is enough to
 * follow a link; the title is what lets filing recognise which story on a
 * front page a lead is about (`storyUrlForListSource`, ./lead-source-page.ts).
 */
export function discoverStoryLinkEntries(
  html: string,
  base: URL,
): { url: string; title: string }[] {
  const out: { url: string; title: string }[] = [];
  const seen = new Set<string>();
  const re = /<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const searchHtml = stripNavigationBlocks(html);
  let m: RegExpExecArray | null;
  while ((m = re.exec(searchHtml))) {
    const href = m[1]!;
    if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("javascript:"))
      continue;
    try {
      const abs = new URL(href, base);
      if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
      if (abs.hostname.replace(/^www\./i, "") !== base.hostname.replace(/^www\./i, "")) continue;
      if (!looksLikeArticlePath(abs.pathname)) continue;
      const key = `${abs.origin}${abs.pathname}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = m[2]!
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300);
      out.push({ url: abs.toString(), title });
    } catch {
      /* skip */
    }
  }
  return out;
}

/** Same-host article URLs on a listing page — not PDFs, not section indexes. */
export function discoverStoryLinks(html: string, base: URL): string[] {
  return discoverStoryLinkEntries(html, base).map((entry) => entry.url);
}

export type PageExtraCandidates = {
  feeds?: string[];
  stories?: string[];
  documents?: string[];
};

/** Priority order for the bounded set of links opened after a page read. */
export function rankPageExtras({
  feeds = [],
  stories = [],
  documents = [],
}: PageExtraCandidates): string[] {
  const feedUrls = uniqueUrls(feeds);
  const documentUrls = uniqueUrls(documents).filter((url) => !feedUrls.includes(url));
  const storyUrls = uniqueUrls(stories).filter(
    (url) => !feedUrls.includes(url) && !documentUrls.includes(url),
  );
  const datedStories = storyUrls
    .map((url, index) => ({ url, index, date: dateKeyForPath(new URL(url).pathname) }))
    .filter((entry): entry is { url: string; index: number; date: number } => entry.date !== null)
    .sort((a, b) => b.date - a.date || a.index - b.index);
  const otherStories = storyUrls.filter((url) => dateKeyForPath(new URL(url).pathname) === null);
  return uniqueUrls([
    ...feedUrls,
    ...datedStories.map((entry) => entry.url),
    ...documentUrls,
    ...otherStories,
  ]).slice(0, 16);
}

export function mergePageExtras(html: string, base: URL, into: string[] = []): string[] {
  const priorFeeds = into.filter(isFeedUrl);
  const priorDocuments = into.filter((url) => !isFeedUrl(url) && isDocumentUrl(url));
  const priorStories = into.filter((url) => !isFeedUrl(url) && !isDocumentUrl(url));
  const ranked = rankPageExtras({
    feeds: [...priorFeeds, ...discoverFeedLinks(html, base)],
    stories: [...priorStories, ...discoverStoryLinks(html, base)],
    documents: [...priorDocuments, ...discoverDocLinks(html, base)],
  });
  into.splice(0, into.length, ...ranked);
  return into;
}

async function ingestYoutubeIfNeeded(url: URL): Promise<YoutubeIngest | null> {
  if (!isYoutubeUrl(url)) return null;
  return ingestYoutube(url);
}

type RedditIngest = {
  ok: boolean;
  status: number;
  text: string;
  title: string;
  contentType: string;
  extractionMethod: string;
  redirectChain: string[];
};

/**
 * Dark Desk F5: route any reddit.com/redd.it URL through the `.rss`/
 * browser-UA technique (`reddit.server.ts`'s `fetchRedditDocument`) instead
 * of the generic tracked-fetch-and-strip-tags path below, which gets
 * reddit's JS app shell rather than content — the same gap the "dig"
 * planner tried (and failed) to route around itself by proposing
 * old.reddit.com URLs, documented in the Dark Desk review.
 *
 * `reddit.server.ts` is a `.server.ts` module (see fetch-url.ts's doc
 * comment on the same constraint) and this file is reachable from client
 * code, so the import is dynamic and gated the same way `render-fetch.ts`
 * is used further down in this file: server-side only.
 */
const redditServer = createServerOnlyFn(() => import("./reddit.server.ts"));
const newsletterArchive = createServerOnlyFn(() => import("./newsletter-scan.server.ts"));
const newsletterSignup = createServerOnlyFn(() => import("./newsletter-signup.ts"));
const libreOfficeServer = createServerOnlyFn(() => import("./libreoffice.server.ts"));
async function ingestRedditIfNeeded(url: URL): Promise<RedditIngest | null> {
  if (typeof window !== "undefined") return null;
  const { isRedditUrl } = await import("./reddit.ts");
  if (!isRedditUrl(url)) return null;
  const { fetchRedditDocument } = await redditServer();
  return fetchRedditDocument(url);
}

/**
 * The *scan's* reddit path — a different entry point from `ingestDocument`'s
 * reddit branch above, which is why the bug survived there.
 *
 * `performScanWork` (desk.ts) calls `ingestUrl`, not `ingestDocument`, for
 * every accepted source; `ingestUrl` routed YouTube and PrimeGov and had no
 * reddit branch at all. So a reddit source fell through to the generic
 * fetch-and-strip-tags path below, and reddit.com answers that with its
 * JavaScript app shell — live scan 52 lost accepted source 2876
 * ("r/Longmont — community tips (unverified)", https://www.reddit.com/r/Longmont/)
 * to "Page had almost no readable text" while `/r/Longmont/new/.rss` answered
 * 200 with 25 real entries.
 *
 * `fetchRedditSourceText` returns the subreddit's recent posts as Tier C
 * leads — title, date, author, exact permalink, body, and the top comments
 * when a local Redlib is up — with the coverage it actually got stated in the
 * text. A failure is thrown, not swallowed, so the scan records it in
 * `sources.last_error` the way it records every other source it could not read.
 */
async function ingestRedditSourceIfNeeded(url: URL): Promise<IngestResult | null> {
  if (typeof window !== "undefined") return null;
  const { isRedditUrl } = await import("./reddit.ts");
  if (!isRedditUrl(url)) return null;
  const { fetchRedditSourceText } = await redditServer();
  const source = await fetchRedditSourceText(url);
  if (!source.ok) throw new Error(source.text);
  return { text: source.text, titleHint: source.title, extras: [] };
}

export type IngestResult = {
  method?: "playwright" | "feed";
  outcome?: FetchOutcome;
  routeUrl?: string;
  newsletterUrl?: string;
  text: string;
  titleHint: string;
  extras: string[];
  /**
   * The article links this page carried, with the words the page printed for
   * each (see discoverStoryLinkEntries). Filing uses them to put a lead's own
   * story page on `source_urls` when the model cited only the list page it was
   * on. Taken from the HTML already in hand -- never a second fetch.
   */
  storyLinks?: { url: string; title: string }[];
  /**
   * The WHOLE page as text, before article extraction — header, footer and
   * address included. `text` is the article body, which is the right thing to
   * store and the wrong thing to ask "does this site name its city?" (D182:
   * the D176 home-area check read only `text` and rejected a school district
   * whose front page names Longmont three times). Only set when the read
   * already had the raw body, so it never costs a second fetch.
   */
  rawText?: string;
  newsletterSignupUrl?: string;
  /** The dates the page states for itself (page-date.ts); absent when it had no HTML. */
  pageDates?: PageDates;
  /** Site furniture retained separately, never treated as article body. */
  notices?: string[];
  /** Present when a PDF preview ends before the extracted text does. */
  totalCharacters?: number;
  truncationMarker?: string;
};

export type IngestDocument = {
  ok: boolean;
  status: number;
  outcome: FetchOutcome;
  text: string;
  title: string;
  extras: string[];
  contentType: string;
  needsOcr: boolean;
  redirectChain: string[];
  extractionMethod: string;
  pages: PdfPage[];
  /*
    Banner / alert text readability throws away, kept separately.

    See extractSiteNotices in article-extract.ts: the city's own survey banner
    was captured twice and discarded both times, and the story then said no
    such notice existed. Never merged into `text` -- site furniture is not
    article body -- so a consumer has to ask for it on purpose.
  */
  notices: string[];
  /** The dates the page states for itself (page-date.ts); absent when it had no HTML. */
  pageDates?: PageDates;
  rawBytes?: Uint8Array;
  /** Set when `extractionMethod` encodes an OCR read (see `describeExtractionMethod`). */
  ocrProvider?: string;
  ocrPagesRead?: number;
  ocrPagesTotal?: number;
  /** Set when OCR captured usable text but did not complete every PDF page. */
  ocrIncompleteReason?: string;
  /** Set when `outcome === "needs-ocr"` — the honest, editor-facing reason why. */
  needsOcrReason?: string;
};

/**
 * Every string this module hands out passes through here first.
 *
 * A NUL byte in one fetched PDF is enough for Postgres to reject the insert,
 * and the dark desk lost a whole round to exactly that after reading 21
 * documents. Cleaning at the door means no downstream writer has to remember.
 */
function clean(doc: IngestDocument): IngestDocument {
  return {
    ...doc,
    text: storableText(doc.text),
    title: storableText(doc.title),
    extras: doc.extras.map((e) => storableText(e)),
    notices: (doc.notices ?? []).map((n) => storableText(n)),
    needsOcrReason: doc.needsOcrReason ? storableText(doc.needsOcrReason) : doc.needsOcrReason,
    ocrIncompleteReason: doc.ocrIncompleteReason
      ? storableText(doc.ocrIncompleteReason)
      : doc.ocrIncompleteReason,
  };
}

export async function ingestDocument(
  raw: string,
  ocrOptions?: IngestOptions,
  signal?: AbortSignal,
): Promise<IngestDocument> {
  const { isNewsletterUrl, retainedNewsletterDocument } = await newsletterArchive();
  if (isNewsletterUrl(raw)) {
    const newsroomId = Number(ocrOptions?.newsroomId);
    const stored = Number.isInteger(newsroomId) && newsroomId > 0
      ? await retainedNewsletterDocument(raw, newsroomId) : null;
    return { ok: Boolean(stored), status: stored ? 200 : 404, outcome: stored ? "fetched" : "not-found",
      title: stored?.title ?? "Newsletter", text: stored?.text ?? "", extras: [], contentType: "text/plain",
      needsOcr: false, redirectChain: [], extractionMethod: stored?.extractionMethod ?? "newsletter", pages: [], notices: [] };
  }
  return clean(await ingestDocumentRaw(raw, ocrOptions, signal));
}

async function ingestDocumentRaw(
  raw: string,
  ocrOptions?: IngestOptions,
  signal?: AbortSignal,
): Promise<IngestDocument> {
  let responseChain: string[] = [];
  const empty = (over: Partial<IngestDocument>): IngestDocument => ({
    ok: false,
    status: 0,
    outcome: "fetch-failed",
    text: "",
    title: "",
    extras: [],
    contentType: "",
    needsOcr: false,
    redirectChain: [],
    extractionMethod: "",
    pages: [],
    notices: [],
    rawBytes: undefined,
    ...over,
  });
  try {
    signal?.throwIfAborted();
    const url = await assertPublicHttpUrl(raw);
    const yt = await ingestYoutubeIfNeeded(url);
    signal?.throwIfAborted();
    if (yt) {
      return empty({
        ok: yt.text.length >= 40,
        status: 200,
        outcome: yt.text.length >= 40 ? "fetched" : "parse-failed",
        text: yt.text,
        title: yt.title,
        contentType: "text/plain",
        redirectChain: [url.toString()],
        extractionMethod: "youtube",
        extras: yt.extras ?? [],
      });
    }
    const pg = await ingestPrimeGov(url);
    signal?.throwIfAborted();
    if (pg) {
      return empty({
        ok: pg.text.length >= 40,
        status: 200,
        outcome: "fetched",
        text: pg.text,
        title: pg.title,
        contentType: "text/plain",
        redirectChain: [url.toString()],
        extractionMethod: "primegov",
        extras: pg.extras,
      });
    }
    const reddit = await ingestRedditIfNeeded(url);
    signal?.throwIfAborted();
    if (reddit) {
      const outcome: FetchOutcome = reddit.ok
        ? "fetched"
        : reddit.status === 429 || reddit.status === 0
          ? "fetch-failed"
          : "parse-failed";
      return empty({
        ok: reddit.ok,
        status: reddit.status,
        outcome,
        text: reddit.text,
        title: reddit.title,
        contentType: reddit.contentType,
        redirectChain: reddit.redirectChain,
        extractionMethod: reddit.extractionMethod,
        extras: [],
      });
    }
    const tracked = await fetchPublicHttpTracked(url, 4, signal);
    responseChain = tracked.chain;
    const res = tracked.response;
    const status = res.status;
    const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
    /*
      Capped, and capped before the status check.

      This used to be `await res.arrayBuffer()` with no ceiling, sitting above
      the `!res.ok` branch — so a hostile 500 with a gigabyte of body was fully
      allocated before anyone looked at the status. The SSRF guard says where
      we may connect; it says nothing about how much we may accept.
    */
    const capped = await readBodyCapped(res, limitFor(url.toString(), ctype));
    if (!capped.ok) {
      return {
        ok: false,
        status,
        outcome: "fetch-failed" as FetchOutcome,
        // The reason belongs where an editor can read it, not in a thrown error.
        text: `The response was larger than this desk will read (${capped.declared ?? capped.read} bytes).`,
        title: url.toString(),
        extras: [],
        contentType: ctype,
        needsOcr: false,
        redirectChain: tracked.chain,
        extractionMethod: "refused-too-large",
        pages: [],
        notices: [],
      };
    }
    const buf = capped.bytes;
    const path = url.pathname.toLowerCase();

    if (!res.ok) {
      const outcome: FetchOutcome = status === 404 || status === 410 ? "not-found" : "fetch-failed";
      const why =
        status === 429
          ? "The site returned 429 Too Many Requests. No article was captured."
          : `The site returned HTTP ${status}. No article was captured.`;
      return empty({
        ok: false,
        status,
        outcome,
        text: why,
        title: status === 429 ? "Too many requests" : url.hostname,
        contentType: ctype,
        redirectChain: tracked.chain,
        extractionMethod: "http-error",
      });
    }

    if (ctype.includes("pdf") || path.endsWith(".pdf")) {
      const pdf = await extractPdfBetter(
        buf,
        ocrOptions?.allowModelOcr === false ? null : undefined,
        ocrOptions,
      );
      const title = url.pathname.split("/").pop() ?? "pdf";
      if (pdf.needsOcr) {
        return empty({
          ok: true,
          status,
          outcome: "needs-ocr",
          text: pdf.text,
          title,
          contentType: "application/pdf",
          needsOcr: true,
          redirectChain: tracked.chain,
          // Folds the honest reason into the one column the DB already has
          // for this (`extraction_method`) rather than adding a new one --
          // `describeExtractionMethod` in extraction-label.ts turns this
          // back into "Scanned PDF — not readable yet: <reason>" for the desk.
          extractionMethod: pdf.needsOcrReason ? `needs-ocr:${pdf.needsOcrReason}` : "none",
          needsOcrReason: pdf.needsOcrReason,
          pages: pdf.pages,
          rawBytes: buf,
        });
      }
      return empty({
        ok: true,
        status,
        outcome: "fetched",
        text: `PDF ${url.toString()}\n\n${pdf.text}`.slice(0, ARCHIVE_TEXT_CAP),
        title,
        contentType: "application/pdf",
        redirectChain: tracked.chain,
        extractionMethod:
          pdf.method === "ocr"
            ? encodeOcrPageExtractionMethod(
                pdf.ocrProvider,
                pdf.ocrPagesRead,
                pdf.ocrPagesTotal,
                pdf.ocrIncompleteReason,
              )
            : pdf.method,
        ocrProvider: pdf.ocrProvider,
        ocrPagesRead: pdf.ocrPagesRead,
        ocrPagesTotal: pdf.ocrPagesTotal,
        ocrIncompleteReason: pdf.ocrIncompleteReason,
        pages: pdf.pages,
        rawBytes: buf,
      });
    }

    /*
      Excel, PowerPoint and LibreOffice files are read through LibreOffice
      (libreoffice.server.ts). Before this branch a fetched Office file was
      refused as "Unsupported content type". A file LibreOffice cannot read
      comes back as a warning with the original bytes, never as a thrown error.
    */
    const officeKind =
      libreOfficeKindForMime(ctype) ??
      (/^(?:application\/(?:octet-stream|zip|x-zip-compressed|vnd\.ms-office))?$/.test(ctype.split(";", 1)[0]!.trim())
        ? libreOfficeKindForName(path)
        : null);
    if (officeKind && typeof window === "undefined") {
      const fileName = decodeURIComponent(url.pathname.split("/").pop() || "document");
      const { readWithLibreOffice, libreOfficeSkipMessage, LibreOfficeError } =
        await libreOfficeServer();
      try {
        const read = await readWithLibreOffice(buf, fileName, officeKind);
        return empty({
          ok: true,
          status,
          outcome: "fetched",
          text: `${read.unit === "sheets" ? "SPREADSHEET" : read.unit === "slides" ? "SLIDES" : "DOCUMENT"} ${url.toString()}
${read.note}

${read.text}`.slice(0, ARCHIVE_TEXT_CAP),
          title: fileName,
          contentType: ctype,
          redirectChain: tracked.chain,
          extractionMethod: `libreoffice:${read.unit}:${read.count}`,
          pages: [],
          rawBytes: buf,
        });
      } catch (error) {
        return empty({
          ok: false,
          status,
          outcome: "parse-failed",
          text: libreOfficeSkipMessage(fileName, error),
          title: fileName,
          contentType: ctype,
          redirectChain: tracked.chain,
          extractionMethod:
            error instanceof LibreOfficeError && error.code === "missing"
              ? "libreoffice-missing"
              : "libreoffice-failed",
          rawBytes: buf,
        });
      }
    }

    const body = new TextDecoder("utf-8", { fatal: false }).decode(buf);
    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch
      ? titleMatch[1]!
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140)
      : url.hostname;
    const text = htmlToPlainText(body).slice(0, ARCHIVE_TEXT_CAP);
    if (looksLikeSoft404(title, text)) {
      return empty({
        ok: false,
        status,
        outcome: "soft-404",
        text,
        title,
        contentType: ctype,
        redirectChain: tracked.chain,
        extractionMethod: "html",
        rawBytes: buf.byteLength <= 4_000_000 ? buf : undefined,
      });
    }
    const extras = mergePageExtras(body, url);
    // Dark Desk F2: extract the article body, not the whole page. `text`
    // above (the raw tag-strip) still keeps everything including nav/footer
    // — it's only used for the soft-404 sniff above, which wants the whole
    // page. Everything downstream — the render decision, the stored text,
    // and the "capture failed" classification — is driven off the EXTRACTED
    // article, so a nav-heavy page with a small real article is kept, and a
    // nav-only app-shell page with a huge raw stripped length is not
    // mistaken for a successful capture.
    const extracted = extractArticleText(body, url.toString());
    let notices = extractSiteNotices(body);
    let pageDates = readPageDates(body);
    let outText = extracted.text;
    let outTitle = extracted.title || title;
    let method = extracted.method === "readability" ? "readability" : "heuristic";
    const rawHtmlAccepted = ocrOptions?.acceptRawHtml?.(body) === true;
    // API/text responses on a JavaScript-heavy host are already complete.
    // Rendering them starts an unnecessary browser and can replace the raw
    // document with an unrelated portal page.
    const mediaType = ctype.split(";", 1)[0]?.trim();
    const structuredText =
      mediaType === "text/plain" ||
      mediaType === "application/json" ||
      mediaType?.endsWith("+json");
    if (
      !structuredText &&
      !rawHtmlAccepted &&
      needsRenderedFetch(url, text, body, outText.length) &&
      typeof window === "undefined"
    ) {
      const { fetchRenderedPage } = await import("./render-fetch.ts");
      const rendered = await fetchRenderedPage(url.toString());
      if (rendered && rendered.text.length > Math.min(outText.length, 400)) {
        const renderedExtracted = extractArticleText(rendered.html, rendered.finalUrl);
        const renderedText = renderedExtracted.text || rendered.text;
        outText = renderedText.slice(0, ARCHIVE_TEXT_CAP);
        outTitle = renderedExtracted.title || rendered.title || outTitle;
        method = renderedExtracted.text ? `playwright+${renderedExtracted.method}` : "playwright";
        const renderedNotices = extractSiteNotices(rendered.html);
        if (renderedNotices.length) notices = renderedNotices;
        const renderedDates = readPageDates(rendered.html);
        if (renderedDates.published || renderedDates.modified) pageDates = renderedDates;
        mergePageExtras(rendered.html, new URL(rendered.finalUrl), extras);
      }
    }
    outText = outText.slice(0, ARCHIVE_TEXT_CAP);
    return empty({
      ok: outText.length >= 40,
      status,
      outcome: outText.length >= 40 ? "fetched" : "parse-failed",
      text: outText,
      title: outTitle,
      extras,
      notices,
      pageDates,
      contentType: ctype || "text/html",
      redirectChain: tracked.chain,
      extractionMethod: method,
      rawBytes: buf.byteLength <= 4_000_000 ? buf : undefined,
    });
  } catch (err) {
    if (err instanceof FetchResponseRefusal) {
      return empty({
        status: err.status,
        text: err.message,
        title: err.url,
        contentType: err.contentType,
        redirectChain: responseChain.length ? responseChain : err.redirectChain,
        extractionMethod: err.reason,
      });
    }
    /*
      A PrimeGov portal that answered with a failure, or did not answer at all,
      is a failed read carrying the portal's own status and reason -- not an
      empty catalog. This branch is before the generic one below, which would
      flatten a 503 to status 0 and lose the reason an editor needs.
    */
    if (err instanceof PrimeGovPortalError) {
      return empty({
        ok: false,
        status: err.status,
        outcome: "fetch-failed",
        text: err.message,
        title: raw,
        redirectChain: [raw],
        extractionMethod: "primegov",
      });
    }
    const msg = err instanceof Error ? err.message : "fetch failed";
    const timeout = /timeout|aborted/i.test(msg);
    return empty({
      ok: false,
      status: 0,
      outcome: "fetch-failed",
      text: timeout ? "timeout" : msg,
    });
  }
}

/**
 * A fetch that came back with a refusal the desk has an opinion about.
 *
 * The status and the `Retry-After` used to be thrown away at this boundary:
 * `ingestUrl` reduced every unhappy response to the same `Fetch failed (403)`
 * string, so the scan could not tell a site that had asked it to wait from one
 * that had blocked it, and treated both as "Could not check". The message is
 * kept byte-identical to what it always was -- the rows, the run receipt and
 * the copy all read it -- and the two facts the desk now needs ride alongside
 * it rather than inside it.
 */
export class IngestFetchError extends Error {
  readonly newsletterUrl?: string;
  readonly fallbackAttempted: boolean;
  readonly status: number;
  /** `Retry-After`, already turned into milliseconds from now; null when the
   *  response did not carry a usable one. */
  readonly retryAfterMs: number | null;
  constructor(status: number, retryAfterMs: number | null, newsletterUrl?: string, fallbackAttempted = false) {
    super(`Fetch failed (${status})`);
    this.name = "IngestFetchError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.newsletterUrl = newsletterUrl;
    this.fallbackAttempted = fallbackAttempted;
  }
}

export class BlockedAfterRenderError extends IngestFetchError {
  readonly outcome = "blocked-after-render" as const;
  constructor(status: number, newsletterUrl?: string) {
    super(status, null, newsletterUrl, true);
    this.name = "BlockedAfterRenderError";
    this.message = BLOCKED_AFTER_RENDER_MESSAGE;
  }
}

// Shared across callers without a scan schedule, including the manual Check.
const fallbackGate = new HostGate();

async function readRefusedPublicPage(
  url: URL,
  status: number,
  rawHtml: string,
  options: IngestUrlOptions,
): Promise<IngestResult> {
  const schedule = options.schedule ?? fallbackGate.schedule;
  const renderer = options.renderer ?? (await import("./render-fetch.ts")).fetchRenderedPage;
  let rendered: RenderedPage | null = null;
  await schedule(async () => {
    try {
      rendered = await renderer(url.toString());
    } catch {
      /* Try public feeds next. */
    }
    return new Response(null);
  }, url);
  // The schedule callback assigns the capture after the queued browser read.
  const page = rendered as RenderedPage | null;
  const base = page ? await assertPublicHttpUrl(page.finalUrl) : url;
  const routes = publicPageRoutes(rawHtml, url);
  const browserRoutes = publicPageRoutes(page?.html ?? "", base);
  const newsletterCandidate = browserRoutes.newsletterUrl ?? routes.newsletterUrl;
  let newsletterUrl: string | undefined;
  if (newsletterCandidate) {
    try {
      newsletterUrl = (await assertPublicHttpUrl(newsletterCandidate)).toString();
    } catch {
      /* Not public. */
    }
  }
  if (page && !looksLikeBotWall(page.html, page.text) && !isPrivatePage(page.html)) {
    const article = extractArticleText(page.html, base.toString());
    if (article.text.trim().length >= 40 && !looksLikeSoft404(article.title ?? "", article.text)) {
      return {
        text: article.text.slice(0, 14000),
        titleHint: article.title || page.title || url.hostname,
        extras: mergePageExtras(page.html, base),
        storyLinks: discoverStoryLinkEntries(page.html, base),
        notices: extractSiteNotices(page.html),
        pageDates: readPageDates(page.html),
        method: "playwright",
        outcome: "fetched",
        routeUrl: base.toString(),
        newsletterUrl,
      };
    }
  }
  const feeds = new Set([
    ...browserRoutes.feeds,
    ...routes.feeds,
    ...["/feed", "/rss", "/feed.xml", "/rss.xml", "/atom.xml", "/events.rss"].map((path) =>
      new URL(path, url).toString(),
    ),
  ]);
  for (const candidate of feeds) {
    try {
      const feedUrl = await assertPublicHttpUrl(candidate);
      const response = await fetchPublicHttp(feedUrl, 4, undefined, schedule);
      if (!response.ok) continue;
      const capped = await readBodyCapped(
        response,
        limitFor(candidate, response.headers.get("content-type") ?? ""),
      );
      if (!capped.ok) continue;
      const xml = new TextDecoder().decode(capped.bytes);
      if (!/<(?:rss|feed|rdf:RDF)\b/i.test(xml) || looksLikeBotWall(xml)) continue;
      const text = parseRssItems(xml)
        .map((item) => `${item.title}\n${item.link}\n${item.summary}`)
        .join("\n\n")
        .slice(0, 14000);
      if (text.trim().length < 40) continue;
      return {
        text: `RSS ${candidate}\n\n${text}`,
        titleHint: url.hostname,
        extras: [],
        method: "feed",
        outcome: "fetched",
        routeUrl: candidate,
        newsletterUrl,
      };
    } catch {
      /* One unavailable public feed does not end discovery. */
    }
  }
  if (page && looksLikeBotWall(page.html, page.text)) {
    throw new BlockedAfterRenderError(status, newsletterUrl);
  }
  const error = new IngestFetchError(status, null, newsletterUrl, true);
  error.message = page && isPrivatePage(page.html)
    ? "This page requires a login or paid access. Only public pages can be read."
    : "The browser could not read this public page, and no readable public feed was found. Try its newsletter or another public route.";
  throw error;
}

export type IngestUrlOptions = {
  /** Test seam; production uses the existing guarded Chromium renderer. */
  renderer?: (raw: string) => Promise<RenderedPage | null>;
  /** Paces the request against the rest of the pass reading the same host. */
  schedule?: FetchSchedule;
  /** Read once, at the moment the response arrived, so a wait is measured from
   *  the site's answer rather than from whenever the error is handled. */
  now?: () => number;
};

export async function ingestUrl(raw: string, options: IngestUrlOptions = {}): Promise<IngestResult> {
  if ((await newsletterArchive()).isNewsletterUrl(raw))
    throw new Error("Read this newsletter from its captured record in the paper's archive.");
  const url = await assertPublicHttpUrl(raw);
  const yt = await ingestYoutubeIfNeeded(url);
  if (yt) return { text: yt.text, titleHint: yt.title, extras: yt.extras ?? [] };
  const pg = await ingestPrimeGov(url);
  if (pg) return { text: pg.text, titleHint: pg.title, extras: pg.extras };
  const rd = await ingestRedditSourceIfNeeded(url);
  if (rd) return rd;
  const path = url.pathname.toLowerCase();

  const schedule = options.schedule;
  const res = await fetchPublicHttp(url, 4, undefined, schedule);
  if (!res.ok) {
    // Read the clock here, not when the error is caught: `Retry-After` is a
    // wait measured from the site's answer, and a scan that handled the error
    // a minute later must not hand the source a minute less of it.
    const now = (options.now ?? Date.now)();
    const retryAfterMs = retryAfterFromHeaders(res.headers, now);
    if (res.status === 401 || res.status === 403 || (res.status === 429 && retryAfterMs == null)) {
      return readRefusedPublicPage(url, res.status, refusedPageHtml(res), { ...options, schedule });
    }
    throw new IngestFetchError(res.status, retryAfterMs);
  }
  const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
  const capped = await readBodyCapped(res, limitFor(url.toString(), ctype));
  if (!capped.ok) {
    throw new Error(`Response too large to read (${capped.declared ?? capped.read} bytes)`);
  }
  const buf = capped.bytes;

  if (ctype.includes("pdf") || path.endsWith(".pdf")) {
    const pdf = await extractPdfBetter(buf);
    if (pdf.needsOcr || pdf.text.length < 40) throw new Error("PDF had no extractable text");
    const preview = pdfTextPreview(pdf.text, pdf.totalCharacters);
    return {
      text: `PDF ${url.toString()}\n\n${preview.text}`,
      titleHint: url.pathname.split("/").pop() ?? "pdf",
      extras: [],
      totalCharacters: preview.totalCharacters,
      ...(preview.truncationMarker ? { truncationMarker: preview.truncationMarker } : {}),
    };
  }

  const body = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  if (looksLikeBotWall(body))
    return readRefusedPublicPage(url, res.status, body, { ...options, schedule });
  if (isPrivatePage(body))
    throw new Error("This page requires a login or paid access. Only public pages can be read.");
  if (
    ctype.includes("xml") ||
    ctype.includes("rss") ||
    ctype.includes("atom") ||
    /\/(rss|atom|feed)(\.xml)?$/i.test(path)
  ) {
    const items = parseRssItems(body);
    const text = items
      .map((it) => `${it.title}\n${it.link}\n${it.summary}`)
      .join("\n\n")
      .slice(0, 14000);
    if (text.length < 40) throw new Error("Feed had almost no readable text");
    return { text: `RSS ${url.toString()}\n\n${text}`, titleHint: url.hostname, extras: [] };
  }

  // Plain-text and unlabelled textual sources were readable before article
  // extraction. Detect HTML up front, never fall back to raw navigation after
  // an HTML extraction failure. Explicit text/plain remains literal text.
  const mediaType = ctype.split(";", 1)[0]?.trim();
  const hasHtmlMarkup = /<!doctype\s+html\b|<\/?[a-z][a-z0-9:-]*(?:\s[^<>]*?)?\/?>/i.test(body);
  const isHtml = mediaType === "text/html" || hasHtmlMarkup;
  if (mediaType === "text/plain" || !isHtml) {
    const text = body.replace(/\s+/g, " ").trim().slice(0, 14000);
    if (text.length < 40) throw new Error("Page had almost no readable text");
    return { text, titleHint: url.hostname, extras: [] };
  }

  const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleHint = titleMatch
    ? titleMatch[1]!
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140)
    : url.hostname;
  // The scanner uses this path rather than ingestDocument. Apply the same
  // body extraction before its context cap so large menus cannot crowd out
  // dated cards or article text. Keep notices outside the article contract.
  const extracted = extractArticleText(body, url.toString());
  const text = extracted.text.slice(0, 14000);
  if (text.length < 40) throw new Error("Page had almost no readable text");
  const extras = mergePageExtras(body, url);
  const alt = body.match(
    /rel=["']alternate["'][^>]*type=["']application\/(rss|atom)\+xml["'][^>]*href=["']([^"']+)/i,
  );
  if (alt?.[2]) {
    try {
      const feedUrl = new URL(alt[2], url).toString();
      if (!extras.includes(feedUrl)) extras.unshift(feedUrl);
    } catch {
      /* skip */
    }
  }
  return {
    text,
    titleHint: extracted.title || titleHint,
    extras,
    storyLinks: discoverStoryLinkEntries(body, url),
    // D182: the full page, tag-stripped, from the body already in hand.
    rawText: htmlToPlainText(body).slice(0, RAW_TEXT_CAP),
    notices: extractSiteNotices(body),
    pageDates: readPageDates(body),
    newsletterUrl: publicPageRoutes(body, url).newsletterUrl,
    newsletterSignupUrl: (await newsletterSignup()).detectedNewsletterSignup(body, url.toString()),
  };
}
