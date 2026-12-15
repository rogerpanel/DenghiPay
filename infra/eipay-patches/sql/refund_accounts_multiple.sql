-- Several bank accounts per user and currency, one of them the default.
-- docs/EIPAY_INTEGRATION.md §1.12. Run once in the Supabase SQL editor,
-- just before deploying the code that uses it. Safe to run again.
alter table public.refund_accounts
  add column if not exists is_default boolean not null default true;

alter table public.refund_accounts
  drop constraint if exists refund_accounts_one_per_wallet_currency;

-- The same account cannot be saved twice.
create unique index if not exists refund_accounts_one_per_account
  on public.refund_accounts (normalized_wallet_address, currency, institution_code, account_identifier);

-- Exactly one default per user and currency.
create unique index if not exists refund_accounts_one_default
  on public.refund_accounts (normalized_wallet_address, currency)
  where is_default;
