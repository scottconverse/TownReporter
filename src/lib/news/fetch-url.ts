import { assertHttpUrl, isBlockedAddress, isIP } from "./url-guard.ts";
import type { FetchSchedule } from "./host-gate.ts";
import { htmlToPlainText } from "./html-text.ts";
import { libreOfficeKindForMime, libreOfficeKindForName } from "./story-document-text.ts";
import { capFetchResponse, FetchResponseRefusal } from "./body-limit.ts";
import { createServerOnlyFn } from "@tanstack/react-start";

const libreOfficeServer = createServerOnlyFn(() => import("./libreoffice.server.ts"));

export { assertHttpUrl, isBlockedAddress, sha256, sha256Bytes } from "./url-guard.ts";

export async function assertPublicHttpUrl(raw: string): Promise<URL> {
  const url = assertHttpUrl(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) throw new Error("That host is not fetchable");
  if (isIP(host)) return url;
  if (typeof window !== "undefined") {
    throw new Error("That host could not be resolved");
  }
  let records: { address: string }[];
  try {
    const { lookup } = await import("node:dns/promises");
    records = await lookup(host, { all: true });
  } catch {
    throw new Error("That host could not be resolved");
  }
  if (!records.length) throw new Error("That host could not be resolved");
  for (const r of records) {
    if (isBlockedAddress(r.address)) throw new Error("That host is not fetchable");
  }
  return url;
}

export type TrackedFetch = {
  response: Response;
  chain: string[];
  finalUrl: string;
};

export type FetchLike = (url: URL, init: RequestInit) => Promise<Response>;

let fetchOverride: FetchLike | null = null;

/**
 * Test seam. Outbound requests go through undici's `fetch` (see
 * `resolveFetch`), so replacing `globalThis.fetch` no longer intercepts them —
 * a test that stubs the global would silently make real network calls instead.
 * Pass `null` to restore normal behaviour.
 */
export function setFetchImplForTests(impl: FetchLike | null) {
  fetchOverride = impl;
}

export class BlockedAddressError extends Error {
  constructor(address: string) {
    super(`That host is not fetchable (resolved to ${address})`);
    this.name = "BlockedAddressError";
  }
}

type LookupCb = (
  err: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/**
 * `dns.lookup` with a private-range rejection welded on, for use as the
 * connector's own lookup.
 *
 * `assertPublicHttpUrl` resolves a hostname, checks the addresses, and then
 * hands the HOSTNAME to fetch — which resolves it a SECOND time. A hostile
 * authoritative server can answer those two lookups differently and land the
 * connection on a private address. That is DNS rebinding, and this desk is
 * exposed to it because the scan pipeline follows URLs the model extracted from
 * source text, unattended. Checking inside the connector removes the second
 * lookup: the address approved here is the address connected to.
 */
export async function guardedLookup(
  hostname: string,
  options: Record<string, unknown>,
  callback: LookupCb,
): Promise<void> {
  const spec = "node:dns";
  const dns = (await import(/* @vite-ignore */ spec)) as typeof import("node:dns");
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) {
      callback(err, address as string, family);
      return;
    }
    const list = Array.isArray(address)
      ? address
      : [{ address: address as string, family: family as number }];
    for (const entry of list) {
      if (isBlockedAddress(entry.address)) {
        callback(new BlockedAddressError(entry.address), "", undefined);
        return;
      }
    }
    callback(null, address as string, family);
  });
}

let guardedFetchImpl: FetchLike | undefined;
let undiciLoaderOverride: (() => Promise<typeof import("undici")>) | null = null;

export class GuardedTransportUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Guarded HTTP transport is unavailable; refusing an unprotected network request.", {
      cause,
    });
    this.name = "GuardedTransportUnavailableError";
  }
}

export function setUndiciLoaderForTests(loader: (() => Promise<typeof import("undici")>) | null) {
  undiciLoaderOverride = loader;
  guardedFetchImpl = undefined;
}

/**
 * A fetch that re-checks the resolved address at connect time.
 *
 * Uses **undici's** fetch, not the global one: Node bundles its own copy of
 * undici and rejects a dispatcher built from the standalone package (it fails
 * with `invalid onRequestStart method` rather than honouring the guard), so
 * both halves have to come from the same package.
 *
 * The specifier is a variable behind `@vite-ignore` — the same trick this
 * codebase uses for Playwright in `render-fetch.ts` — so undici is never traced
 * into the client bundle. `fetch-url` is reachable from client code, and a
 * `.server.ts` module is rejected outright by TanStack's import protection.
 */
async function buildGuardedFetch(): Promise<FetchLike> {
  try {
    const spec = "undici";
    const undici = undiciLoaderOverride
      ? await undiciLoaderOverride()
      : ((await import(/* @vite-ignore */ spec)) as typeof import("undici"));
    const agent = new undici.Agent({
      connect: { lookup: guardedLookup as unknown as undefined },
      // Hops are re-validated one by one below; keep sockets short-lived so a
      // pooled connection cannot long outlive its DNS check.
      keepAliveTimeout: 10_000,
      keepAliveMaxTimeout: 30_000,
    });
    return async (url, init) =>
      (await undici.fetch(url, {
        ...(init as Record<string, unknown>),
        dispatcher: agent,
      } as Parameters<typeof undici.fetch>[1])) as unknown as Response;
  } catch (error) {
    throw new GuardedTransportUnavailableError(error);
  }
}

/**
 * The guarded fetch. Server-side callers fail closed when it cannot be built;
 * silently falling back to global fetch would remove connect-time DNS-rebinding
 * protection after the hostname preflight has already succeeded.
 */
async function resolveTransport(): Promise<FetchLike> {
  let transport = fetchOverride;
  if (!transport && typeof window === "undefined") {
    if (guardedFetchImpl === undefined) guardedFetchImpl = await buildGuardedFetch();
    transport = guardedFetchImpl;
  }
  return transport ?? ((u, i) => fetch(u, i));
}

export async function resolveFetch(): Promise<FetchLike> {
  const send = await resolveTransport();
  return async (url, init) => {
    const response = await send(url, init);
    const ctype = response.headers.get("content-type") ?? "";
    const mediaType = ctype.split(";", 1)[0].trim().toLowerCase();
    // The shared body cap has a fixed MIME list. Apply its existing text byte
    // ceiling to structured feed types too, then restore the original header
    // for consumers to classify the response. Never bypass the streaming cap.
    if (/^application\/(?:[^\s/;]+\+xml|feed\+json)$/.test(mediaType)) {
      const headers = new Headers(response.headers);
      headers.set("content-type", "application/xml");
      const capped = await capFetchResponse(
        new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        }),
        url,
      );
      capped.headers.set("content-type", ctype);
      return capped;
    }
    return capFetchResponse(response, url);
  };
}

/** One guarded HTTP hop. A scheduler can own the send and body lifetime.
 *  `url` is handed to the scheduler so it can pace per host (see
 *  `host-gate.ts`); a scheduler that only ever sees one host ignores it. */
export async function fetchPublicHttpOnce(
  url: URL,
  schedule: (send: () => Promise<Response>, url: URL) => Promise<Response> = (send) => send(),
  signal?: AbortSignal,
  headers?: Record<string, string>,
  /** Per-hop ceiling. Created inside the send, so a queue wait never counts. */
  hopTimeoutMs = 10_000,
): Promise<Response> {
  await assertPublicHttpUrl(url.toString());
  const doFetch = await resolveFetch();
  return schedule(
    () =>
      doFetch(url, {
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 TownReporter/1.0",
          Accept:
            "text/html,application/xhtml+xml,application/xml,text/plain,application/pdf;q=0.8,*/*;q=0.1",
          ...(headers ?? {}),
        },
        // Built inside the send: the timeout starts when the request is really
        // sent, not when it was queued.
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(hopTimeoutMs)])
          : AbortSignal.timeout(hopTimeoutMs),
      }),
    url,
  );
}

export async function fetchPublicHttpTracked(
  url: URL,
  hops = 4,
  signal?: AbortSignal,
  schedule?: FetchSchedule,
): Promise<TrackedFetch> {
  const chain: string[] = [url.toString()];
  async function go(u: URL, left: number): Promise<Response> {
    signal?.throwIfAborted();
    // Every hop -- including each redirect -- goes through the scheduler, so a
    // redirect cannot be used to slip a second request in beside the first.
    const res = await fetchPublicHttpOnce(u, schedule, signal);
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      if (left <= 0) throw new Error("Too many redirects");
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirect with no location");
      const next = new URL(loc, u);
      chain.push(next.toString());
      return go(next, left - 1);
    }
    return res;
  }
  try {
    const response = await go(url, hops);
    return { response, chain, finalUrl: chain[chain.length - 1]! };
  } catch (error) {
    if (error instanceof FetchResponseRefusal) error.redirectChain = [...chain];
    throw error;
  }
}

export async function fetchPublicHttp(
  url: URL,
  hops = 4,
  signal?: AbortSignal,
  schedule?: FetchSchedule,
): Promise<Response> {
  const tracked = await fetchPublicHttpTracked(url, hops, signal, schedule);
  return tracked.response;
}

/**
 * A public document too large for the shared body cap (D219).
 *
 * The cap in `body-limit.ts` is right for everything else this desk reads, but a
 * council packet is 190 MB as a matter of course, and a minutes reader that
 * refuses it reads no minutes. The safety rules of `fetchPublicHttpOnce` are
 * kept hop for hop -- `assertPublicHttpUrl` on every redirect target and the
 * DNS-rebinding-guarded transport, never bare global fetch on the server -- and
 * only the response cap is left off. The caller owns the body: it must stream
 * the response to disk and enforce `maxBytes` itself.
 */
export async function fetchPublicLargeDocument(
  url: URL,
  opts: { maxBytes: number; signal?: AbortSignal; hops?: number },
): Promise<Response> {
  const send = await resolveTransport();
  async function go(u: URL, left: number): Promise<Response> {
    opts.signal?.throwIfAborted();
    await assertPublicHttpUrl(u.toString());
    const res = await send(u, {
      redirect: "manual",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 TownReporter/1.0",
        Accept: "application/pdf,*/*;q=0.1",
      },
      // The caller's signal carries the whole download's clock; a per-hop
      // header timeout here would abort the body of a large file mid-stream.
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      if (left <= 0) throw new Error("Too many redirects");
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirect with no location");
      return go(new URL(loc, u), left - 1);
    }
    const declared = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      throw new Error(`the document is larger than this reader will fetch (${declared} bytes)`);
    }
    return res;
  }
  return go(url, opts.hops ?? 4);
}

function stripHtml(html: string) {
  return htmlToPlainText(html);
}

export const HTML_SOURCE_TEXT_LIMIT = 14_000;
export const STRUCTURED_SOURCE_TEXT_LIMIT = 40_000;

export async function fetchSourceText(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<{ text: string; titleHint: string }> {
  signal?.throwIfAborted();
  const url = await assertPublicHttpUrl(rawUrl);
  signal?.throwIfAborted();
  if (/youtube\.com|youtu\.be/i.test(url.hostname)) {
    const { ingestYoutube } = await import("./youtube.ts");
    const yt = await ingestYoutube(url);
    signal?.throwIfAborted();
    if (yt) return { text: yt.text, titleHint: yt.title };
  }

  const res = await fetchPublicHttp(url, 4, signal);
  if (!res.ok) throw new Error(`Fetch failed (${res.status})`);
  const ctype = res.headers.get("content-type") ?? "";
  const mediaType = ctype.split(";", 1)[0].trim().toLowerCase();
  // Excel, PowerPoint and LibreOffice files are read through LibreOffice; every
  // other zip / octet-stream / image type is still refused below.
  const officeKind =
    libreOfficeKindForMime(mediaType) ??
    (/^application\/(?:octet-stream|zip|x-zip-compressed|vnd\.ms-office)$/.test(mediaType)
      ? libreOfficeKindForName(url.pathname)
      : null);
  if (officeKind && typeof window === "undefined") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    signal?.throwIfAborted();
    const fileName = decodeURIComponent(url.pathname.split("/").pop() || "document");
    const { readWithLibreOffice } = await libreOfficeServer();
    const read = await readWithLibreOffice(bytes, fileName, officeKind);
    return { text: `${read.note}

${read.text}`.slice(0, STRUCTURED_SOURCE_TEXT_LIMIT), titleHint: fileName };
  }
  if (/pdf|octet-stream|zip|image\//i.test(ctype)) {
    throw new Error(`Unsupported content type: ${ctype || "unknown"}`);
  }
  if (
    ctype &&
    !/^(?:text\/(?:html|plain|xml)|application\/(?:xhtml|xml|json|feed\+json|[^\s/;]+\+xml))$/.test(
      mediaType,
    )
  ) {
    throw new Error(`Unsupported content type: ${ctype}`);
  }
  const html = await res.text();
  signal?.throwIfAborted();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleHint = titleMatch ? stripHtml(titleMatch[1]).slice(0, 140) : url.hostname;
  const isStructured =
    mediaType !== "application/xhtml+xml" &&
    /^(?:text\/xml|application\/(?:xml|json|feed\+json|[^\s/;]+\+xml))$/.test(mediaType);
  const textLimit = isStructured ? STRUCTURED_SOURCE_TEXT_LIMIT : HTML_SOURCE_TEXT_LIMIT;
  const text = stripHtml(html).slice(0, textLimit);
  if (typeof window === "undefined") {
    const { needsRenderedFetch, fetchRenderedPage } = await import("./render-fetch.ts");
    if (needsRenderedFetch(url, text, html)) {
      const rendered = await fetchRenderedPage(url.toString());
      if (rendered && rendered.text.length > Math.min(text.length, 400)) {
        return {
          text: rendered.text.slice(0, HTML_SOURCE_TEXT_LIMIT),
          titleHint: rendered.title || titleHint,
        };
      }
    }
  }
  if (text.length < 40) throw new Error("Page had almost no readable text");
  return { text, titleHint };
}
