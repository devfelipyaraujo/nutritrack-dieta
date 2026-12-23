alter table public.user_app_state
  add column if not exists medications jsonb not null default '[]'::jsonb,
  add column if not exists medication_logs jsonb not null default '{}'::jsonb;
