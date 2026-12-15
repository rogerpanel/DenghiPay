-- Tier 4 (business) applications. docs/EIPAY_INTEGRATION.md §1.9.
-- Run once in the Supabase SQL editor. Safe to run again.
create table if not exists public.business_verifications (
  id                  uuid        primary key default gen_random_uuid(),
  wallet_address      text        not null,
  legal_name          text        not null,
  registration_number text        not null,
  country             text        not null,
  director_name       text        not null,
  document_path       text        not null,
  status              text        not null default 'pending'
                                  check (status in ('pending', 'approved', 'rejected')),
  submitted_at        timestamptz not null default now(),
  reviewed_at         timestamptz,
  reviewed_by         text,
  review_note         text
);

-- One open application per account.
create unique index if not exists business_verifications_one_pending
  on public.business_verifications (wallet_address)
  where status = 'pending';

create index if not exists business_verifications_wallet
  on public.business_verifications (wallet_address, submitted_at desc);

-- No policies: only the server (service role) reads or writes this table.
alter table public.business_verifications enable row level security;

-- What the automatic reader found on the certificate (advice for the reviewer).
alter table public.business_verifications
  add column if not exists document_check jsonb;
