create table if not exists metric_events (
  id bigserial primary key,
  occurred_at timestamptz not null default now(),
  day date not null,
  visitor_hash text not null,
  session_key text not null,
  event_type text not null,
  platform text not null,
  install_mode text not null,
  dedupe_key text not null,
  unique (dedupe_key)
);

create index if not exists metric_events_day_idx on metric_events (day);
create index if not exists metric_events_type_idx on metric_events (event_type);
create index if not exists metric_events_visitor_idx on metric_events (visitor_hash);
