/** The three routine editions that are links in the events band, never story slots. */
export const ROUTINE_CHANNELS = ["today", "weekend", "deadlines"] as const;
export type RoutineChannel = (typeof ROUTINE_CHANNELS)[number];

export function isRoutineRoundupChannel(value: unknown): value is RoutineChannel {
  return typeof value === "string" && (ROUTINE_CHANNELS as readonly string[]).includes(value);
}

export type RoundupCandidate = {
  id: number;
  slug: string;
  headline: string;
  dek: string;
  publishedAt: string;
  channel: string;
  /** The edition's own local issue date (YYYY-MM-DD); the weekend freshness rule needs it. */
  issueDate?: string;
};

function dayInstant(localDate: string | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate ?? "");
  if (!match) return null;
  const instant = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return Number.isNaN(instant.valueOf()) || instant.toISOString().slice(0, 10) !== localDate
    ? null
    : instant;
}

/**
 * A weekend roundup is a current-edition link only from its Friday through that
 * Sunday, in the newsroom's own calendar. `today` must already be the paper's
 * local date (see `paperLocalDate`), never the server's UTC date: a Sunday 11 pm
 * Mountain view is already Monday in UTC and must still show the link.
 *
 * The issue date is the Friday the edition was made for. Outside Friday-Sunday,
 * or in any later week, the link is hidden; the story stays public at its URL.
 */
export function weekendRoundupIsCurrent(issueDate: string | undefined, today: string): boolean {
  const issued = dayInstant(issueDate);
  const now = dayInstant(today);
  if (!issued || !now) return false;
  const todayDay = now.getUTCDay();
  if (todayDay !== 5 && todayDay !== 6 && todayDay !== 0) return false;
  const friday = new Date(now);
  friday.setUTCDate(now.getUTCDate() - ((todayDay - 5 + 7) % 7));
  return issued.getTime() === friday.getTime();
}

export type ReaderRoundup = {
  slug: string;
  headline: string;
  dek: string;
  channel: RoutineChannel;
};

/**
 * The newest published story in each routine channel, at most one per channel
 * and at most three in all. The server asks for one newest row per channel;
 * keeping the pick pure makes the "newest, not merely first" rule testable.
 *
 * When `today` (the paper's local date) is given, a weekend roundup is dropped
 * unless it is the Friday issue of the current weekend: the band promises the
 * current edition, and a month-old "This weekend" card reads as a live one.
 * Today and deadlines links are never age-filtered.
 */
export function latestRoundups(
  rows: readonly RoundupCandidate[],
  today?: string,
): ReaderRoundup[] {
  const chosen: ReaderRoundup[] = [];
  const usedSlugs = new Set<string>();
  for (const channel of ROUTINE_CHANNELS) {
    const newest = rows
      .filter(
        (row) =>
          isRoutineRoundupChannel(row.channel) &&
          row.channel === channel &&
          row.headline.trim() &&
          !usedSlugs.has(row.slug) &&
          (today === undefined ||
            channel !== "weekend" ||
            weekendRoundupIsCurrent(row.issueDate, today)),
      )
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id)[0];
    if (!newest) continue;
    chosen.push({
      slug: newest.slug,
      headline: newest.headline,
      dek: newest.dek,
      channel,
    });
    usedSlugs.add(newest.slug);
  }
  return chosen.slice(0, ROUTINE_CHANNELS.length);
}
