alter table public.user_app_state
  add column if not exists workouts jsonb not null default '{}'::jsonb;
