create table if not exists relay_settings (
  key text primary key,
  value text not null
);

create table if not exists relay_rooms (
  room_id text primary key,
  token text not null,
  state text not null,
  updated_at bigint not null
);
