create table if not exists public.user_app_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  schema_version integer not null default 2,
  onboarding_completed boolean not null default false,
  profile jsonb not null default '{}'::jsonb,
  foods jsonb not null default '[]'::jsonb,
  meals jsonb not null default '[]'::jsonb,
  hydration jsonb not null default '{}'::jsonb,
  weights jsonb not null default '[]'::jsonb,
  assessments jsonb not null default '[]'::jsonb,
  settings jsonb not null default '{}'::jsonb,
  client_updated_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.user_app_state is 'NutriTrack Pro per-user cloud synced application state (RLS restricted to owner).';

alter table public.user_app_state enable row level security;

revoke all on table public.user_app_state from anon, public;
grant select, insert, update, delete on table public.user_app_state to authenticated;

create policy "user_app_state_select_own"
  on public.user_app_state
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "user_app_state_insert_own"
  on public.user_app_state
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "user_app_state_update_own"
  on public.user_app_state
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "user_app_state_delete_own"
  on public.user_app_state
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.handle_user_app_state_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_user_app_state_updated_at on public.user_app_state;
create trigger trg_user_app_state_updated_at
  before update on public.user_app_state
  for each row
  execute function public.handle_user_app_state_updated_at();
