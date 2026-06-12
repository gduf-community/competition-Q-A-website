alter table competition
  add column if not exists sub_tracks_json jsonb not null default '[]'::jsonb;
