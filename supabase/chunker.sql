-- Daily Chunker — sync across your devices, and weight and body fat from Apple Health.
-- Run this once in your Supabase project (the same one Bibliophile uses):
-- SQL Editor → New query → paste → Run. It's safe to run again, and it doesn't touch Bibliophile's tables.
--
-- Each task, habit and your settings are one row, owned by you.
-- Row-level security means each signed-in person can only ever read or change their own rows.

create table if not exists public.chunker_records (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null,
  id         text        not null check (char_length(id) between 1 and 100),
  data       jsonb       check (data is null or pg_column_size(data) < 256000),
  deleted    boolean     not null default false,
  client_at  timestamptz not null default now(),  -- when the change was made on the device
  updated_at timestamptz not null default now(),  -- when the server received it (set below)
  primary key (user_id, kind, id)
);
-- What a row can be: tasks, habits, settings, planner days and weigh-ins.
alter table public.chunker_records drop constraint if exists chunker_records_kind_check;
alter table public.chunker_records add constraint chunker_records_kind_check
  check (kind in ('task', 'habit', 'settings', 'day', 'body', 'job'));

create index if not exists chunker_records_user_updated on public.chunker_records (user_id, updated_at);

create or replace function public.chunker_records_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists chunker_records_touch on public.chunker_records;
create trigger chunker_records_touch before insert or update on public.chunker_records
  for each row execute function public.chunker_records_touch();

alter table public.chunker_records enable row level security;
drop policy if exists "own chunker records" on public.chunker_records;
create policy "own chunker records" on public.chunker_records for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.chunker_records from anon;
grant select, insert, update, delete on public.chunker_records to authenticated;

-- =====================================================================
-- Apple Health, through an Apple Shortcut.
-- The app makes a private "Health key" and stores only its fingerprint here. The Shortcut sends the
-- key with your weight and body fat; the key can do nothing except add those two numbers for you.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.chunker_health_keys (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  key_hash   text not null unique,
  created_at timestamptz not null default now()
);
alter table public.chunker_health_keys enable row level security;
revoke all on public.chunker_health_keys from anon, authenticated;

create or replace function public.chunker_set_health_key(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if char_length(coalesce(p_key, '')) < 24 then raise exception 'That key is too short'; end if;
  insert into public.chunker_health_keys (user_id, key_hash)
  values (auth.uid(), encode(extensions.digest(p_key, 'sha256'), 'hex'))
  on conflict (user_id) do update set key_hash = excluded.key_hash, created_at = now();
end $$;
revoke execute on function public.chunker_set_health_key(text) from public, anon;
grant execute on function public.chunker_set_health_key(text) to authenticated;

-- Numbers arrive as text so "72.4 kg", "72,4" or "0.18" (Health's body fat) all work.
create or replace function public.chunker_log_body(p_key text, p_kg text default null, p_fat text default null, p_date text default null)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid;
  d date := coalesce(nullif(p_date, '')::date, (now() at time zone 'Europe/London')::date);
  kg numeric := replace(substring(coalesce(p_kg, '') from '[0-9]+(?:[.,][0-9]+)?'), ',', '.')::numeric;
  fat numeric := replace(substring(coalesce(p_fat, '') from '[0-9]+(?:[.,][0-9]+)?'), ',', '.')::numeric;
  data jsonb;
begin
  select user_id into uid from public.chunker_health_keys
   where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  if uid is null then raise exception 'Unknown Health key'; end if;
  if fat is not null and fat < 1 then fat := fat * 100; end if;  -- Health gives 0.18 for 18 %
  if kg is not null and (kg < 20 or kg > 400) then kg := null; end if;
  if fat is not null and (fat < 2 or fat > 70) then fat := null; end if;
  data := jsonb_strip_nulls(jsonb_build_object('kg', round(kg, 1), 'fat', round(fat, 1)));
  if data = '{}'::jsonb then return 'nothing to log'; end if;
  insert into public.chunker_records (user_id, kind, id, data, deleted, client_at)
  values (uid, 'body', d::text, data, false, now())
  on conflict (user_id, kind, id) do update
    set data = coalesce(public.chunker_records.data, '{}'::jsonb) || excluded.data, deleted = false, client_at = now();
  return 'saved';
end $$;
revoke execute on function public.chunker_log_body(text, text, text, text) from public;
grant execute on function public.chunker_log_body(text, text, text, text) to anon, authenticated;

-- =====================================================================
-- Claude connector: talk to Claude, and Claude plans your day in Daily Chunker.
-- The app makes a private "connector key" and stores only its fingerprint here. The connector
-- (the chunker-mcp edge function) sends the key with every request; these functions check it and
-- only ever read or write that person's Daily Chunker rows. Settings can't be changed this way.
-- =====================================================================

create table if not exists public.chunker_mcp_keys (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  key_hash   text not null unique,
  created_at timestamptz not null default now()
);
alter table public.chunker_mcp_keys enable row level security;
revoke all on public.chunker_mcp_keys from anon, authenticated;

create or replace function public.chunker_set_mcp_key(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if char_length(coalesce(p_key, '')) < 44 then raise exception 'That key is too short'; end if;
  insert into public.chunker_mcp_keys (user_id, key_hash)
  values (auth.uid(), encode(extensions.digest(p_key, 'sha256'), 'hex'))
  on conflict (user_id) do update set key_hash = excluded.key_hash, created_at = now();
end $$;
revoke execute on function public.chunker_set_mcp_key(text) from public, anon;
grant execute on function public.chunker_set_mcp_key(text) to authenticated;

create or replace function public.chunker_mcp_user(p_key text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid;
begin
  select user_id into uid from public.chunker_mcp_keys
   where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  if uid is null then raise exception 'Unknown connector key'; end if;
  return uid;
end $$;
revoke execute on function public.chunker_mcp_user(text) from public, anon, authenticated;

create or replace function public.chunker_mcp_check(p_key text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.chunker_mcp_user(p_key);
  return true;
end $$;

create or replace function public.chunker_mcp_read(p_key text)
returns table (kind text, id text, data jsonb)
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := public.chunker_mcp_user(p_key);
begin
  return query select r.kind, r.id, r.data from public.chunker_records r
   where r.user_id = uid and not r.deleted and r.data is not null;
end $$;

create or replace function public.chunker_mcp_write(p_key text, p_rows jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := public.chunker_mcp_user(p_key);
  n integer;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 50 then raise exception 'Send up to 50 rows'; end if;
  insert into public.chunker_records (user_id, kind, id, data, deleted, client_at)
  select uid, r->>'kind', r->>'id', r->'data', false, now()
    from jsonb_array_elements(p_rows) r
   where r->>'kind' in ('task', 'habit', 'day', 'body', 'job') and jsonb_typeof(r->'data') = 'object'
  on conflict (user_id, kind, id) do update
    set data = excluded.data, deleted = false, client_at = now();
  get diagnostics n = row_count;
  -- removing a task: the row is kept but marked deleted, the same way the app syncs a deletion
  update public.chunker_records c set data = null, deleted = true, client_at = now()
    from jsonb_array_elements(p_rows) r
   where (r->>'deleted')::boolean is true and r->>'kind' in ('task', 'job')
     and c.user_id = uid and c.kind = r->>'kind' and c.id = r->>'id';
  return n;
end $$;
revoke execute on function public.chunker_mcp_check(text) from public;
revoke execute on function public.chunker_mcp_read(text) from public;
revoke execute on function public.chunker_mcp_write(text, jsonb) from public;
grant execute on function public.chunker_mcp_check(text) to anon, authenticated;
grant execute on function public.chunker_mcp_read(text) to anon, authenticated;
grant execute on function public.chunker_mcp_write(text, jsonb) to anon, authenticated;

-- Which links (Claude connector, Apple Health) this account already has, so every device can show "Connected".
create or replace function public.chunker_link_status()
returns json language plpgsql stable security definer set search_path to '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  return json_build_object(
    'claude', (select created_at from public.chunker_mcp_keys where user_id = auth.uid()),
    'health', (select created_at from public.chunker_health_keys where user_id = auth.uid())
  );
end $$;
revoke all on function public.chunker_link_status() from public, anon;
grant execute on function public.chunker_link_status() to authenticated;

-- Apple Health can also send steps (the day's total); see supabase/functions/chunker-health.
-- chunker_log_body(p_key, p_kg, p_fat, p_date, p_steps): applied as migration "chunker_log_body_steps".
-- Migration "chunker_log_body_steps_through_day": today's steps also keep each reading as [minute, steps] in data.stepsAt (max 96), so Progress can draw the day as a line.

-- Garmin (Body tab): applied as migrations "chunker_garmin" and "chunker_garmin_code".
-- kind 'garmin' rows (one per day) are written by .github/workflows/garmin.yml → scripts/garmin_pull.py
-- through chunker_log_garmin(p_key, p_days, p_tokens, p_error), checked against chunker_garmin_keys.
-- chunker_garmin_tokens / chunker_garmin_wait / chunker_garmin_code (job side, key-checked) and
-- chunker_set_garmin_key / chunker_set_garmin_code (signed-in app) complete it; chunker_link_status adds garmin.
