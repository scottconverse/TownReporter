/**
 * The "Agenda preview:" label: the tag the scan puts on a lead made from an
 * upcoming meeting's agenda item. Kept in its own tiny module so the matcher
 * (lead-match.ts) and lead filing can tell a preview from an ordinary lead
 * without pulling in the agenda digest reader (agenda-preview.ts) or creating
 * an import cycle between matching and digest code.
 */

/** The label the scan asks for on a lead made from an upcoming agenda item. */
export const AGENDA_PREVIEW_LABEL = "Agenda preview:";

/** True when a headline carries the agenda-preview label. */
export function isAgendaPreviewHeadline(headline: string | null | undefined): boolean {
  return /^\s*agenda\s+preview\s*[:\-\u2013\u2014]/i.test(headline ?? "");
}

/** The headline without its label, so word matching compares the item, not the tag. */
export function withoutAgendaPreviewLabel(headline: string): string {
  return headline.replace(/^\s*agenda\s+preview\s*[:\-\u2013\u2014]\s*/i, "").trim();
}

/**
 * True when EXACTLY ONE of the two headlines carries the agenda-preview label.
 *
 * The preview/news matcher route is gated on this so it can only ever change
 * how a labelled agenda preview and an ordinary news lead are compared. Two
 * ordinary leads, or two previews, go through the existing matcher untouched.
 */
export function isAgendaPreviewNewsPair(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return isAgendaPreviewHeadline(a) !== isAgendaPreviewHeadline(b);
}
