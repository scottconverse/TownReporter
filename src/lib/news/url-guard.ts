/** Client-safe URL and hash helpers. No Node built-ins. */

function isIP(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(h)) return true;
  // Hostnames cannot contain ':'; IPv6 literals always do.
  if (h.includes(":")) return true;
  return false;
}

/** `::ffff:7f00:1` and `::ffff:127.0.0.1` are 127.0.0.1. URL parsers emit the hex form. */
function v4FromMapped6(raw: string): string | null {
  const dotted = raw.match(/^(?:(?:0:){1,5}|::)ffff:((?:\d{1,3}\.){3}\d{1,3})$/);
  if (dotted?.[1]) return dotted[1];
  const hex = raw.match(/^(?:(?:0:){1,5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function looksIPv4Mapped(raw: string): boolean {
  return raw.startsWith("::ffff:") || /^(?:0:){1,5}ffff:/.test(raw);
}

/**
 * The eight hextets of an IPv6 literal, with `::` expanded. Null if it is not
 * one.
 *
 * The ranges below are decided by bit position, so the literal has to be
 * parsed rather than string-matched: `2002:7f00::` and `2002:0:7f00::` name
 * the same 6to4 prefix, and `64:ff9b::7f00:1` spells 127.0.0.1 without a dot
 * anywhere in it.
 */
function expandHextets(raw: string): number[] | null {
  if (!raw.includes(":")) return null;
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(":");
    const out: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };
  const head = parseGroups(halves[0] ?? "");
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parseGroups(halves[1] ?? "");
  if (!tail) return null;
  const fill = 8 - head.length - tail.length;
  if (fill < 1) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...tail];
}

/** Two hextets as a dotted quad -- the order an IPv4-in-IPv6 embedding uses. */
function dottedFromHextets(hi: number, lo: number): string {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

export function isBlockedAddress(ip: string): boolean {
  const raw = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = v4FromMapped6(raw);
  if (mapped) return isBlockedAddress(mapped);
  if (looksIPv4Mapped(raw)) return true;
  if (raw.includes(".")) {
    const p = raw.split(".").map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = p;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 198.18.0.0/15, benchmarking (RFC 2544). Reserved, and some stacks route
    // it locally.
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 192.0.0.0/24, IETF protocol assignments, including the 192.0.0.170/171
    // NAT64 discovery anycast pair.
    if (a === 192 && b === 0 && p[2] === 0) return true;
    if (a >= 224) return true;
    return false;
  }
  const hextets = expandHextets(raw);
  // An IPv6 literal this cannot parse is not something to fetch.
  if (!hextets) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets as [
    number, number, number, number, number, number, number, number,
  ];
  // `::` and `::1`.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 <= 1) {
    return true;
  }
  // fc00::/7 unique-local, fe80::/10 link-local, ff00::/8 multicast.
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xff00) === 0xff00) return true;
  /*
    The transition and translation prefixes, which reach a private address
    through a literal with no dot in it:

      64:ff9b::/96     NAT64 well-known prefix  -- IPv4 in the last 32 bits
      64:ff9b:1::/48   NAT64 local-use prefix   -- IPv4 per RFC 6052's /48
      2002::/16        6to4                     -- IPv4 in the first 32 bits
  */
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isBlockedAddress(dottedFromHextets(h6, h7));
  }
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0x1) {
    // RFC 6052's /48 layout puts the first two octets in the fourth hextet,
    // then a zero octet, then the third and fourth. RFC 8215 declines to fix
    // a layout for this prefix at all, so an address whose octet there is not
    // zero is not one this can reason about -- and is refused.
    const reserved = h4 >> 8;
    if (reserved !== 0) return true;
    return isBlockedAddress(
      `${(h3 >> 8) & 255}.${h3 & 255}.${h4 & 255}.${(h5 >> 8) & 255}`,
    );
  }
  if (h0 === 0x2002) return isBlockedAddress(dottedFromHextets(h1, h2));
  return false;
}

export function assertHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http(s) URLs are allowed");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) {
    throw new Error("That host is not fetchable");
  }
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    throw new Error("That host is not fetchable");
  }
  return url;
}

/**
 * The page a URL names, with the three spellings that are not a difference
 * ignored: the scheme, a leading `www.`, and a trailing slash.
 *
 * `https://www.example-city-council.test/packets/` and
 * `http://example-city-council.test/packets` are one source. The sources table
 * keys on the raw string (0002's `unique (user_id, url)`, reindexed by 0056 as
 * `sources_user_newsroom_url_key`), so as URLs those are three rows -- and the
 * scan, which sees the same page linked from a dozen different articles, will
 * happily propose all three. Usually the identity compares the host and path.
 * Tracking and other query parameters are ignored so reordered queries and
 * `utm_source` variants do not create duplicate suggestions. One bounded
 * exception preserves PrimeGov compiled-document identity: its
 * `meetingTemplateId` names a particular meeting packet, so different IDs on
 * `/Public/CompiledDocument` are different pages. Other query variants keep
 * the existing host-and-path behavior.
 *
 * Null for anything that is not a fetchable public http(s) page, so a caller
 * cannot use this to smuggle in a `javascript:` or private-host URL.
 */
export function sourceIdentity(raw: string): string | null {
  let url: URL;
  try {
    url = assertHttpUrl(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  const meetingTemplateIds = url.searchParams.getAll("meetingTemplateId");
  if (
    host.endsWith(".primegov.com") &&
    path.toLowerCase() === "/public/compileddocument" &&
    meetingTemplateIds.length === 1 &&
    /^[1-9]\d*$/.test(meetingTemplateIds[0]!)
  ) {
    return `${host}${path.toLowerCase()}?meetingTemplateId=${meetingTemplateIds[0]}`;
  }
  return `${host}${path}`;
}

/**
 * A search-results page, or a search engine's redirector. Never a source.
 *
 * The scan, the research pass and the Dark Desk all read pages they did not
 * choose -- the model was handed a search result and cites the page it landed
 * on. When it cites the result LIST instead, the row is unusable: a source has
 * to be a page the desk can fetch tomorrow and get the same thing, and a
 * results page is a different document every hour and a different one for
 * every reader. The same goes for the wrappers the engines put around their
 * results (`bing.com/ck/a?...`, `duckduckgo.com/l/?uddg=...`), which are not
 * pages at all.
 *
 * Two ways in, because either alone misses cases that happen:
 *
 *  - one of the host's labels is a search engine's name, so `google.com`,
 *    `www.google.co.uk`, `html.duckduckgo.com` and `search.brave.com` are all
 *    caught without a list of every country domain. The rule is the LABEL, not
 *    the whole host, which is why `news.google.com` is refused too -- and why
 *    `news.yahoo.com` is, deliberately: an aggregator's front page is not a
 *    page this paper can watch for its own filings. A false positive here costs
 *    a suggestion the editor can still make by hand from the Sources page, so
 *    the rule leans wide.
 *  - the path is a search endpoint AND the URL carries a `q`, which catches
 *    site search on any host (`reddit.com/r/longmont/search?q=...`,
 *    `example.gov/search?q=...`).
 *
 * A homepage or a section front is NOT a search page and is not refused here:
 * an agenda index or a newsroom front is exactly the kind of page the owner
 * wants on the watch list, and `report.ts`'s `isIndexUrl` asks the different
 * question of whether a URL is good enough to cite as a story.
 */
export function isSearchResultUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  const labels = url.hostname.toLowerCase().split(".");
  const engines = new Set([
    "google", "bing", "duckduckgo", "startpage", "ecosia", "mojeek",
    "yandex", "baidu", "qwant", "searx", "searxng", "brave", "yahoo", "yep",
  ]);
  if (labels.some((label) => engines.has(label))) return true;
  const path = url.pathname.toLowerCase().replace(/\/+$/, "");
  if (/^\/(search|results|find|suche|buscar)(\/|$)/.test(path) && url.searchParams.has("q")) {
    return true;
  }
  return false;
}

/**
 * A URL that is not a page and can never be a source.
 *
 * Cloudflare rewrites every mailto: link on a protected site to
 * `/cdn-cgi/l/email-protection#<hex>`. The scan proposed one of those as a
 * source (Dec 5 full walk, #11): seven consecutive fetches, every one a 404,
 * because the address is not a document and the hex fragment is not a page.
 * The same prefix serves challenge and beacon endpoints, none of which is
 * something the desk can read. Refuse the whole `/cdn-cgi/` tree here, at the
 * one URL rule both the source intake and the manual add read.
 */
export function isNotAPageUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  return url.pathname.toLowerCase().startsWith("/cdn-cgi/");
}

export async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Bytes(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const buf = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export { isIP };
