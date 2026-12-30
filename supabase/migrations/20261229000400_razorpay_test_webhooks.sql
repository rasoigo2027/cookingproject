begin;

alter table public.razorpay_test_payment_reviews
  drop constraint razorpay_test_payment_reviews_reason_check;
alter table public.razorpay_test_payment_reviews
  add constraint razorpay_test_payment_reviews_reason_check check (reason in (
    'provider_unavailable', 'provider_mismatch', 'provider_not_captured', 'provider_failed',
    'refund_state_unknown', 'multiple_captured_payments', 'payment_reference_conflict',
    'cancelled_booking', 'manual_collection_conflict', 'booking_changed', 'webhook_review'
  ));

create table public.razorpay_test_webhook_events (
  event_id text primary key check (event_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  payload_sha256 text not null check (payload_sha256 ~ '^[a-f0-9]{64}$'),
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_.]{0,100}$'),
  booking_id uuid references public.razorpay_test_orders(booking_id) on delete restrict,
  provider_order_id text,
  provider_payment_id text,
  outcome text not null check (outcome in ('matched', 'observed', 'ignored', 'review_required', 'duplicate_body')),
  reason text,
  received_at timestamptz not null default clock_timestamp()
);
create index razorpay_test_webhook_events_hash_idx on public.razorpay_test_webhook_events(payload_sha256);

create table public.razorpay_test_webhook_conflicts (
  event_id text not null references public.razorpay_test_webhook_events(event_id) on delete restrict,
  payload_sha256 text not null check (payload_sha256 ~ '^[a-f0-9]{64}$'),
  received_at timestamptz not null default clock_timestamp(),
  primary key (event_id, payload_sha256)
);

alter table public.razorpay_test_webhook_events enable row level security;
alter table public.razorpay_test_webhook_conflicts enable row level security;
revoke all on public.razorpay_test_webhook_events, public.razorpay_test_webhook_conflicts
  from public, anon, authenticated, service_role;
grant select on public.razorpay_test_webhook_events, public.razorpay_test_webhook_conflicts to service_role;
create trigger razorpay_test_webhook_events_immutable before update or delete
on public.razorpay_test_webhook_events for each row
execute function public.reject_occurrence_assignment_event_changes();
create trigger razorpay_test_webhook_conflicts_immutable before update or delete
on public.razorpay_test_webhook_conflicts for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.process_razorpay_test_webhook(
  p_event_id text, p_payload_sha256 text, p_event_type text,
  p_order_id text, p_payment_id text, p_amount_paise bigint, p_currency text,
  p_status text, p_captured boolean, p_order_amount_paid bigint
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  previous public.razorpay_test_webhook_events%rowtype;
  booking_order public.razorpay_test_orders%rowtype;
  outcome text;
  reason text;
  valid_payment_id boolean;
begin
  if p_event_id is null or p_event_id !~ '^[A-Za-z0-9_-]{1,200}$'
    or p_payload_sha256 is null or p_payload_sha256 !~ '^[a-f0-9]{64}$'
    or p_event_type is null or p_event_type !~ '^[a-z][a-z0-9_.]{0,100}$'
  then raise exception 'Invalid webhook metadata'; end if;
  if not exists (select 1 from public.financial_approval_control where status = 'NOT_APPROVED') then
    raise exception 'Staging financial approval state requires review';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('webhook-event:' || p_event_id, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('webhook-body:' || p_payload_sha256, 0));
  select * into previous from public.razorpay_test_webhook_events where event_id = p_event_id;
  if found then
    if previous.payload_sha256 = p_payload_sha256 then return 'duplicate'; end if;
    insert into public.razorpay_test_webhook_conflicts(event_id, payload_sha256)
      values (p_event_id, p_payload_sha256) on conflict do nothing;
    if previous.booking_id is not null and previous.provider_payment_id ~ '^pay_[A-Za-z0-9]+$' then
      select * into booking_order from public.razorpay_test_orders where booking_id = previous.booking_id;
      insert into public.razorpay_test_payment_reviews
        (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
      values (booking_order.booking_id, booking_order.customer_id, booking_order.provider_order_id,
        previous.provider_payment_id, 'webhook_review') on conflict do nothing;
    end if;
    return 'conflict';
  end if;
  if exists (select 1 from public.razorpay_test_webhook_events where payload_sha256 = p_payload_sha256) then
    insert into public.razorpay_test_webhook_events(event_id, payload_sha256, event_type, outcome, reason)
      values (p_event_id, p_payload_sha256, p_event_type, 'duplicate_body', 'Previously received payload');
    return 'duplicate';
  end if;

  valid_payment_id := p_payment_id is not null and p_payment_id ~ '^pay_[A-Za-z0-9]+$'
    and length(p_payment_id) <= 128;
  if p_event_type = 'invalid.payload' then
    outcome := 'review_required'; reason := 'Malformed event payload';
  elsif p_event_type not in ('payment.authorized', 'payment.captured', 'payment.failed', 'order.paid') then
    outcome := 'ignored';
  else
    select * into booking_order from public.razorpay_test_orders
      where provider_order_id = p_order_id and status = 'created' and key_id ~ '^rzp_test_[A-Za-z0-9]+$';
    if not found then
      outcome := 'review_required'; reason := 'Unknown order';
    elsif not valid_payment_id or p_amount_paise is distinct from booking_order.amount_paise
      or p_currency is distinct from booking_order.currency then
      outcome := 'review_required'; reason := 'Payment reference or amount mismatch';
    elsif (p_event_type = 'payment.captured' and (p_status is distinct from 'captured' or p_captured is distinct from true))
      or (p_event_type = 'payment.failed' and (p_status is distinct from 'failed' or p_captured is distinct from false))
      or (p_event_type = 'payment.authorized' and (p_status is distinct from 'authorized' or p_captured is distinct from false))
      or (p_event_type = 'order.paid' and (p_status is distinct from 'paid'
        or p_order_amount_paid is distinct from booking_order.amount_paise)) then
      outcome := 'review_required'; reason := 'Inconsistent event status';
    elsif p_event_type in ('payment.captured', 'order.paid') then
      if exists (select 1 from public.razorpay_test_verified_payments p
        where p.provider_payment_id = p_payment_id and p.booking_id = booking_order.booking_id
          and p.provider_order_id = p_order_id and p.amount_paise = p_amount_paise and p.currency = p_currency)
        and not exists (select 1 from public.razorpay_test_payment_reviews r
          where r.booking_id = booking_order.booking_id and r.reason <> 'provider_failed') then
        outcome := 'matched';
      else
        outcome := 'review_required'; reason := 'Payment is unverified or requires review';
      end if;
    elsif p_event_type = 'payment.failed' then
      if public.record_razorpay_test_payment_review(booking_order.booking_id, booking_order.customer_id,
        p_order_id, p_payment_id, booking_order.key_id, 'provider_failed') = 'review_required' then
        outcome := 'review_required'; reason := 'Failure conflicts with verified payment or pending review';
      else
        outcome := 'observed';
      end if;
    else
      outcome := 'observed';
    end if;
  end if;
  if outcome = 'review_required' and booking_order.booking_id is not null and valid_payment_id then
    insert into public.razorpay_test_payment_reviews
      (booking_id, customer_id, provider_order_id, provider_payment_id, reason)
    values (booking_order.booking_id, booking_order.customer_id, booking_order.provider_order_id,
      p_payment_id, 'webhook_review') on conflict do nothing;
  end if;
  insert into public.razorpay_test_webhook_events
    (event_id, payload_sha256, event_type, booking_id, provider_order_id, provider_payment_id, outcome, reason)
  values (p_event_id, p_payload_sha256, p_event_type, booking_order.booking_id,
    p_order_id, p_payment_id, outcome, reason);
  return outcome;
end;
$$;
revoke all on function public.process_razorpay_test_webhook(text,text,text,text,text,bigint,text,text,boolean,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.process_razorpay_test_webhook(text,text,text,text,text,bigint,text,text,boolean,bigint)
  to service_role;

create function public.admin_razorpay_test_webhook_reviews(p_offset integer default 0)
returns table (event_id text, booking_id uuid, outcome text, reason text, received_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_offset is null or p_offset < 0 then raise exception 'Invalid review offset'; end if;
  return query select review.event_id, review.booking_id, review.outcome, review.reason, review.received_at
  from (
    select e.event_id, e.booking_id, e.outcome, e.reason, e.received_at
      from public.razorpay_test_webhook_events e where e.outcome = 'review_required'
    union all
    select c.event_id, e.booking_id, 'conflict'::text, 'Event ID reused with different payload'::text, c.received_at
      from public.razorpay_test_webhook_conflicts c
      join public.razorpay_test_webhook_events e on e.event_id = c.event_id
  ) review
  order by review.received_at desc, review.event_id
  limit 101 offset p_offset;
end;
$$;
revoke all on function public.admin_razorpay_test_webhook_reviews(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_razorpay_test_webhook_reviews(integer) to service_role;

commit;
