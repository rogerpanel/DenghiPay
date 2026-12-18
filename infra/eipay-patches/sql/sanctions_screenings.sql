-- Sanctions and politically-exposed-person screenings of senders.
-- Run once in the Supabase SQL editor. Safe to run again.
create table if not exists public.sanctions_screenings (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  status text not null
    check (status in ('clear', 'review', 'hold', 'cleared', 'blocked')),
  match_status text,
  risk_level text,
  sanctions_hits integer not null default 0,
  pep_hits integer not null default 0,
  other_hits integer not null default 0,
  summary jsonb not null default '[]'::jsonb,
  sandbox boolean not null default false,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,
  note text
);

create index if not exists sanctions_screenings_wallet_newest
  on public.sanctions_screenings (wallet_address, created_at desc);

-- Who was screened: the sender (keyed by wallet) or a tier 4 company (keyed by
-- its application). Added 18 Dec; run this file again if the table already exists.
alter table public.sanctions_screenings
  add column if not exists subject text not null default 'sender'
    check (subject in ('sender', 'company')),
  add column if not exists subject_key text,
  add column if not exists subject_name text,
  add column if not exists subject_detail text;
update public.sanctions_screenings
   set subject_key = wallet_address
 where subject_key is null;
alter table public.sanctions_screenings alter column subject_key set not null;

create index if not exists sanctions_screenings_subject_newest
  on public.sanctions_screenings (subject, subject_key, created_at desc);

-- Only the server (service role) reads or writes; no policies are granted.
alter table public.sanctions_screenings enable row level security;
