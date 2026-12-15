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

/** The label the scan asks for on a lead made from an upcoming agenda item. */
export const AGENDA_PREVIEW_LABEL = "Agenda preview:";

/** True when a headline carries the agenda-preview label. */
export function isAgendaPreviewHeadline(headline: string | null | undefined): boolean {
  return /^\s*agenda\s+preview\s*[:\-–—]/i.test(headline ?? "");
}

/** The headline without its label, so word matching compares the item, not the tag. */
export function withoutAgendaPreviewLabel(headline: string): string {
  return headline.replace(/^\s*agenda\s+preview\s*[:\-–—]\s*/i, "").trim();
}
