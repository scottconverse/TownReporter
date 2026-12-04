/*
  Scott, Dec 4 2026: "Signals to review" on the Dark Desk had no way to remove a
  signal the editor does not want. Each row is now dismissible, and Undo brings
  it back for ten seconds.

  Additive only: one nullable column per source table, nothing dropped or
  rewritten, and no row ever deleted. `frontier_items` needs no column -- it
  already has `status`, `closed_reason` and `prior_status`, and a dismissal
  uses those. A null `signal_dismissed_at` means the row is offered; a timestamp
  means the editor dismissed it and it stays out of the pile until Undo.
*/
set local lock_timeout = '3s';

alter table anomalies add column if not exists signal_dismissed_at timestamptz;
alter table source_monitors add column if not exists signal_dismissed_at timestamptz;
alter table leads add column if not exists signal_dismissed_at timestamptz;
alter table dark_signals add column if not exists signal_dismissed_at timestamptz;
alter table dark_promises add column if not exists signal_dismissed_at timestamptz;

comment on column anomalies.signal_dismissed_at is
  'When the editor dismissed this anomaly (including a Reddit tip) from Signals to review. Null means it is offered.';
comment on column source_monitors.signal_dismissed_at is
  'When the editor dismissed this monitor change from Signals to review. The monitor itself keeps running.';
comment on column leads.signal_dismissed_at is
  'When the editor hid this lead from Signals to review. The lead''s own status is untouched.';
comment on column dark_signals.signal_dismissed_at is
  'When the editor dismissed this signal from Signals to review. Null means it is offered.';
comment on column dark_promises.signal_dismissed_at is
  'When the editor dismissed this promise from Signals to review. Null means it is offered.';
