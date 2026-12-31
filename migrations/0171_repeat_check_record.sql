/*
  The repeat check says what it did (Scott, Dec 30 2026). Additive only.
  leads.repeat_unchecked: the AI never answered for this lead, so the Queue can
  say so. scan_runs.repeat_check: every answer the check gave in that scan.
*/
set local lock_timeout = '3s';

alter table leads add column if not exists repeat_unchecked boolean not null default false;
alter table scan_runs add column if not exists repeat_check jsonb;

comment on column leads.repeat_unchecked is
  'True when the scan could not get an answer from the repeat check for this lead. It is filed anyway and the Queue says it was not checked.';
comment on column scan_runs.repeat_check is
  'What the repeat check answered for each lead of this scan, and which leads got no answer.';
