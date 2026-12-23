alter table public.user_app_state
  add column if not exists daily_weights jsonb not null default '{}'::jsonb;
