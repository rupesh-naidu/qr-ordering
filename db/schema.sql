-- =====================================================================
-- QR dine-in ordering platform: database schema (Day 1)
-- Works on plain Postgres 16 (Docker) and on Supabase (paste into the
-- SQL editor). Prices are integers in minor units (paise), never floats.
--
-- Day 2 adds: foreign keys to auth.users and row-level security.
-- =====================================================================

-- ---------- Types -----------------------------------------------------
create type staff_role as enum ('waiter', 'kitchen');

create type order_status as enum (
  'placed', 'accepted', 'preparing', 'ready', 'served',
  'declined', 'cancelled'
);

-- ---------- Restaurants and staff ------------------------------------
create table restaurants (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique
              check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text not null,
  currency    text not null default 'INR',
  timezone    text not null default 'Asia/Kolkata',
  is_open     boolean not null default true,
  owner_id    uuid unique,           -- one owner per restaurant (auth user id)
  created_at  timestamptz not null default now()
);

create table restaurant_staff (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references restaurants(id) on delete cascade,
  user_id        uuid not null,      -- auth user id (FK added on Day 2)
  role           staff_role not null,
  created_at     timestamptz not null default now(),
  unique (restaurant_id, user_id)
);
create index idx_staff_user on restaurant_staff(user_id);

create table tables (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references restaurants(id) on delete cascade,
  table_number   integer not null check (table_number > 0),
  qr_secret      text not null default replace(gen_random_uuid()::text, '-', ''),
  created_at     timestamptz not null default now(),
  unique (restaurant_id, table_number)
);

-- ---------- Menu ------------------------------------------------------
create table dishes (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references restaurants(id) on delete cascade,
  name           text not null,
  category       text not null default 'Other',
  description    text,
  tags           text[] not null default '{}',   -- e.g. {vegetarian,spicy}
  -- NULL = allergens unknown (the bot must say "ask staff");
  -- empty array = known to have none.
  allergens      text[],
  is_bestseller  boolean not null default false,
  is_available   boolean not null default true,
  created_at     timestamptz not null default now(),
  unique (restaurant_id, name)
);
create index idx_dishes_restaurant on dishes(restaurant_id, category);
create index idx_dishes_tags on dishes using gin (tags);

create table dish_variants (
  id        uuid primary key default gen_random_uuid(),
  dish_id   uuid not null references dishes(id) on delete cascade,
  label     text,                                  -- 'small' / 'large' / NULL
  price     integer not null check (price >= 0),   -- paise
  created_at timestamptz not null default now()
);
-- one variant per (dish, label); NULL label counts as one "default" variant
create unique index uq_variant_label on dish_variants (dish_id, coalesce(label, ''));

-- ---------- Orders ----------------------------------------------------
-- Per-restaurant, per-day counter used to hand out order numbers safely.
create table order_counters (
  restaurant_id  uuid not null references restaurants(id) on delete cascade,
  order_date     date not null,
  last_number    integer not null default 0,
  primary key (restaurant_id, order_date)
);

create table orders (
  id                 uuid primary key default gen_random_uuid(),
  restaurant_id      uuid not null references restaurants(id) on delete cascade,
  table_id           uuid not null references tables(id),
  order_date         date not null,
  order_number       integer not null,
  status             order_status not null default 'placed',
  edited_by_waiter   boolean not null default false,
  customer_note      text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (restaurant_id, order_date, order_number)
);
create index idx_orders_queue on orders(restaurant_id, status, created_at);

create table order_items (
  id                uuid primary key default gen_random_uuid(),
  order_id          uuid not null references orders(id) on delete cascade,
  dish_id           uuid not null references dishes(id),
  variant_id        uuid not null references dish_variants(id),
  dish_name         text not null,       -- copied at order time
  variant_label     text,                -- copied at order time
  quantity          integer not null check (quantity between 1 and 50),
  item_note         text,
  price_at_order    integer not null check (price_at_order >= 0)  -- paise, per unit
);
create index idx_order_items_order on order_items(order_id);

-- What the waiter changed while the order was still pending.
create table order_item_edits (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references orders(id) on delete cascade,
  edited_by   uuid,
  action      text not null check (action in ('added', 'removed', 'changed')),
  before      jsonb,
  after       jsonb,
  edited_at   timestamptz not null default now()
);
create index idx_item_edits_order on order_item_edits(order_id);

-- Every status change, written automatically by a trigger.
create table order_events (
  id           uuid primary key default gen_random_uuid(),
  order_id     uuid not null references orders(id) on delete cascade,
  from_status  order_status,
  to_status    order_status not null,
  changed_by   uuid,
  role         text,
  changed_at   timestamptz not null default now()
);
create index idx_order_events_order on order_events(order_id, changed_at);

-- ---------- Supporting tables ----------------------------------------
create table menu_uploads (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references restaurants(id) on delete cascade,
  file_path      text not null,
  status         text not null default 'pending'
                 check (status in ('pending', 'previewed', 'applied', 'failed')),
  error_report   jsonb,
  created_at     timestamptz not null default now()
);

create table chat_logs (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references restaurants(id) on delete cascade,
  session_id     text not null,
  provider       text,
  model          text,
  message        text not null,
  response       text,
  latency_ms     integer,
  tokens_in      integer,
  tokens_out     integer,
  tool_called    text,
  created_at     timestamptz not null default now()
);
create index idx_chat_logs_restaurant on chat_logs(restaurant_id, created_at);

-- =====================================================================
-- Functions and triggers: the rules that must never be broken
-- =====================================================================

-- 1) Order numbers: sequential per restaurant per local day, safe when
--    two orders arrive at the same moment (the upsert locks the row).
create or replace function next_order_number(p_restaurant uuid)
returns table (out_order_date date, out_order_number integer)
language plpgsql as $$
declare
  v_tz   text;
  v_date date;
  v_num  integer;
begin
  select timezone into v_tz from restaurants where id = p_restaurant;
  if v_tz is null then
    raise exception 'restaurant % not found', p_restaurant;
  end if;
  v_date := (now() at time zone v_tz)::date;

  insert into order_counters as c (restaurant_id, order_date, last_number)
  values (p_restaurant, v_date, 1)
  on conflict (restaurant_id, order_date)
  do update set last_number = c.last_number + 1
  returning c.last_number into v_num;

  return query select v_date, v_num;
end;
$$;

-- 2) Allowed status changes. Anything else raises an error.
--    placed -> accepted | declined | cancelled
--    accepted -> preparing -> ready -> served
create or replace function enforce_order_transition()
returns trigger language plpgsql as $$
begin
  if new.status = old.status then
    return new;
  end if;

  if not (
       (old.status = 'placed'    and new.status in ('accepted', 'declined', 'cancelled'))
    or (old.status = 'accepted'  and new.status = 'preparing')
    or (old.status = 'preparing' and new.status = 'ready')
    or (old.status = 'ready'     and new.status = 'served')
  ) then
    raise exception 'illegal order status change: % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create trigger trg_orders_transition
before update of status on orders
for each row execute function enforce_order_transition();

-- 3) Log every status change. The backend can set who did it with:
--      select set_config('app.user_id', '<uuid>', true);
--      select set_config('app.role', 'waiter', true);
create or replace function log_order_status()
returns trigger language plpgsql as $$
declare
  v_user text := nullif(current_setting('app.user_id', true), '');
  v_role text := nullif(current_setting('app.role', true), '');
begin
  if tg_op = 'INSERT' then
    insert into order_events (order_id, from_status, to_status, changed_by, role)
    values (new.id, null, new.status, v_user::uuid, coalesce(v_role, 'customer'));
  elsif new.status is distinct from old.status then
    insert into order_events (order_id, from_status, to_status, changed_by, role)
    values (new.id, old.status, new.status, v_user::uuid, v_role);
  end if;
  return new;
end;
$$;

create trigger trg_orders_log_insert
after insert on orders
for each row execute function log_order_status();

create trigger trg_orders_log_update
after update of status on orders
for each row execute function log_order_status();

-- 4) Freeze rule: items can only change while the order is 'placed'.
--    (Inserting the first items happens in the same transaction as the
--    order, while it is still 'placed'.)
create or replace function enforce_items_frozen()
returns trigger language plpgsql as $$
declare
  v_order uuid;
  v_status order_status;
begin
  v_order := case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  select status into v_status from orders where id = v_order;

  -- order row already gone (cascade delete): nothing to protect
  if v_status is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if v_status <> 'placed' then
    raise exception 'order % is % and can no longer be edited', v_order, v_status
      using errcode = 'check_violation';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger trg_items_frozen
before insert or update or delete on order_items
for each row execute function enforce_items_frozen();

-- 5) Block deleting orders that are past 'placed'? Not needed: nobody
--    deletes orders; they only change status.
