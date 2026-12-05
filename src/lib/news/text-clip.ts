/**
 * Cut stored prose at a word boundary.
 *
 * The follow-up agents cap a finding's summary at a fixed number of characters
 * before writing `finding_json`. A plain `slice` cuts mid-word: the Dec 5 full
 * walk found a stored summary ending "...cover unrelated juris" (the 240-char
 * cut in follow-up-agents.ts). A reader sees a word broken in half, and so does
 * the DB row, so the cut is made on the last space before the cap and marked
 * with an ellipsis.
 *
 * Pure and character-count based, so a test can pin it without a database.
 */

/** The mark a cut ends with. One character, so it fits inside the cap. */
export const CLIP_ELLIPSIS = "…";

/**
 * `text` unchanged when it fits in `max` characters; otherwise its first words
 * up to `max - 1` characters, trimmed, then `CLIP_ELLIPSIS`.
 *
 * A single unbroken run longer than the room is cut inside the word rather
 * than returned empty: a URL is still more useful cut than absent.
 */
export function clipAtWord(text: string, max: number): string {
  const value = String(text ?? "");
  if (!Number.isFinite(max) || max <= 0) return "";
  if (value.length <= max) return value;
  const room = Math.max(0, Math.floor(max) - CLIP_ELLIPSIS.length);
  const head = value.slice(0, room);
  const lastSpace = head.lastIndexOf(" ");
  const body = (lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd();
  return `${body}${CLIP_ELLIPSIS}`;
}
