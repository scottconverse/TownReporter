/**
 * The slim readers the desk's screens use instead of `listLeads()`.
 *
 * `listLeads()` returns every column of every lead (about 30 MB on the live
 * paper), which the server refuses to serialize once a desk holds a few
 * thousand leads. Each desk screen only ever DRAWS a handful of rows and reads
 * a handful of fields from the rest, so each one gets a reader shaped to what
 * it shows:
 *
 *   - Today (`listDeskHome`): an index row per lead for the counts, plus the
 *     full rows it draws -- the top eight open and top eight held.
 *   - Import and the Queue's batch dialog (`listLeadBatchPool`): six fields.
 *   - The desk search (`listLeadSearchRows`): the six fields it searches.
 *   - Sources' kill-pattern gate (`listSourceKillCounts`): the counts, never
 *     the rows.
 *
 * The projections live here rather than in `desk.ts` so a plain `node --test`
 * can measure exactly what leaves the server for 5000 leads -- see
 * `desk-readers.test.ts`.
 */
import { openLeads, workingLeads } from "./desk-copy.ts";
import type { LeadRow } from "./types.ts";

/** How many rows Today draws in each of its two segments. */
export const DESK_HOME_ROWS = 8;

/**
 * One lead as Today's counts need it.
 *
 * `created_at` feeds "new today", `status` feeds Open / Held / printed, and
 * `article_slug` is what the segments' own "Printed" marks read. (`TodayInProgress`
 * no longer depends on it: it takes /desk/drafts' rows as the allow-list, so a
 * failed leads read cannot put a published story back in progress.) `headline`
 * is kept because the paste box's duplicate check reads it. Nothing else is
 * drawn from a lead that is not one of the rows.
 */
export type DeskHomeIndexRow = {
  id: number;
  headline: string;
  status: string;
  created_at: string;
  article_slug: string | null;
};

/** What Today's one reader sends: the index, and the rows it draws. */
export type DeskHomeData = {
  rows: DeskHomeIndexRow[];
  /** The top eight open leads, already in the order the screen sorts them. */
  open: LeadRow[];
  /** The first eight held leads, in the queue's own order. */
  held: LeadRow[];
};

export const EMPTY_DESK_HOME: DeskHomeData = { rows: [], open: [], held: [] };

/**
 * A cache value as the home shape.
 *
 * The screen hands the query's data straight in, and a DOM fixture or an older
 * cache may hold a bare array. A bare array of index rows still answers the
 * counts; there are simply no drawn rows in it, so it draws none rather than
 * failing on a shape it does not have.
 */
export function asDeskHomeData(data: unknown): DeskHomeData {
  if (
    data &&
    typeof data === "object" &&
    Array.isArray((data as DeskHomeData).rows) &&
    Array.isArray((data as DeskHomeData).open) &&
    Array.isArray((data as DeskHomeData).held)
  ) {
    return data as DeskHomeData;
  }
  if (Array.isArray(data)) {
    const rows = data.filter(
      (row): row is DeskHomeIndexRow =>
        Boolean(row) &&
        typeof row === "object" &&
        typeof (row as DeskHomeIndexRow).id === "number" &&
        typeof (row as DeskHomeIndexRow).status === "string",
    );
    return { ...EMPTY_DESK_HOME, rows };
  }
  return EMPTY_DESK_HOME;
}

export function toDeskHomeIndexRow(row: {
  id: number;
  headline: string;
  status: string;
  created_at: string;
  article_slug?: string | null;
}): DeskHomeIndexRow {
  return {
    id: row.id,
    headline: row.headline,
    status: row.status,
    created_at: row.created_at,
    article_slug: row.article_slug ?? null,
  };
}

/**
 * The top eight open leads, exactly as Today ordered them before: open work
 * (`openLeads`) sorted by the score the screen sorts by. `sort` is stable, so
 * ties keep the queue's own order.
 */
export function deskHomeOpen(all: readonly LeadRow[]): LeadRow[] {
  return openLeads(all)
    .sort((a, b) => (b.newsworthiness ?? 0) - (a.newsworthiness ?? 0))
    .slice(0, DESK_HOME_ROWS);
}

/** The first eight held leads -- held is still on the desk (see `workingLeads`). */
export function deskHomeHeld(all: readonly LeadRow[]): LeadRow[] {
  return workingLeads(all)
    .filter((lead) => lead.status === "held")
    .slice(0, DESK_HOME_ROWS);
}

/**
 * One lead as the desk search reads it: the fields the dialog prints and the
 * fields it matches the typed words against (`story_headline`, `headline`,
 * `why`, `topic`), plus the status it prints under each result.
 */
export type DeskSearchRow = {
  id: number;
  headline: string;
  story_headline: string | null;
  why: string;
  topic: string;
  status: string;
};

export function toDeskSearchRow(
  row: Omit<DeskSearchRow, "story_headline"> & { story_headline?: string | null },
): DeskSearchRow {
  return {
    id: row.id,
    headline: row.headline,
    story_headline: row.story_headline ?? null,
    why: row.why,
    topic: row.topic,
    status: row.status,
  };
}

/**
 * One lead as the Sources screen's kill-pattern gate reads it.
 *
 * `badSourceKillsBySource` sorts every row by `killed_at`, then `id`, and takes
 * the newest 500; it reads `kill_reason` and `source_urls` only to count. That
 * is why the gate can be answered without shipping a single lead to the
 * browser.
 */
export type SourceKillRow = {
  id: number;
  killed_at: string | null;
  kill_reason: string | null;
  source_urls: string | null;
};

export function toSourceKillRow(row: {
  id: number;
  killed_at?: string | null;
  kill_reason?: string | null;
  source_urls?: string | null;
}): SourceKillRow {
  return {
    id: row.id,
    killed_at: row.killed_at ?? null,
    kill_reason: row.kill_reason ?? null,
    source_urls: row.source_urls ?? null,
  };
}
