begin;

create table public.manual_customer_collections (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  booking_id uuid not null references public.customer_bookings(id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  amount_paise bigint not null check (amount_paise between 1 and 1000000000000),
  currency text not null default 'INR' check (currency = 'INR'),
  payment_method text not null check (payment_method in ('upi', 'bank_transfer')),
  transaction_reference text not null check (char_length(btrim(transaction_reference)) between 1 and 120),
  received_at timestamptz not null,
  notes text not null check (char_length(btrim(notes)) between 1 and 500),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp()
);
create unique index manual_customer_collection_reference_key
  on public.manual_customer_collections (upper(btrim(transaction_reference)));

create table public.manual_customer_collection_events (
  id bigint generated always as identity primary key,
  collection_id uuid not null references public.manual_customer_collections(id) on delete restrict,
  request_id uuid not null unique,
  event_type text not null check (event_type in ('verified', 'rejected', 'refund', 'reversed')),
  amount_paise bigint,
  refund_reference text,
  reason text not null check (char_length(btrim(reason)) between 10 and 500),
  actor_id uuid not null references auth.users(id) on delete restrict,
  post_payout_reviewed boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  check (
    (event_type in ('verified', 'rejected') and amount_paise is null and refund_reference is null)
    or (event_type = 'refund' and amount_paise > 0
      and char_length(btrim(refund_reference)) between 1 and 120)
    or (event_type = 'reversed' and amount_paise > 0 and refund_reference is null)
  )
);
create unique index manual_customer_refund_reference_key
  on public.manual_customer_collection_events (upper(btrim(refund_reference)))
  where refund_reference is not null;
create index manual_collection_events_collection_idx
  on public.manual_customer_collection_events (collection_id, id);

alter table public.manual_customer_collections enable row level security;
alter table public.manual_customer_collection_events enable row level security;
revoke all on public.manual_customer_collections, public.manual_customer_collection_events
  from public, anon, authenticated, service_role;
grant select on public.manual_customer_collections, public.manual_customer_collection_events to service_role;
create trigger manual_customer_collections_immutable before update or delete
on public.manual_customer_collections for each row
execute function public.reject_occurrence_assignment_event_changes();
create trigger manual_customer_collection_events_immutable before update or delete
on public.manual_customer_collection_events for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.admin_record_manual_customer_collection(
  p_request_id uuid, p_booking_id uuid, p_amount_paise bigint, p_payment_method text,
  p_transaction_reference text, p_received_at timestamptz, p_notes text, p_actor uuid
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  booking public.customer_bookings%rowtype;
  existing public.manual_customer_collections%rowtype;
  collection_id uuid;
begin
  if p_request_id is null or p_booking_id is null or p_actor is null
    or not exists (select 1 from auth.users where id = p_actor)
    or p_amount_paise is null or p_amount_paise not between 1 and 1000000000000
    or p_payment_method is null or p_payment_method not in ('upi', 'bank_transfer')
    or p_transaction_reference is null or char_length(btrim(p_transaction_reference)) not between 1 and 120
    or p_received_at is null or p_received_at > clock_timestamp()
    or p_notes is null or char_length(btrim(p_notes)) not between 1 and 500
  then raise exception 'Invalid collection details'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into existing from public.manual_customer_collections where request_id = p_request_id;
  if found then
    if existing.booking_id is distinct from p_booking_id
      or existing.amount_paise is distinct from p_amount_paise
      or existing.payment_method is distinct from p_payment_method
      or existing.transaction_reference is distinct from btrim(p_transaction_reference)
      or existing.received_at is distinct from p_received_at
      or existing.notes is distinct from btrim(p_notes)
      or existing.recorded_by is distinct from p_actor
    then raise exception 'Request ID already used for different collection details'; end if;
    return existing.id;
  end if;
  select * into booking from public.customer_bookings where id = p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  insert into public.manual_customer_collections (
    request_id, booking_id, customer_id, amount_paise, payment_method,
    transaction_reference, received_at, notes, recorded_by
  ) values (
    p_request_id, booking.id, booking.customer_id, p_amount_paise, p_payment_method,
    btrim(p_transaction_reference), p_received_at, btrim(p_notes), p_actor
  ) returning id into collection_id;
  return collection_id;
end;
$$;
revoke all on function public.admin_record_manual_customer_collection(uuid,uuid,bigint,text,text,timestamptz,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_record_manual_customer_collection(uuid,uuid,bigint,text,text,timestamptz,text,uuid)
  to service_role;

create function public.admin_review_manual_customer_collection(
  p_request_id uuid, p_collection_id uuid, p_action text, p_amount_paise bigint,
  p_refund_reference text, p_reason text, p_bank_review_attested boolean,
  p_post_payout_reviewed boolean, p_actor uuid
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  collection public.manual_customer_collections%rowtype;
  existing public.manual_customer_collection_events%rowtype;
  current_status text;
  parent_id uuid;
  deducted bigint;
  applied_amount bigint;
  paid_visit boolean;
begin
  if p_request_id is null or p_collection_id is null or p_actor is null
    or not exists (select 1 from auth.users where id = p_actor)
    or p_action is null or p_action not in ('verified', 'rejected', 'refund', 'reversed')
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 500
    or (p_action in ('verified', 'refund') and p_bank_review_attested is distinct from true)
    or (p_action = 'refund' and (p_amount_paise is null or p_amount_paise <= 0
      or p_refund_reference is null or char_length(btrim(p_refund_reference)) not between 1 and 120))
    or (p_action <> 'refund' and (p_amount_paise is not null or p_refund_reference is not null))
  then raise exception 'Invalid review details'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into existing from public.manual_customer_collection_events where request_id = p_request_id;
  if found then
    if existing.collection_id is distinct from p_collection_id or existing.event_type is distinct from p_action
      or existing.actor_id is distinct from p_actor or existing.reason is distinct from btrim(p_reason)
      or (p_action = 'refund' and (existing.amount_paise is distinct from p_amount_paise
        or existing.refund_reference is distinct from btrim(p_refund_reference)))
      or existing.post_payout_reviewed is distinct from coalesce(p_post_payout_reviewed, false)
    then raise exception 'Request ID already used for a different review'; end if;
    return existing.event_type;
  end if;
  select booking_id into parent_id from public.manual_customer_collections where id = p_collection_id;
  if not found then raise exception 'Collection not found'; end if;
  perform 1 from public.customer_bookings where id = parent_id for update;
  select * into collection from public.manual_customer_collections where id = p_collection_id for update;
  if not found then raise exception 'Collection not found'; end if;
  select e.event_type into current_status
  from public.manual_customer_collection_events e
  where e.collection_id = collection.id and e.event_type in ('verified', 'rejected', 'reversed')
  order by e.id desc limit 1;
  current_status := coalesce(current_status, 'pending');
  if p_action in ('verified', 'rejected') and current_status <> 'pending' then
    raise exception 'Collection is no longer pending';
  end if;
  if p_action in ('refund', 'reversed') and current_status <> 'verified' then
    raise exception 'Only verified collections can be refunded or reversed';
  end if;
  if p_action in ('refund', 'reversed') then
    select coalesce(sum(e.amount_paise), 0) into deducted from public.manual_customer_collection_events e
    where e.collection_id = collection.id and e.event_type in ('refund', 'reversed');
    applied_amount := case when p_action = 'refund' then p_amount_paise else collection.amount_paise - deducted end;
    if applied_amount <= 0 or applied_amount > collection.amount_paise - deducted then
      raise exception 'Amount exceeds the remaining collection';
    end if;
    select exists (
      select 1 from public.cook_payout_visits link
      join public.booking_visits visit on visit.id = link.visit_id
      left join public.booking_occurrences occurrence on occurrence.id = visit.occurrence_id
      where visit.booking_id = collection.booking_id or occurrence.booking_id = collection.booking_id
    ) into paid_visit;
    if paid_visit and p_post_payout_reviewed is distinct from true then
      raise exception 'A post-payout review is required';
    end if;
  end if;
  insert into public.manual_customer_collection_events
    (collection_id, request_id, event_type, amount_paise, refund_reference, reason, actor_id, post_payout_reviewed)
  values (collection.id, p_request_id, p_action, applied_amount,
    case when p_action = 'refund' then btrim(p_refund_reference) end,
    btrim(p_reason), p_actor, coalesce(p_post_payout_reviewed, false));
  return p_action;
end;
$$;
revoke all on function public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)
  to service_role;

create function public.admin_manual_customer_collections()
returns table (
  id uuid, booking_id uuid, customer_id uuid, customer_name text, amount_paise bigint,
  payment_method text, transaction_reference text, received_at timestamptz, notes text,
  recorded_by uuid, created_at timestamptz, collection_status text,
  refunded_paise bigint, reversed_paise bigint, history jsonb, occurrence_ids uuid[]
)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.booking_id, c.customer_id, customer.full_name, c.amount_paise,
    c.payment_method, c.transaction_reference, c.received_at, c.notes, c.recorded_by, c.created_at,
    coalesce((select e.event_type from public.manual_customer_collection_events e
      where e.collection_id = c.id and e.event_type in ('verified','rejected','reversed')
      order by e.id desc limit 1), 'pending'),
    coalesce((select sum(e.amount_paise) from public.manual_customer_collection_events e
      where e.collection_id = c.id and e.event_type = 'refund'), 0)::bigint,
    coalesce((select sum(e.amount_paise) from public.manual_customer_collection_events e
      where e.collection_id = c.id and e.event_type = 'reversed'), 0)::bigint,
    coalesce((select jsonb_agg(jsonb_build_object(
      'event_type', e.event_type, 'amount_paise', e.amount_paise,
      'reason', e.reason, 'actor_id', e.actor_id, 'created_at', e.created_at,
      'refund_reference', e.refund_reference, 'post_payout_reviewed', e.post_payout_reviewed
    ) order by e.id) from public.manual_customer_collection_events e where e.collection_id = c.id), '[]'::jsonb),
    array(select o.id from public.booking_occurrences o where o.booking_id = c.booking_id order by o.service_date, o.start_time, o.id)
  from public.manual_customer_collections c
  left join public.customer_profiles customer on customer.user_id = c.customer_id
  order by c.created_at desc, c.id;
$$;
revoke all on function public.admin_manual_customer_collections() from public, anon, authenticated, service_role;
grant execute on function public.admin_manual_customer_collections() to service_role;

create or replace function public.admin_occurrence_financial_blockers()
returns table (occurrence_id uuid, booking_id uuid, entry_type text, blocker text)
language sql stable security definer set search_path = ''
as $$
  select ledger.occurrence_id, occurrence.booking_id, ledger.entry_type, reasons.blocker
  from public.occurrence_earnings_ledger ledger
  join public.booking_occurrences occurrence on occurrence.id = ledger.occurrence_id
  left join public.booking_quotes quote on quote.booking_id = occurrence.booking_id
  cross join lateral (
    select 'verified_service_value_and_collection_allocation_unavailable'::text as blocker
    union all select 'discount_funding_verification_not_configured'
    union all select 'confirmed_price_snapshot_missing' where quote.booking_id is null
    union all select 'advance_collection_not_allocated' where ledger.entry_type = 'customer_cancellation'
    union all select 'verified_collection_missing' where not exists (
      select 1 from public.manual_customer_collections c
      where c.booking_id = occurrence.booking_id and
        (select e.event_type from public.manual_customer_collection_events e
         where e.collection_id = c.id and e.event_type in ('verified','rejected','reversed')
         order by e.id desc limit 1) = 'verified'
        and c.amount_paise > coalesce((select sum(e.amount_paise)
          from public.manual_customer_collection_events e
          where e.collection_id = c.id and e.event_type in ('refund','reversed')),0)
    )
  ) reasons
  where ledger.review_status = 'blocked_financial_source'
  order by ledger.occurrence_id, reasons.blocker;
$$;

commit;
