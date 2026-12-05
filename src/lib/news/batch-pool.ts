/**
 * The Queue's batch dialog reads every lead, and that read has to stay small.
 *
 * On 0.8.4 the dialog asked for `listLeads()` -- every column, every lead --
 * and on a desk of 1836 leads the server refused the response:
 * "Server function serialization exceeded its pending output limit". The
 * dialog then had no pool, filtered the editor's whole selection away and
 * said "Start 0 stories".
 *
 * These are the only fields the dialog itself uses: `id` and `headline` to
 * name the leads, `topic`, `status`, `newsworthiness` and `created_at` for
 * `suggestFocusLeads`. Nothing else ever leaves the server for this read.
 */
export type BatchPoolLead = {
  id: number;
  headline: string;
  topic: string;
  status: string;
  newsworthiness: number | null;
  created_at: string;
};

/**
 * Strip a lead row down to the batch pool's fields.
 *
 * The server reader selects only these columns; this projection is the
 * second guard, so a future edit to the query cannot widen what the browser
 * receives without this test-visible list changing too.
 */
export function toBatchPoolLead(row: BatchPoolLead & Record<string, unknown>): BatchPoolLead {
  return {
    id: row.id,
    headline: row.headline,
    topic: row.topic,
    status: row.status,
    newsworthiness: row.newsworthiness,
    created_at: row.created_at,
  };
}
