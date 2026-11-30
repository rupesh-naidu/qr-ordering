-- =====================================================================
-- Day 2 migration: link tables to logged-in users and lock the data down.
-- Run once in the Supabase SQL Editor (after schema.sql and seed.sql).
-- Safe to run again: every statement can be repeated.
--
-- The security model, in plain words
--   * Customers never talk to the database directly. They use the backend.
--   * The backend connects as the database owner, which bypasses row-level
--     security, and checks roles itself before every write.
--   * Logged-in staff and owners may READ their own restaurant's data
--     directly (this is what Supabase Realtime uses for live screens).
--   * Nobody can WRITE through the Supabase API. All writes go via the backend.
--   * Not logged in (anon) means no access to any table.
-- =====================================================================

-- ---------- 1) Link users to restaurants ------------------------------
alter table restaurants drop constraint if exists restaurants_owner_fk;
alter table restaurants
  add constraint restaurants_owner_fk
  foreign key (owner_id) references auth.users (id) on delete set null;

alter table restaurant_staff drop constraint if exists restaurant_staff_user_fk;
alter table restaurant_staff
  add constraint restaurant_staff_user_fk
  foreign key (user_id) references auth.users (id) on delete cascade;

-- ---------- 2) Helper functions used by the policies ------------------
-- They live in a separate "app" schema so the Supabase API does not expose them.
-- "security definer" lets them read restaurants / restaurant_staff without
-- triggering those tables' own policies (which would loop forever).
create schema if not exists app;

create or replace function app.is_owner(rid uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from restaurants r
    where r.id = rid and r.owner_id = auth.uid()
  )
$$;

create or replace function app.is_member(rid uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select app.is_owner(rid)
      or exists (
           select 1 from restaurant_staff s
           where s.restaurant_id = rid and s.user_id = auth.uid()
         )
$$;

revoke all on schema app from public;
revoke execute on all functions in schema app from public;
grant usage on schema app to authenticated;
grant execute on function app.is_owner(uuid), app.is_member(uuid) to authenticated;

-- ---------- 3) Turn row-level security on everywhere -------------------
alter table restaurants       enable row level security;
alter table restaurant_staff  enable row level security;
alter table tables            enable row level security;
alter table dishes            enable row level security;
alter table dish_variants     enable row level security;
alter table order_counters    enable row level security;   -- no policy: nobody but the backend
alter table orders            enable row level security;
alter table order_items       enable row level security;
alter table order_item_edits  enable row level security;
alter table order_events      enable row level security;
alter table menu_uploads      enable row level security;
alter table chat_logs         enable row level security;

-- ---------- 4) Read policies (members of that restaurant only) ---------
drop policy if exists "members read restaurant" on restaurants;
create policy "members read restaurant" on restaurants
  for select to authenticated
  using (app.is_member(id));

-- Everyone sees their own staff row; the owner sees the whole team.
drop policy if exists "read staff" on restaurant_staff;
create policy "read staff" on restaurant_staff
  for select to authenticated
  using (user_id = auth.uid() or app.is_owner(restaurant_id));

drop policy if exists "members read tables" on tables;
create policy "members read tables" on tables
  for select to authenticated
  using (app.is_member(restaurant_id));

drop policy if exists "members read dishes" on dishes;
create policy "members read dishes" on dishes
  for select to authenticated
  using (app.is_member(restaurant_id));

drop policy if exists "members read variants" on dish_variants;
create policy "members read variants" on dish_variants
  for select to authenticated
  using (exists (
    select 1 from dishes d
    where d.id = dish_variants.dish_id and app.is_member(d.restaurant_id)
  ));

-- Waiter, kitchen and owner all read every order of their restaurant. The
-- screens filter by status themselves. (Narrowing by status here would stop
-- Supabase Realtime from sending "order left your list" events.)
drop policy if exists "members read orders" on orders;
create policy "members read orders" on orders
  for select to authenticated
  using (app.is_member(restaurant_id));

drop policy if exists "members read order items" on order_items;
create policy "members read order items" on order_items
  for select to authenticated
  using (exists (
    select 1 from orders o
    where o.id = order_items.order_id and app.is_member(o.restaurant_id)
  ));

drop policy if exists "members read item edits" on order_item_edits;
create policy "members read item edits" on order_item_edits
  for select to authenticated
  using (exists (
    select 1 from orders o
    where o.id = order_item_edits.order_id and app.is_member(o.restaurant_id)
  ));

drop policy if exists "members read order events" on order_events;
create policy "members read order events" on order_events
  for select to authenticated
  using (exists (
    select 1 from orders o
    where o.id = order_events.order_id and app.is_member(o.restaurant_id)
  ));

-- Owner-only data.
drop policy if exists "owner reads uploads" on menu_uploads;
create policy "owner reads uploads" on menu_uploads
  for select to authenticated
  using (app.is_owner(restaurant_id));

drop policy if exists "owner reads chat logs" on chat_logs;
create policy "owner reads chat logs" on chat_logs
  for select to authenticated
  using (app.is_owner(restaurant_id));

-- ---------- 5) Privileges: read-only for logged-in users, nothing for anon
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;

grant usage on schema public to anon, authenticated;
grant select on
  restaurants, restaurant_staff, tables, dishes, dish_variants,
  orders, order_items, order_item_edits, order_events,
  menu_uploads, chat_logs
to authenticated;

-- The database functions from schema.sql are internal. Without this, anyone
-- with the public API key could call them through the Supabase API.
revoke execute on function next_order_number(uuid)      from public, anon, authenticated;
revoke execute on function enforce_order_transition()   from public, anon, authenticated;
revoke execute on function log_order_status()           from public, anon, authenticated;
revoke execute on function enforce_items_frozen()       from public, anon, authenticated;

-- ---------- 6) Live updates for the waiter and kitchen screens ---------
-- Supabase has a publication called supabase_realtime. Locally it does not
-- exist, so the block does nothing there.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.orders;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.order_items;
    exception when duplicate_object then null;
    end;
  end if;
end
$$;
