alter table public.user_app_state
  add column if not exists cardio_sessions jsonb not null default '[]'::jsonb,
  add column if not exists workout_templates jsonb not null default '[]'::jsonb,
  add column if not exists strength_sessions jsonb not null default '[]'::jsonb;
