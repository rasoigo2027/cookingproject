begin;

create table public.customer_financial_event_claims (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.customer_bookings(id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  provider text not null check (char_length(btrim(provider)) between 1 and 100),
  provider_account_reference text not null check (char_length(btrim(provider_account_reference)) between 1 and 200),
  provider_event_id text not null check (char_length(btrim(provider_event_id)) between 1 and 200),
  provider_transaction_id text not null check (char_length(btrim(provider_transaction_id)) between 1 and 200),
  event_type text not null check (event_type in ('collection', 'refund', 'reversal', 'chargeback')),
  claimed_status text not null check (claimed_status in ('pending', 'failed', 'succeeded')),
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null check (currency = 'INR'),
  claimed_occurred_at timestamptz,
  related_event_id uuid references public.customer_financial_event_claims(id) on delete restrict,
  verification_status text not null default 'unverified' check (verification_status = 'unverified'),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (provider, provider_account_reference, provider_event_id),
  check ((event_type = 'collection') = (related_event_id is null))
);

create table public.booking_discount_claims (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.customer_bookings(id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  occurrence_id uuid references public.booking_occurrences(id) on delete restrict,
  promotion_reference text not null check (char_length(btrim(promotion_reference)) between 1 and 200),
  claimed_service_value_paise bigint not null check (claimed_service_value_paise > 0),
  claimed_customer_discount_paise bigint not null check (claimed_customer_discount_paise > 0),
  claimed_funder text not null check (claimed_funder in ('rasoigo', 'third_party', 'mixed')),
  claimed_rasoigo_subsidy_paise bigint not null check (claimed_rasoigo_subsidy_paise >= 0),
  claimed_funding_reference text check (
    claimed_funding_reference is null or char_length(btrim(claimed_funding_reference)) between 1 and 200
  ),
  verification_status text not null default 'unverified' check (verification_status = 'unverified'),
  recorded_at timestamptz not null default clock_timestamp(),
  check (claimed_customer_discount_paise <= claimed_service_value_paise),
  check (
    (claimed_funder = 'rasoigo' and claimed_rasoigo_subsidy_paise = claimed_customer_discount_paise)
    or (claimed_funder = 'third_party' and claimed_rasoigo_subsidy_paise = 0)
    or (claimed_funder = 'mixed' and claimed_rasoigo_subsidy_paise > 0
      and claimed_rasoigo_subsidy_paise < claimed_customer_discount_paise)
  ),
  unique nulls not distinct (booking_id, occurrence_id, promotion_reference)
);

alter table public.customer_financial_event_claims enable row level security;
alter table public.booking_discount_claims enable row level security;
revoke all on public.customer_financial_event_claims, public.booking_discount_claims
  from public, anon, authenticated, service_role;
grant select on public.customer_financial_event_claims, public.booking_discount_claims to service_role;

create function public.validate_unverified_financial_claim()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  original public.customer_financial_event_claims%rowtype;
begin
  if not exists (
    select 1 from public.customer_bookings b
    where b.id = new.booking_id and b.customer_id = new.customer_id
  ) then raise exception 'Claim customer does not own the booking'; end if;

  if tg_table_name = 'customer_financial_event_claims' and new.related_event_id is not null then
    select * into original from public.customer_financial_event_claims where id = new.related_event_id;
    if not found or original.event_type <> 'collection'
      or original.booking_id is distinct from new.booking_id
      or original.customer_id is distinct from new.customer_id
      or original.provider is distinct from new.provider
      or original.provider_account_reference is distinct from new.provider_account_reference
      or original.currency is distinct from new.currency
      or new.amount_paise > original.amount_paise
    then raise exception 'Financial claim does not match its original collection claim'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.validate_unverified_financial_claim()
  from public, anon, authenticated, service_role;
create trigger validate_customer_financial_event_claim
before insert on public.customer_financial_event_claims
for each row execute function public.validate_unverified_financial_claim();

create function public.validate_unverified_discount_claim()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.customer_bookings b
    where b.id = new.booking_id and b.customer_id = new.customer_id
  ) then raise exception 'Claim customer does not own the booking'; end if;
  if new.occurrence_id is not null and not exists (
    select 1 from public.booking_occurrences o
    where o.id = new.occurrence_id and o.booking_id = new.booking_id
  ) then raise exception 'Discount claim does not match the booking occurrence'; end if;
  return new;
end;
$$;
revoke all on function public.validate_unverified_discount_claim()
  from public, anon, authenticated, service_role;
create trigger validate_booking_discount_claim
before insert on public.booking_discount_claims
for each row execute function public.validate_unverified_discount_claim();

create trigger customer_financial_event_claims_immutable before update or delete
on public.customer_financial_event_claims for each row
execute function public.reject_occurrence_assignment_event_changes();
create trigger booking_discount_claims_immutable before update or delete
on public.booking_discount_claims for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.admin_occurrence_financial_blockers()
returns table (occurrence_id uuid, booking_id uuid, entry_type text, blocker text)
language sql stable security definer set search_path = ''
as $$
  select ledger.occurrence_id, occurrence.booking_id, ledger.entry_type, reasons.blocker
  from public.occurrence_earnings_ledger ledger
  join public.booking_occurrences occurrence on occurrence.id = ledger.occurrence_id
  left join public.booking_quotes quote on quote.booking_id = occurrence.booking_id
  cross join lateral (
    select 'verified_collection_provider_not_configured'::text as blocker
    union all select 'refund_and_reversal_verification_not_configured'
    union all select 'discount_funding_verification_not_configured'
    union all select 'confirmed_price_snapshot_missing' where quote.booking_id is null
    union all select 'advance_collection_not_verified' where ledger.entry_type = 'customer_cancellation'
  ) reasons
  where ledger.review_status = 'blocked_financial_source'
  order by ledger.occurrence_id, reasons.blocker;
$$;
revoke all on function public.admin_occurrence_financial_blockers()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_occurrence_financial_blockers() to service_role;

commit;
