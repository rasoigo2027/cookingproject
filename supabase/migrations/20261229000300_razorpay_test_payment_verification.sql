begin;

alter table public.razorpay_test_orders add constraint razorpay_test_order_payment_reference_key
  unique (booking_id, customer_id, provider_order_id, amount_paise, currency);

create table public.razorpay_test_verified_payments (
  provider_payment_id text primary key
    check (provider_payment_id ~ '^pay_[A-Za-z0-9]+$' and length(provider_payment_id) <= 128),
  booking_id uuid not null,
  customer_id uuid not null,
  provider_order_id text not null,
  amount_paise bigint not null,
  currency text not null,
  verified_at timestamptz not null default clock_timestamp(),
  foreign key (booking_id, customer_id, provider_order_id, amount_paise, currency)
    references public.razorpay_test_orders (booking_id, customer_id, provider_order_id, amount_paise, currency)
    on delete restrict
);
create index razorpay_test_verified_payments_booking_idx
  on public.razorpay_test_verified_payments (booking_id);

create table public.razorpay_test_payment_reviews (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.razorpay_test_orders(booking_id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  provider_order_id text not null,
  provider_payment_id text not null
    check (provider_payment_id ~ '^pay_[A-Za-z0-9]+$' and length(provider_payment_id) <= 128),
  reason text not null check (reason in (
    'provider_unavailable', 'provider_mismatch', 'provider_not_captured', 'provider_failed',
    'refund_state_unknown', 'multiple_captured_payments', 'payment_reference_conflict',
    'cancelled_booking', 'manual_collection_conflict', 'booking_changed'
  )),
  created_at timestamptz not null default clock_timestamp(),
  unique (booking_id, provider_payment_id, reason)
);

alter table public.razorpay_test_verified_payments enable row level security;
alter table public.razorpay_test_payment_reviews enable row level security;
revoke all on public.razorpay_test_verified_payments, public.razorpay_test_payment_reviews
  from public, anon, authenticated, service_role;
grant select on public.razorpay_test_verified_payments, public.razorpay_test_payment_reviews to service_role;
create trigger razorpay_test_verified_payments_immutable before update or delete
on public.razorpay_test_verified_payments for each row
execute function public.reject_occurrence_assignment_event_changes();
create trigger razorpay_test_payment_reviews_immutable before update or delete
on public.razorpay_test_payment_reviews for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.get_razorpay_test_payment_context(
  p_booking_id uuid, p_customer_id uuid, p_order_id text, p_key_id text
)
returns table (provider_order_id text, amount_paise bigint, currency text)
language sql stable security definer set search_path = ''
as $$
  select o.provider_order_id, o.amount_paise, o.currency
  from public.razorpay_test_orders o
  join public.booking_quotes q on q.booking_id = o.booking_id
  join public.customer_bookings b on b.id = o.booking_id
  where o.booking_id = p_booking_id and o.customer_id = p_customer_id
    and b.customer_id = p_customer_id and q.customer_id = p_customer_id
    and b.schedule_type = 'one_time' and q.frequency = 'one_time'
    and q.visit_count = 1 and q.confirmed_at is not null
    and q.currency = 'INR' and o.currency = q.currency and o.amount_paise = q.total::bigint * 100
    and o.status = 'created' and o.provider_order_id = p_order_id and o.key_id = p_key_id;
$$;
revoke all on function public.get_razorpay_test_payment_context(uuid,uuid,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_razorpay_test_payment_context(uuid,uuid,text,text) to service_role;

create function public.record_razorpay_test_payment_review(
  p_booking_id uuid, p_customer_id uuid, p_order_id text, p_payment_id text, p_key_id text, p_reason text
)
returns text language plpgsql security definer set search_path = ''
as $$
begin
  if p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]+$' or length(p_payment_id) > 128
    or p_reason is null or p_reason not in (
      'provider_unavailable', 'provider_mismatch', 'provider_not_captured', 'refund_state_unknown', 'provider_failed'
    )
  then raise exception 'Invalid payment review'; end if;
  perform 1 from public.customer_bookings where id = p_booking_id and customer_id = p_customer_id for update;
  if not found or not exists (select 1 from public.get_razorpay_test_payment_context(
    p_booking_id, p_customer_id, p_order_id, p_key_id)) then
    raise exception 'Payment order not found';
  end if;
  insert into public.razorpay_test_payment_reviews
    (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
  values (p_booking_id, p_customer_id, p_order_id, p_payment_id, p_reason)
  on conflict (booking_id, provider_payment_id, reason) do nothing;
  if p_reason = 'provider_failed' and exists (
    select 1 from public.razorpay_test_verified_payments
    where booking_id = p_booking_id and provider_payment_id = p_payment_id
  ) then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'provider_not_captured')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
  end if;
  if exists (select 1 from public.razorpay_test_payment_reviews
    where booking_id = p_booking_id and reason <> 'provider_failed') then
    return 'review_required';
  end if;
  return 'recorded';
end;
$$;
revoke all on function public.record_razorpay_test_payment_review(uuid,uuid,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_razorpay_test_payment_review(uuid,uuid,text,text,text,text) to service_role;

create function public.record_razorpay_test_verified_payment(
  p_booking_id uuid, p_customer_id uuid, p_order_id text, p_payment_id text,
  p_key_id text, p_amount_paise bigint, p_currency text
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  booking public.customer_bookings%rowtype;
  context record;
  existing public.razorpay_test_verified_payments%rowtype;
begin
  if p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]+$' or length(p_payment_id) > 128 then
    raise exception 'Invalid payment reference';
  end if;
  select * into booking from public.customer_bookings
    where id = p_booking_id and customer_id = p_customer_id for update;
  if not found then raise exception 'Payment order not found'; end if;
  select * into context from public.get_razorpay_test_payment_context(
    p_booking_id, p_customer_id, p_order_id, p_key_id);
  if not found or p_amount_paise is distinct from context.amount_paise
    or p_currency is distinct from context.currency then
    raise exception 'Payment order not found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_payment_id, 0));
  select * into existing from public.razorpay_test_verified_payments where provider_payment_id = p_payment_id;
  if found and (existing.booking_id is distinct from p_booking_id
    or existing.customer_id is distinct from p_customer_id
    or existing.provider_order_id is distinct from p_order_id
    or existing.amount_paise is distinct from p_amount_paise
    or existing.currency is distinct from p_currency) then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'payment_reference_conflict')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
    return 'review_required';
  end if;
  if not found then
    insert into public.razorpay_test_verified_payments
      (provider_payment_id, booking_id, customer_id, provider_order_id, amount_paise, currency)
    values (p_payment_id, p_booking_id, p_customer_id, p_order_id, p_amount_paise, p_currency);
  end if;
  if exists (select 1 from public.razorpay_test_payment_reviews
    where booking_id = p_booking_id and provider_payment_id = p_payment_id and reason = 'provider_failed') then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'provider_not_captured')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
  end if;
  if (select count(*) from public.razorpay_test_verified_payments where booking_id = p_booking_id) > 1 then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'multiple_captured_payments')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
  end if;
  if booking.status <> 'confirmed' or exists (select 1 from public.booking_occurrences o
    where o.booking_id = p_booking_id and o.status = 'cancelled') then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'cancelled_booking')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
  end if;
  if booking.service_duration_minutes is distinct from (
    select q.service_duration_minutes from public.booking_quotes q where q.booking_id = p_booking_id
  ) then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'booking_changed')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
  end if;
  if exists (
    select 1 from public.manual_customer_collections c
    where c.booking_id = p_booking_id and coalesce((
      select e.event_type from public.manual_customer_collection_events e
      where e.collection_id = c.id and e.event_type in ('verified', 'rejected', 'reversed')
      order by e.id desc limit 1
    ), 'pending') in ('pending', 'verified')
  ) then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (p_booking_id, p_customer_id, p_order_id, p_payment_id, 'manual_collection_conflict')
    on conflict (booking_id, provider_payment_id, reason) do nothing;
  end if;
  if exists (select 1 from public.razorpay_test_payment_reviews
    where booking_id = p_booking_id and reason <> 'provider_failed') then
    return 'review_required';
  end if;
  return 'verified';
end;
$$;
revoke all on function public.record_razorpay_test_verified_payment(uuid,uuid,text,text,text,bigint,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_razorpay_test_verified_payment(uuid,uuid,text,text,text,bigint,text) to service_role;

commit;
