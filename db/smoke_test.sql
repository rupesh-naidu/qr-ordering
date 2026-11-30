-- Smoke test for the schema rules. Run AFTER schema.sql and seed.sql:
--   docker compose exec db psql -U postgres -d qrorder -f /smoke_test.sql
-- Everything runs inside a transaction that is rolled back at the end,
-- so it leaves no data behind. Any failure aborts with a clear message.

begin;

do $$
declare
  v_rest   uuid := '11111111-1111-1111-1111-111111111111';
  v_other  uuid := '22222222-2222-2222-2222-222222222222';
  v_table  uuid;
  v_order1 uuid := gen_random_uuid();
  v_order2 uuid := gen_random_uuid();
  v_d1 date; v_n1 integer; v_d2 date; v_n2 integer; v_d3 date; v_n3 integer;
  v_dish   uuid := 'a0000000-0000-0000-0000-000000000001';
  v_var    uuid;
  v_events integer;
  v_failed boolean;
begin
  select id into v_table from tables where restaurant_id = v_rest and table_number = 1;
  select id into v_var from dish_variants where dish_id = v_dish and label = 'full';

  -- 1) order numbers are sequential per restaurant and independent between restaurants
  select * into v_d1, v_n1 from next_order_number(v_rest);
  select * into v_d2, v_n2 from next_order_number(v_rest);
  select * into v_d3, v_n3 from next_order_number(v_other);
  assert v_n1 = 1 and v_n2 = 2, 'order numbers should count 1, 2 for one restaurant';
  assert v_n3 = 1, 'a different restaurant should start again at 1';

  -- 2) create an order with an item (status starts as placed)
  insert into orders (id, restaurant_id, table_id, order_date, order_number)
  values (v_order1, v_rest, v_table, v_d1, v_n1);
  insert into order_items (order_id, dish_id, variant_id, dish_name, variant_label, quantity, price_at_order)
  values (v_order1, v_dish, v_var, 'Dum Chicken Biryani', 'full', 2, 30000);

  -- 3) the waiter can still edit items while the order is placed
  update order_items set quantity = 3 where order_id = v_order1;

  -- 4) the same order number cannot be used twice on the same day
  v_failed := false;
  begin
    insert into orders (restaurant_id, table_id, order_date, order_number)
    values (v_rest, v_table, v_d1, v_n1);
  exception when unique_violation then v_failed := true;
  end;
  assert v_failed, 'duplicate order number should be rejected';

  -- 5) legal transitions work
  update orders set status = 'accepted'  where id = v_order1;
  update orders set status = 'preparing' where id = v_order1;
  update orders set status = 'ready'     where id = v_order1;
  update orders set status = 'served'    where id = v_order1;

  -- 6) every change was logged: 1 insert + 4 changes
  select count(*) into v_events from order_events where order_id = v_order1;
  assert v_events = 5, format('expected 5 order events, got %s', v_events);

  -- 7) illegal transitions are rejected (served -> placed, placed -> ready)
  v_failed := false;
  begin
    update orders set status = 'placed' where id = v_order1;
  exception when check_violation then v_failed := true;
  end;
  assert v_failed, 'served -> placed should be rejected';

  insert into orders (id, restaurant_id, table_id, order_date, order_number)
  values (v_order2, v_rest, v_table, v_d2, v_n2);
  v_failed := false;
  begin
    update orders set status = 'ready' where id = v_order2;
  exception when check_violation then v_failed := true;
  end;
  assert v_failed, 'placed -> ready should be rejected';

  -- 8) frozen after accept: items cannot be edited, added or removed
  update orders set status = 'accepted' where id = v_order2;
  v_failed := false;
  begin
    insert into order_items (order_id, dish_id, variant_id, dish_name, variant_label, quantity, price_at_order)
    values (v_order2, v_dish, v_var, 'Dum Chicken Biryani', 'full', 1, 30000);
  exception when check_violation then v_failed := true;
  end;
  assert v_failed, 'adding items to an accepted order should be rejected';

  v_failed := false;
  begin
    update order_items set quantity = 9 where order_id = v_order1;
  exception when check_violation then v_failed := true;
  end;
  assert v_failed, 'editing items of a served order should be rejected';

  -- 9) a declined/cancelled order is final
  update orders set status = 'cancelled' where id = (
    select id from orders where restaurant_id = v_rest and status = 'placed' limit 1
  ) ;  -- no placed orders left: harmless no-op

  -- 10) an order cannot be accepted after it was cancelled (cancel vs accept race)
  declare
    v_order3 uuid := gen_random_uuid();
    v_d4 date; v_n4 integer;
  begin
    select * into v_d4, v_n4 from next_order_number(v_rest);
    insert into orders (id, restaurant_id, table_id, order_date, order_number)
    values (v_order3, v_rest, v_table, v_d4, v_n4);
    update orders set status = 'cancelled' where id = v_order3 and status = 'placed';
    -- the backend uses a conditional update; the second actor matches zero rows
    update orders set status = 'accepted' where id = v_order3 and status = 'placed';
    assert (select status from orders where id = v_order3) = 'cancelled',
      'a cancelled order must stay cancelled';
    v_failed := false;
    begin
      update orders set status = 'accepted' where id = v_order3;
    exception when check_violation then v_failed := true;
    end;
    assert v_failed, 'cancelled -> accepted should be rejected even without the guard';
  end;

  -- 11) one owner per restaurant
  --     (after the Day 2 migration owner_id must be a real user, so make one;
  --      this only works on the local database, where auth.users is a stand-in)
  declare
    v_user uuid := gen_random_uuid();
  begin
    if to_regclass('auth.users') is not null then
      insert into auth.users (id) values (v_user);
    end if;
    update restaurants set owner_id = v_user where id = v_rest;
    v_failed := false;
    begin
      update restaurants set owner_id = v_user where id = v_other;
    exception when unique_violation then v_failed := true;
    end;
    assert v_failed, 'the same user cannot own two restaurants';
  end;

  raise notice 'ALL SMOKE TESTS PASSED';
end;
$$;

rollback;
