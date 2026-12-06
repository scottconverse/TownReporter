export type TodayWorkRow = {
  id?: number;
  leadId: number;
  kind: string;
};

/**
 * The stories Today's "In progress" strip may draw.
 *
 * The strip is a view of the SAME list /desk/drafts draws, so it takes that
 * screen's own allow-list -- the lead ids `listDraftsDesk` returned -- rather
 * than deciding for itself what "still a draft" means.
 *
 * Why this matters (walk of Dec 5 2026): the strip used to close a lead off a
 * separate leads read (`status`/`article_slug`). On that day the leads read
 * failed its size limit and arrived empty, so nothing was closed and four
 * stories already published -- draft 861 among them -- were drawn again as
 * "Draft saved. Review it before publishing." The Drafts screen, which reads
 * its own rows, correctly showed one. One rule, one reader: a story is in
 * progress only while /desk/drafts lists it.
 */
export function todayInProgressJobs<T extends TodayWorkRow>(
  rows: T[],
  openLeadIds: ReadonlySet<number>,
): T[] {
  const latest = new Map<number, T>();
  for (const row of rows) {
    if (row.kind !== "draft" && row.kind !== "reconcile") continue;
    const prior = latest.get(row.leadId);
    if (!prior || (row.id ?? 0) > (prior.id ?? 0)) latest.set(row.leadId, row);
  }
  return [...latest.values()].filter(
    (row) => row.leadId > 0 && openLeadIds.has(row.leadId),
  );
}

/** The lead ids /desk/drafts lists, which is exactly the set Today may draw. */
export function todayOpenDraftLeadIds(
  drafts: { lead_id: number }[],
): Set<number> {
  return new Set(drafts.map((draft) => draft.lead_id));
}
