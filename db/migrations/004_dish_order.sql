-- Day 4: remember the order dishes appear in the Excel sheet, so the guest menu
-- shows Starters before Mains instead of A-Z. Safe to run more than once.

alter table dishes
  add column if not exists sort_order integer not null default 0;
