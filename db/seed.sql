-- Sample data for local development: two restaurants with different menus.
-- Safe to run once on an empty database.

insert into restaurants (id, slug, name) values
  ('11111111-1111-1111-1111-111111111111', 'spice-garden', 'Spice Garden'),
  ('22222222-2222-2222-2222-222222222222', 'pizza-corner', 'Pizza Corner');

insert into tables (restaurant_id, table_number)
select r.id, n
from restaurants r, generate_series(1, 5) as n;

-- ----- Spice Garden -------------------------------------------------
insert into dishes (id, restaurant_id, name, category, description, tags, allergens, is_bestseller) values
  ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'Dum Chicken Biryani', 'Biryani', 'Slow-cooked basmati with marinated chicken', '{spicy}', '{dairy}', true),
  ('a0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111',
   'Mixed Chicken Biryani', 'Biryani', 'Chicken, egg and mutton pieces layered with rice', '{spicy}', '{dairy,egg}', false),
  ('a0000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111',
   'Veg Biryani', 'Biryani', 'Seasonal vegetables with fragrant rice', '{vegetarian}', '{}', false),
  ('a0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111',
   'Paneer Butter Masala', 'Curries', 'Paneer in a creamy tomato gravy', '{vegetarian}', null, false),
  ('a0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111',
   'Coke', 'Drinks', null, '{vegetarian}', '{}', false);

insert into dish_variants (dish_id, label, price) values
  ('a0000000-0000-0000-0000-000000000001', 'half', 18000),
  ('a0000000-0000-0000-0000-000000000001', 'full', 30000),
  ('a0000000-0000-0000-0000-000000000002', null,   34000),
  ('a0000000-0000-0000-0000-000000000003', null,   22000),
  ('a0000000-0000-0000-0000-000000000004', null,   26000),
  ('a0000000-0000-0000-0000-000000000005', 'small', 4000),
  ('a0000000-0000-0000-0000-000000000005', 'large', 7000);

-- ----- Pizza Corner -------------------------------------------------
insert into dishes (id, restaurant_id, name, category, description, tags, allergens, is_bestseller) values
  ('b0000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222',
   'Margherita Pizza', 'Pizza', 'Tomato, mozzarella, basil', '{vegetarian}', '{gluten,dairy}', true),
  ('b0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222',
   'Chicken Pizza', 'Pizza', 'Grilled chicken, onions, peppers', '{}', '{gluten,dairy}', false),
  ('b0000000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222',
   'Chicken Burger', 'Burgers', 'Crispy chicken, lettuce, house sauce', '{}', '{gluten,egg}', false),
  ('b0000000-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222',
   'Coke', 'Drinks', null, '{vegetarian}', '{}', false);

insert into dish_variants (dish_id, label, price) values
  ('b0000000-0000-0000-0000-000000000001', 'small', 18000),
  ('b0000000-0000-0000-0000-000000000001', 'large', 32000),
  ('b0000000-0000-0000-0000-000000000002', 'small', 22000),
  ('b0000000-0000-0000-0000-000000000002', 'large', 38000),
  ('b0000000-0000-0000-0000-000000000003', null,   15000),
  ('b0000000-0000-0000-0000-000000000004', 'small', 4000),
  ('b0000000-0000-0000-0000-000000000004', 'large', 7000);
