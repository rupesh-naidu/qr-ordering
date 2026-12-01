-- Day 12: only approved emails may create a restaurant (become an owner).
-- Staff are unaffected: an owner adds them by email as before.
-- Safe to run more than once.

create table if not exists owner_invites (
  email      text primary key check (email = lower(email) and email = btrim(email)),
  created_at timestamptz not null default now()
);

-- Locked down like every other table: only the backend (which connects as the
-- database owner) can read or change it. Browsers can never see this list.
alter table owner_invites enable row level security;
revoke all on owner_invites from anon, authenticated;
