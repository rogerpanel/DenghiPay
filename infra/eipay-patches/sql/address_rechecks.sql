-- Flags on tier 3 utility bills that the automatic reading doubts.
-- Run once in the Supabase SQL editor. Safe to run again.
create table if not exists public.address_rechecks (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  status text not null default 'flagged'
    check (status in ('flagged', 'submitted', 'blocked', 'cleared')),
  flags jsonb not null default '[]'::jsonb,
  document_path text,
  document_check jsonb,
  deadline timestamptz not null,
  uploads integer not null default 0,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,
  note text
);

-- One open flag per account.
create unique index if not exists address_rechecks_one_open
  on public.address_rechecks (wallet_address)
  where status in ('flagged', 'submitted', 'blocked');

-- Only the server (service role) reads or writes; no policies are granted.
alter table public.address_rechecks enable row level security;
