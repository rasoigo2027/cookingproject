begin;

alter table public.booking_quotes
  add column tax_amount_paise bigint check (tax_amount_paise >= 0),
  add column customer_discount_paise bigint check (customer_discount_paise >= 0),
  add column rasoigo_subsidy_paise bigint check (rasoigo_subsidy_paise >= 0),
  add column financial_breakdown_verified boolean not null default false
    check (financial_breakdown_verified = false);

create table public.occurrence_receipt_allocation_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  event_type text not null check (event_type in ('allocated', 'released')),
  allocation_id uuid references public.occurrence_receipt_allocation_events(id) on delete restrict,
  booking_id uuid not null references public.customer_bookings(id) on delete restrict,
  occurrence_id uuid not null references public.booking_occurrences(id) on delete restrict,
  collection_id uuid not null references public.manual_customer_collections(id) on delete restrict,
  amount_paise bigint not null check (amount_paise between 1 and 1000000000000),
  reason text not null check (char_length(btrim(reason)) between 10 and 500),
  actor_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  check ((event_type = 'allocated' and allocation_id is null)
    or (event_type = 'released' and allocation_id is not null))
);
create index occurrence_receipt_allocation_collection_idx
  on public.occurrence_receipt_allocation_events (collection_id);
create index occurrence_receipt_allocation_booking_idx
  on public.occurrence_receipt_allocation_events (booking_id);
create index occurrence_receipt_allocation_parent_idx
  on public.occurrence_receipt_allocation_events (allocation_id);
alter table public.occurrence_receipt_allocation_events enable row level security;
revoke all on public.occurrence_receipt_allocation_events from public, anon, authenticated, service_role;
grant select on public.occurrence_receipt_allocation_events to service_role;
create trigger occurrence_receipt_allocation_events_immutable before update or delete
on public.occurrence_receipt_allocation_events for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.admin_allocate_occurrence_receipt(
  p_request_id uuid, p_collection_id uuid, p_occurrence_id uuid,
  p_amount_paise bigint, p_reason text, p_actor uuid
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  parent_id uuid;
  booking public.customer_bookings%rowtype;
  collection public.manual_customer_collections%rowtype;
  occurrence public.booking_occurrences%rowtype;
  quote public.booking_quotes%rowtype;
  existing public.occurrence_receipt_allocation_events%rowtype;
  current_status text;
  deductions bigint;
  collection_allocated bigint;
  booking_allocated bigint;
  result_id uuid;
begin
  if p_request_id is null or p_collection_id is null or p_occurrence_id is null
    or p_amount_paise is null or p_amount_paise not between 1 and 1000000000000
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 500
    or p_actor is null or not exists (select 1 from auth.users where id = p_actor)
  then raise exception 'Invalid allocation details'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into existing from public.occurrence_receipt_allocation_events where request_id = p_request_id;
  if found then
    if existing.event_type <> 'allocated' or existing.collection_id is distinct from p_collection_id
      or existing.occurrence_id is distinct from p_occurrence_id
      or existing.amount_paise is distinct from p_amount_paise
      or existing.reason is distinct from btrim(p_reason) or existing.actor_id is distinct from p_actor
    then raise exception 'Request ID already used for a different allocation'; end if;
    return existing.id;
  end if;
  select booking_id into parent_id from public.manual_customer_collections where id = p_collection_id;
  if not found then raise exception 'Collection not found'; end if;
  select * into booking from public.customer_bookings where id = parent_id for update;
  select * into collection from public.manual_customer_collections where id = p_collection_id for update;
  select * into occurrence from public.booking_occurrences where id = p_occurrence_id for update;
  if not found or occurrence.booking_id is distinct from booking.id
    or collection.customer_id is distinct from booking.customer_id then
    raise exception 'Collection and occurrence do not match';
  end if;
  select * into quote from public.booking_quotes where booking_id = booking.id;
  if not found or booking.schedule_type <> 'one_time' or quote.frequency <> 'one_time'
    or quote.visit_count <> 1 or quote.customer_id is distinct from booking.customer_id
    or quote.currency <> 'INR' or quote.service_duration_minutes <> occurrence.duration_minutes
  then raise exception 'A matching one-time quote is required'; end if;
  if exists (select 1 from public.booking_visits legacy
    where legacy.booking_id = booking.id and legacy.occurrence_id is null) then
    raise exception 'Legacy visit history requires review before allocation';
  end if;
  select e.event_type into current_status from public.manual_customer_collection_events e
    where e.collection_id = collection.id and e.event_type in ('verified', 'rejected', 'reversed')
    order by e.id desc limit 1;
  if current_status is distinct from 'verified' then
    raise exception 'A verified collection is required';
  end if;
  select coalesce(sum(e.amount_paise), 0) into deductions from public.manual_customer_collection_events e
    where e.collection_id = collection.id and e.event_type in ('refund', 'reversed');
  select coalesce(sum(case when e.event_type = 'allocated' then e.amount_paise else -e.amount_paise end), 0)
    into collection_allocated from public.occurrence_receipt_allocation_events e
    where e.collection_id = collection.id;
  select coalesce(sum(case when e.event_type = 'allocated' then e.amount_paise else -e.amount_paise end), 0)
    into booking_allocated from public.occurrence_receipt_allocation_events e
    where e.booking_id = booking.id;
  if p_amount_paise > collection.amount_paise - deductions - collection_allocated then
    raise exception 'Allocation exceeds the verified collection balance';
  end if;
  if p_amount_paise > quote.total::bigint * 100 - booking_allocated then
    raise exception 'Allocation exceeds the quoted booking total';
  end if;
  insert into public.occurrence_receipt_allocation_events
    (request_id, event_type, booking_id, occurrence_id, collection_id, amount_paise, reason, actor_id)
  values (p_request_id, 'allocated', booking.id, occurrence.id, collection.id, p_amount_paise, btrim(p_reason), p_actor)
  returning id into result_id;
  return result_id;
end;
$$;
revoke all on function public.admin_allocate_occurrence_receipt(uuid,uuid,uuid,bigint,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_allocate_occurrence_receipt(uuid,uuid,uuid,bigint,text,uuid)
  to service_role;

create function public.admin_release_occurrence_receipt(
  p_request_id uuid, p_allocation_id uuid, p_amount_paise bigint, p_reason text, p_actor uuid
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  parent_id uuid;
  existing public.occurrence_receipt_allocation_events%rowtype;
  allocation public.occurrence_receipt_allocation_events%rowtype;
  released bigint;
  result_id uuid;
begin
  if p_request_id is null or p_allocation_id is null
    or p_amount_paise is null or p_amount_paise not between 1 and 1000000000000
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 500
    or p_actor is null or not exists (select 1 from auth.users where id = p_actor)
  then raise exception 'Invalid allocation adjustment'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into existing from public.occurrence_receipt_allocation_events where request_id = p_request_id;
  if found then
    if existing.event_type <> 'released' or existing.allocation_id is distinct from p_allocation_id
      or existing.amount_paise is distinct from p_amount_paise
      or existing.reason is distinct from btrim(p_reason) or existing.actor_id is distinct from p_actor
    then raise exception 'Request ID already used for a different allocation'; end if;
    return existing.id;
  end if;
  select * into allocation from public.occurrence_receipt_allocation_events
    where id = p_allocation_id and event_type = 'allocated';
  if not found then raise exception 'Allocation not found'; end if;
  parent_id := allocation.booking_id;
  perform 1 from public.customer_bookings where id = parent_id for update;
  perform 1 from public.manual_customer_collections where id = allocation.collection_id for update;
  perform 1 from public.booking_occurrences where id = allocation.occurrence_id for update;
  select coalesce(sum(e.amount_paise),0) into released
    from public.occurrence_receipt_allocation_events e
    where e.allocation_id = allocation.id and e.event_type = 'released';
  if p_amount_paise > allocation.amount_paise - released then
    raise exception 'Adjustment exceeds the allocated amount';
  end if;
  insert into public.occurrence_receipt_allocation_events
    (request_id, event_type, allocation_id, booking_id, occurrence_id, collection_id, amount_paise, reason, actor_id)
  values (p_request_id, 'released', allocation.id, allocation.booking_id, allocation.occurrence_id,
    allocation.collection_id, p_amount_paise, btrim(p_reason), p_actor)
  returning id into result_id;
  return result_id;
end;
$$;
revoke all on function public.admin_release_occurrence_receipt(uuid,uuid,bigint,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_release_occurrence_receipt(uuid,uuid,bigint,text,uuid)
  to service_role;

create function public.admin_occurrence_receipt_allocations()
returns table (
  allocation_id uuid, collection_id uuid, booking_id uuid, occurrence_id uuid,
  amount_paise bigint, released_paise bigint, source_disputed boolean,
  reason text, actor_id uuid, created_at timestamptz, release_history jsonb
)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.collection_id, a.booking_id, a.occurrence_id, a.amount_paise,
    coalesce((select sum(r.amount_paise) from public.occurrence_receipt_allocation_events r
      where r.allocation_id = a.id and r.event_type = 'released'),0)::bigint,
    (select coalesce(sum(case when e.event_type = 'allocated' then e.amount_paise else -e.amount_paise end),0)
      from public.occurrence_receipt_allocation_events e where e.collection_id = a.collection_id)
      > greatest(0, c.amount_paise - coalesce((select sum(e.amount_paise)
        from public.manual_customer_collection_events e where e.collection_id = c.id
          and e.event_type in ('refund','reversed')),0)),
    a.reason, a.actor_id, a.created_at,
    coalesce((select jsonb_agg(jsonb_build_object(
      'amount_paise', r.amount_paise, 'reason', r.reason, 'actor_id', r.actor_id, 'created_at', r.created_at
    ) order by r.created_at, r.id)
      from public.occurrence_receipt_allocation_events r
      where r.allocation_id = a.id and r.event_type = 'released'), '[]'::jsonb)
  from public.occurrence_receipt_allocation_events a
  join public.manual_customer_collections c on c.id = a.collection_id
  where a.event_type = 'allocated'
  order by a.created_at desc, a.id;
$$;
revoke all on function public.admin_occurrence_receipt_allocations() from public, anon, authenticated, service_role;
grant execute on function public.admin_occurrence_receipt_allocations() to service_role;

create function public.my_occurrence_cancellation_earnings_review()
returns table (occurrence_id uuid, service_date date)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.service_date
  from public.occurrence_earnings_ledger l
  join public.booking_occurrences o on o.id = l.occurrence_id
  where auth.uid() is not null and l.cook_id = auth.uid()
    and l.entry_type = 'customer_cancellation' and l.review_status = 'blocked_financial_source'
  order by o.service_date desc, o.id;
$$;
revoke all on function public.my_occurrence_cancellation_earnings_review()
  from public, anon, authenticated, service_role;
grant execute on function public.my_occurrence_cancellation_earnings_review() to authenticated;

commit;
