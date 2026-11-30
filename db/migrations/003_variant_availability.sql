-- Day 3: let a size (variant) be hidden without deleting it.
-- Past orders point at variants, so a size that disappears from the Excel menu
-- is hidden, never deleted. Safe to run more than once.

alter table dish_variants
  add column if not exists is_available boolean not null default true;
