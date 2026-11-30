-- Security test for the Day 2 rules. LOCAL DOCKER DATABASE ONLY (it creates fake
-- users). Run after schema.sql, seed.sql and 002_auth_rls.sql:
--   docker compose exec db psql -U postgres -d qrorder -f /rls_test.sql
-- Runs inside a transaction that is rolled back, so it leaves nothing behind.

begin;

-- ---------- test data (created as the database owner) ------------------
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'owner.a@test.local'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'kitchen.a@test.local'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'waiter.b@test.local'),
  ('cccccccc-0000-0000-0000-000000000001', 'stranger@test.local');

-- restaurant A = Spice Garden, restaurant B = Pizza Corner (from seed.sql)
update restaurants set owner_id = 'aaaaaaaa-0000-0000-0000-000000000001'
  where id = '11111111-1111-1111-1111-111111111111';

insert into restaurant_staff (restaurant_id, user_id, role) values
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000002', 'kitchen'),
  ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 'waiter');

do $$
declare
  rest_a constant uuid := '11111111-1111-1111-1111-111111111111';
  rest_b constant uuid := '22222222-2222-2222-2222-222222222222';
  t_a uuid; t_b uuid; o_a uuid := gen_random_uuid(); o_b uuid := gen_random_uuid();
  d date; n integer; c integer; failed boolean;
begin
  select id into t_a from tables where restaurant_id = rest_a and table_number = 1;
  select id into t_b from tables where restaurant_id = rest_b and table_number = 1;

  select * into d, n from next_order_number(rest_a);
  insert into orders (id, restaurant_id, table_id, order_date, order_number) values (o_a, rest_a, t_a, d, n);
  insert into order_items (order_id, dish_id, variant_id, dish_name, quantity, price_at_order)
    select o_a, dv.dish_id, dv.id, 'x', 1, dv.price
    from dish_variants dv where dv.dish_id = 'a0000000-0000-0000-0000-000000000003' limit 1;
  select * into d, n from next_order_number(rest_b);
  insert into orders (id, restaurant_id, table_id, order_date, order_number) values (o_b, rest_b, t_b, d, n);
  insert into chat_logs (restaurant_id, session_id, message) values (rest_a, 's1', 'hi');

  -- =========== owner of A ===========
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}', true);

  select count(*) into c from restaurants;
  assert c = 1, format('owner A should see 1 restaurant, saw %s', c);
  select count(*) into c from orders;
  assert c = 1, format('owner A should see 1 order, saw %s', c);
  select count(*) into c from orders where restaurant_id = rest_b;
  assert c = 0, 'owner A must not see restaurant B orders';
  select count(*) into c from order_items;
  assert c = 1, format('owner A should see their order items, saw %s', c);
  select count(*) into c from dishes where restaurant_id = rest_b;
  assert c = 0, 'owner A must not see restaurant B dishes';
  select count(*) into c from dish_variants;
  assert c = 7, format('owner A should see only restaurant A variants (7), saw %s', c);
  select count(*) into c from restaurant_staff;
  assert c = 1, format('owner A should see the whole team of A (1), saw %s', c);
  select count(*) into c from chat_logs;
  assert c = 1, 'owner A should see chat logs of A';
  select count(*) into c from order_events;
  assert c >= 1, 'owner A should see order events of A';

  -- =========== kitchen staff of A ===========
  perform set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000002"}', true);
  select count(*) into c from orders;
  assert c = 1, format('kitchen A should see the 1 order of A, saw %s', c);
  select count(*) into c from restaurant_staff;
  assert c = 1, format('kitchen A should see only their own staff row, saw %s', c);
  select count(*) into c from chat_logs;
  assert c = 0, 'kitchen staff must not see chat logs';
  select count(*) into c from restaurants;
  assert c = 1, 'kitchen A should see their restaurant';

  -- =========== waiter of B ===========
  perform set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-0000-0000-000000000001"}', true);
  select count(*) into c from orders;
  assert c = 1, format('waiter B should see 1 order, saw %s', c);
  select count(*) into c from orders where restaurant_id = rest_a;
  assert c = 0, 'waiter B must not see restaurant A orders';
  select count(*) into c from order_items;
  assert c = 0, 'waiter B must not see items of restaurant A orders';

  -- =========== logged-in stranger (no restaurant) ===========
  perform set_config('request.jwt.claims', '{"sub":"cccccccc-0000-0000-0000-000000000001"}', true);
  select count(*) into c from orders;
  assert c = 0, 'a stranger must see no orders';
  select count(*) into c from restaurants;
  assert c = 0, 'a stranger must see no restaurants';
  select count(*) into c from dishes;
  assert c = 0, 'a stranger must see no dishes';

  -- =========== nobody can write through the API ===========
  perform set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}', true);
  failed := false;
  begin
    update orders set status = 'accepted' where id = o_a;
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'owner must not be able to UPDATE orders directly';

  failed := false;
  begin
    insert into orders (restaurant_id, table_id, order_date, order_number) values (rest_a, t_a, current_date, 999);
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'owner must not be able to INSERT orders directly';

  failed := false;
  begin
    delete from dishes where restaurant_id = rest_a;
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'owner must not be able to DELETE dishes directly';

  failed := false;
  begin
    perform next_order_number(rest_a);
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'order-number function must not be callable by users';

  failed := false;
  begin
    perform c from order_counters;
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'order_counters must be unreadable for users';

  -- =========== not logged in (anon) ===========
  execute 'reset role';
  execute 'set local role anon';
  perform set_config('request.jwt.claims', '', true);
  failed := false;
  begin
    perform count(*) from orders;
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'anon must not read orders';
  failed := false;
  begin
    perform count(*) from dishes;
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'anon must not read dishes';
  failed := false;
  begin
    perform count(*) from restaurants;
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'anon must not read restaurants';

  execute 'reset role';

  -- =========== one restaurant, one owner still holds with the new FK ===========
  failed := false;
  begin
    update restaurants set owner_id = 'cccccccc-0000-0000-0000-000000000001' where id = rest_b;
    update restaurants set owner_id = 'cccccccc-0000-0000-0000-000000000001' where id = rest_a;
  exception when unique_violation then failed := true;
  end;
  assert failed, 'one user must not own two restaurants';

  failed := false;
  begin
    update restaurants set owner_id = gen_random_uuid() where id = rest_b;
  exception when foreign_key_violation then failed := true;
  end;
  assert failed, 'owner_id must point at a real user';

  raise notice 'ALL RLS TESTS PASSED';
end
$$;

rollback;
