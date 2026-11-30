-- LOCAL DEVELOPMENT ONLY. Never run this on Supabase.
--
-- Supabase provides an "auth" schema (auth.users, auth.uid()) plus the roles
-- "anon" and "authenticated". The plain Postgres container on your laptop has
-- none of these, so this file creates minimal stand-ins. That lets the same
-- migration and the same security tests run locally and on Supabase.

create schema if not exists auth;

create table if not exists auth.users (
  id          uuid primary key default gen_random_uuid(),
  email       text unique,
  created_at  timestamptz not null default now()
);

-- Same logic as Supabase: the logged-in user's id comes from the request's JWT claims.
create or replace function auth.uid()
returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

-- Marker the backend tests look for, so they never run against a real Supabase project.
create or replace function auth.is_local_stub()
returns boolean language sql as $$ select true $$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$$;

grant usage on schema auth to anon, authenticated;
