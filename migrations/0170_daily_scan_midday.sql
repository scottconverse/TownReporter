/*
  Optional second (midday) daily scan. Additive only: the original
  daily_scan_reservations table and its one-row-per-newsroom-per-day constraint
  stay untouched, so the previous build can keep using its main-slot insert.
  The midday slot gets its own reservation table, with the same receipt shape
  and one row per newsroom per local day. Both policy flags default OFF.
*/
set local lock_timeout = '3s';

create table if not exists daily_scan_midday_reservations (
  id serial primary key,
  newsroom_id integer not null references newsrooms(id),
  local_day date not null,
  status text not null default 'queued',
  policy_revision integer not null,
  policy_snapshot jsonb not null,
  source_snapshot jsonb not null,
  model_snapshot jsonb not null,
  scan_run_id integer unique,
  desk_job_id integer unique,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique(newsroom_id, local_day)
);

create unique index if not exists daily_scan_midday_one_open_per_newsroom
  on daily_scan_midday_reservations(newsroom_id)
  where status in ('queued', 'running');

alter table daily_scan_policies
  add column if not exists second_enabled boolean not null default false,
  add column if not exists second_local_time text not null default '12:00',
  add column if not exists second_source_cap integer not null default 40;
