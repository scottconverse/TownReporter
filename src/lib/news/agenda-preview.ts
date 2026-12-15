/**
 * An upcoming meeting's agenda, boiled down to the items worth a lead.
 *
 * The scan shows the model a short head of each page (800 to 2,800 characters,
 * and a share of 6,000 when a page carries documents). A council agenda opens
 * with the call to order, the pledge and the consent calendar; the ordinance on
 * first reading is item 9K, thousands of characters down. The model saw the
 * calendar and the preamble and said so ("calendar and standing-page material"),
 * so no agenda item ever became a lead, and meeting leads only came after the
 * meeting, from a transcript.
 *
 * This reads the whole agenda text and keeps the lines that are items, with the
 * lines that explain them, dropping ceremony. The scan adds the result to the
 * source's block as "AGENDA ITEMS", so the item is in front of the model whether
 * or not the agenda changed since the last read. Pure and deterministic: no
 * model, no network.
 */

/** An agenda line that opens an item: "9K.", "9.K", "Item 9K,", "12)", "B.", "7.2". */
const ITEM_START =
  /^\s*(?:(?:agenda\s+)?item\s+)?(?:\d{1,2}(?:\.\d{1,2}|\.?[A-Za-z])?[.):,]?|[A-Za-z][.)])\s+\S/i;

/** What makes an item worth a lead: a decision on law, money, land or people. */
const SUBSTANTIVE =
  /(?:\b(?:ordinance|bill\s+for|first\s+reading|second\s+reading|public\s+hearing|resolution|agreement|incentive|contract|appropriat\w*|budget|tax(?:es)?|fees?|rates?|rezon\w*|annex\w*|zoning|land\s+use|development|subdivision|variance|license|appoint\w*|reappoint\w*|nominat\w*|board\s+and\s+commission|bond|loan|grant|lease|purchase|acquisition|easement|moratorium|charter|election|ballot|vote)|\$\s?\d)/i;

/** Ceremony and housekeeping: never an item on its own. */
const CEREMONY =
  /^\W*(?:item\s+)?\w{0,4}[.):]?\s*(?:call\s+to\s+order|roll\s+call|pledge|invocation|moment\s+of|land\s+acknowledg\w*|approval\s+of\s+(?:the\s+)?(?:agenda|minutes)|adopt(?:ion)?\s+of\s+(?:the\s+)?(?:agenda|minutes)|approve\s+(?:the\s+)?(?:agenda|minutes)|public\s+(?:invited|comment)|announcements?|adjourn\w*|recess|proclamations?|presentations?|executive\s+session|reports?\b|staff\s+comments?|council\s+comments?|future\s+agenda|city\s+manager'?s?\s+report|minutes\b)/i;

/** The most characters of one item kept (its title and the lines explaining it). */
const ITEM_CHARS = 420;

export type AgendaDigest = {
  /** The text to show the model; empty when the page is not an agenda. */
  text: string;
  /** How many items were kept. */
  items: number;
};

/** True when a page is an agenda: it says so near the top and lists items. */
export function looksLikeMeetingAgenda(url: string, text: string): boolean {
  const head = text.slice(0, 1500);
  const says = /\bagenda\b/i.test(head) || /agenda|meeting\?|compileddocument/i.test(url);
  if (!says) return false;
  let items = 0;
  for (const line of text.split(/\r?\n/)) {
    if (ITEM_START.test(line) && ++items >= 4) return true;
  }
  return false;
}

function tidy(line: string): string {
  return line.replace(/\s+/g, " ").trim();
}

/**
 * Keep the substantive items of an agenda, in order. `maxChars` bounds the
 * result; the opening lines (body and date) always lead it.
 */
export function agendaDigest(url: string, text: string, maxChars = 3500): AgendaDigest {
  if (!looksLikeMeetingAgenda(url, text)) return { text: "", items: 0 };
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, ""));
  const first = lines.findIndex((l) => ITEM_START.test(l));
  const header = lines
    .slice(0, Math.max(0, first))
    .map(tidy)
    .filter(Boolean)
    .join(" ")
    .slice(0, 300);
  type Item = { title: string; body: string[] };
  const items: Item[] = [];
  let current: Item | null = null;
  for (const raw of lines.slice(Math.max(0, first))) {
    if (!raw.trim()) continue;
    if (ITEM_START.test(raw)) {
      current = { title: tidy(raw), body: [] };
      items.push(current);
    } else if (current) {
      current.body.push(tidy(raw));
    }
  }
  const kept: string[] = [];
  let used = header.length + 1;
  let count = 0;
  for (const item of items) {
    const whole = `${item.title} ${item.body.join(" ")}`.trim();
    const substantive = SUBSTANTIVE.test(whole);
    if (!substantive) continue;
    // A ceremonial title wins only when nothing in the item names a decision.
    if (CEREMONY.test(item.title) && !SUBSTANTIVE.test(item.title)) continue;
    const entry = (item.body.length ? `${item.title} ${item.body.join(" ")}` : item.title).slice(0, ITEM_CHARS);
    if (used + entry.length + 1 > maxChars) break;
    kept.push(entry);
    used += entry.length + 1;
    count += 1;
  }
  if (!count) return { text: "", items: 0 };
  return { text: [header, ...kept].filter(Boolean).join("\n"), items: count };
}

export {
  AGENDA_PREVIEW_LABEL,
  isAgendaPreviewHeadline,
  isAgendaPreviewNewsPair,
  withoutAgendaPreviewLabel,
} from "./agenda-preview-label.ts";

/** Month names and common abbreviations accepted in an agenda heading. */
const AGENDA_MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function agendaIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The meeting date in an agenda digest's heading as YYYY-MM-DD, or null when
 * the heading does not carry a full, valid date. A date without a year is
 * deliberately not guessed: both the past-meeting guard and the daily re-show
 * rest on this value being real.
 */
export function agendaMeetingDate(header: string): string | null {
  const text = header ?? "";
  let match = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (match) {
    const iso = agendaIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (iso) return iso;
  }
  match = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
  if (match) {
    const month = AGENDA_MONTHS[match[1]!.toLowerCase()];
    if (month) {
      const iso = agendaIsoDate(Number(match[3]), month, Number(match[2]));
      if (iso) return iso;
    }
  }
  match = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
  if (match) {
    const month = AGENDA_MONTHS[match[2]!.toLowerCase()];
    if (month) {
      const iso = agendaIsoDate(Number(match[3]), month, Number(match[1]));
      if (iso) return iso;
    }
  }
  match = text.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\b/);
  if (match) {
    const iso = agendaIsoDate(Number(match[3]), Number(match[1]), Number(match[2]));
    if (iso) return iso;
  }
  return null;
}

/** One agenda document inside the combined AGENDA ITEMS string carried by a scan source. */
export type AgendaDigestBlock = {
  url: string;
  header: string;
  meetingDate: string | null;
  items: string[];
};

/**
 * Split the scan's combined AGENDA ITEMS text back into the agenda documents
 * it came from. The writer in desk.ts emits `AGENDA <url>` before each digest;
 * each digest has its heading on the first line and one kept item per line.
 */
export function parseAgendaDigestBlocks(raw: string | null | undefined): AgendaDigestBlock[] {
  const blocks: AgendaDigestBlock[] = [];
  let current: { url: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const lines = current.lines.map((line) => line.trim()).filter(Boolean);
    const header = lines[0] ?? "";
    blocks.push({
      url: current.url,
      header,
      meetingDate: agendaMeetingDate(header),
      items: lines.slice(1),
    });
  };
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    const start = line.match(/^\s*AGENDA\s+(https?:\/\/\S+)\s*$/i);
    if (start) {
      flush();
      current = { url: start[1]!, lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  flush();
  return blocks.filter((block) => block.url && (block.header || block.items.length > 0));
}

/** Rebuild the AGENDA ITEMS text from parsed blocks (used when only upcoming agendas should be re-shown). */
export function formatAgendaDigestBlocks(blocks: readonly AgendaDigestBlock[]): string {
  return blocks
    .map((block) => [`AGENDA ${block.url}`, block.header, ...block.items].filter(Boolean).join("\n"))
    .join("\n\n");
}

/** The calendar day (YYYY-MM-DD) of an instant in the paper's timezone. */
export function localDayInTimeZone(date: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
