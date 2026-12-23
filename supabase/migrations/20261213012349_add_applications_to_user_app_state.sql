alter table public.user_app_state
  add column if not exists applications jsonb not null default '[]'::jsonb;
