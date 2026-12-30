begin;

create table public.razorpay_test_orders (
  booking_id uuid primary key references public.booking_quotes(booking_id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  amount_paise bigint not null check (amount_paise between 100 and 9007199254740991),
  currency text not null check (currency = 'INR'),
  key_id text not null check (key_id ~ '^rzp_test_[A-Za-z0-9]+$'),
  receipt text not null unique check (char_length(receipt) between 1 and 40),
  claim_id uuid not null unique default gen_random_uuid(),
  status text not null default 'creating' check (status in ('creating', 'created', 'unknown')),
  provider_order_id text unique check (provider_order_id ~ '^order_[A-Za-z0-9]+$'),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check ((status = 'created') = (provider_order_id is not null))
);

alter table public.razorpay_test_orders enable row level security;
revoke all on public.razorpay_test_orders from public, anon, authenticated, service_role;

create function public.protect_razorpay_test_order()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then raise exception 'Payment order history cannot be deleted'; end if;
  if new.booking_id is distinct from old.booking_id or new.customer_id is distinct from old.customer_id
    or new.amount_paise is distinct from old.amount_paise or new.currency is distinct from old.currency
    or new.key_id is distinct from old.key_id or new.receipt is distinct from old.receipt
    or new.claim_id is distinct from old.claim_id or new.created_at is distinct from old.created_at
    or old.status <> 'creating' or new.status not in ('created', 'unknown')
  then raise exception 'Invalid payment order change'; end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.protect_razorpay_test_order()
  from public, anon, authenticated, service_role;
create trigger protect_razorpay_test_order before update or delete
on public.razorpay_test_orders for each row execute function public.protect_razorpay_test_order();

create function public.reserve_razorpay_test_order(
  p_booking_id uuid, p_customer_id uuid, p_key_id text
)
returns table (
  outcome text, amount_paise bigint, currency text, receipt text,
  claim_id uuid, provider_order_id text
)
language plpgsql security definer set search_path = ''
as $$
declare
  booking public.customer_bookings%rowtype;
  quote public.booking_quotes%rowtype;
  existing public.razorpay_test_orders%rowtype;
begin
  if p_booking_id is null or p_customer_id is null or p_key_id is null
    or p_key_id !~ '^rzp_test_[A-Za-z0-9]+$' then
    raise exception 'Invalid test order request';
  end if;
  select * into booking from public.customer_bookings
    where id = p_booking_id and customer_id = p_customer_id for update;
  if not found or booking.status <> 'confirmed' or booking.schedule_type <> 'one_time'
    or not exists (select 1 from public.customer_profiles where user_id = p_customer_id) then
    raise exception 'Booking is not available for payment';
  end if;
  select * into quote from public.booking_quotes where booking_id = booking.id;
  if not found or quote.customer_id is distinct from p_customer_id
    or quote.frequency <> 'one_time' or quote.visit_count <> 1 or quote.currency <> 'INR'
    or quote.total is null or quote.total < 1
    or quote.service_duration_minutes is distinct from booking.service_duration_minutes
  then raise exception 'Booking is not available for payment'; end if;
  if exists (select 1 from public.booking_occurrences o
    where o.booking_id = booking.id and o.status = 'cancelled')
    or exists (
      select 1 from public.manual_customer_collections c
      where c.booking_id = booking.id and coalesce((
        select e.event_type from public.manual_customer_collection_events e
        where e.collection_id = c.id and e.event_type in ('verified', 'rejected', 'reversed')
        order by e.id desc limit 1
      ), 'pending') in ('pending', 'verified')
    )
  then raise exception 'Booking is not available for payment'; end if;

  select * into existing from public.razorpay_test_orders where booking_id = booking.id;
  if found then
    if existing.key_id <> p_key_id then raise exception 'Test order account requires review'; end if;
    return query select existing.status, existing.amount_paise, existing.currency, existing.receipt,
      null::uuid, existing.provider_order_id;
    return;
  end if;
  insert into public.razorpay_test_orders
    (booking_id, customer_id, amount_paise, currency, key_id, receipt)
  values (booking.id, p_customer_id, quote.total::bigint * 100, 'INR', p_key_id,
    'rg_' || replace(booking.id::text, '-', ''))
  returning * into existing;
  return query select 'claimed'::text, existing.amount_paise, existing.currency,
    existing.receipt, existing.claim_id, null::text;
end;
$$;
revoke all on function public.reserve_razorpay_test_order(uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_razorpay_test_order(uuid,uuid,text) to service_role;

create function public.complete_razorpay_test_order(
  p_booking_id uuid, p_customer_id uuid, p_claim_id uuid, p_provider_order_id text,
  p_amount_paise bigint, p_currency text, p_receipt text
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  existing public.razorpay_test_orders%rowtype;
begin
  select * into existing from public.razorpay_test_orders
    where booking_id = p_booking_id and customer_id = p_customer_id and claim_id = p_claim_id for update;
  if not found or p_provider_order_id is null or p_provider_order_id !~ '^order_[A-Za-z0-9]+$'
    or p_amount_paise is distinct from existing.amount_paise
    or p_currency is distinct from existing.currency or p_receipt is distinct from existing.receipt
  then raise exception 'Invalid test order response'; end if;
  if existing.status = 'created' and existing.provider_order_id = p_provider_order_id then return; end if;
  if existing.status <> 'creating' then raise exception 'Test order requires review'; end if;
  update public.razorpay_test_orders set status = 'created', provider_order_id = p_provider_order_id
    where booking_id = existing.booking_id;
end;
$$;
revoke all on function public.complete_razorpay_test_order(uuid,uuid,uuid,text,bigint,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.complete_razorpay_test_order(uuid,uuid,uuid,text,bigint,text,text) to service_role;

create function public.mark_razorpay_test_order_unknown(
  p_booking_id uuid, p_customer_id uuid, p_claim_id uuid
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update public.razorpay_test_orders set status = 'unknown'
  where booking_id = p_booking_id and customer_id = p_customer_id and claim_id = p_claim_id
    and status = 'creating';
  if not found then raise exception 'Test order requires review'; end if;
end;
$$;
revoke all on function public.mark_razorpay_test_order_unknown(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.mark_razorpay_test_order_unknown(uuid,uuid,uuid) to service_role;

commit;
