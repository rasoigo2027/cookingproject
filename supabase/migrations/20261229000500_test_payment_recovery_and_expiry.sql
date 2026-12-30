begin;

-- Enable explicitly in staging only, after deploying the recovery UI and scheduler.
create table public.razorpay_test_hold_policy (
  id boolean primary key default true check (id),
  enabled boolean not null default false
);
insert into public.razorpay_test_hold_policy (id) values (true);
alter table public.razorpay_test_hold_policy enable row level security;
revoke all on public.razorpay_test_hold_policy from public, anon, authenticated, service_role;

create table public.razorpay_test_booking_holds (
  booking_id uuid primary key references public.booking_quotes(booking_id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'paid', 'expired', 'review_required')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default clock_timestamp(),
  check (expires_at = created_at + interval '2 minutes')
);
create index razorpay_test_pending_holds_idx on public.razorpay_test_booking_holds (expires_at)
  where status = 'pending';
alter table public.razorpay_test_booking_holds enable row level security;
revoke all on public.razorpay_test_booking_holds from public, anon, authenticated, service_role;
grant select on public.razorpay_test_booking_holds to service_role;

create table public.razorpay_test_hold_events (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.razorpay_test_booking_holds(booking_id) on delete restrict,
  previous_status text,
  new_status text not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.razorpay_test_hold_events enable row level security;
revoke all on public.razorpay_test_hold_events from public, anon, authenticated, service_role;
grant select on public.razorpay_test_hold_events to service_role;
create trigger razorpay_test_hold_events_immutable before update or delete
on public.razorpay_test_hold_events for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.record_razorpay_test_hold_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if row(new.booking_id, new.customer_id, new.created_at, new.expires_at)
      is distinct from row(old.booking_id, old.customer_id, old.created_at, old.expires_at)
      or old.status <> 'pending' or new.status = 'pending' then
      raise exception 'Payment holds cannot be extended or reopened';
    end if;
    new.updated_at := clock_timestamp();
  end if;
  insert into public.razorpay_test_hold_events (booking_id, previous_status, new_status)
  values (new.booking_id, case when tg_op = 'UPDATE' then old.status end, new.status);
  return new;
end;
$$;
revoke all on function public.record_razorpay_test_hold_event() from public, anon, authenticated, service_role;
create trigger record_razorpay_test_hold_insert after insert
on public.razorpay_test_booking_holds for each row
execute function public.record_razorpay_test_hold_event();
create trigger record_razorpay_test_hold_update before update
on public.razorpay_test_booking_holds for each row
execute function public.record_razorpay_test_hold_event();

create function public.create_razorpay_test_booking_hold()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  started_at timestamptz := clock_timestamp();
begin
  if new.frequency = 'one_time'
    and exists (select 1 from public.razorpay_test_hold_policy where id and enabled)
    and exists (select 1 from public.customer_bookings
      where id = new.booking_id and customer_id = new.customer_id
        and schedule_type = 'one_time' and status = 'confirmed')
  then
    insert into public.razorpay_test_booking_holds (booking_id, customer_id, created_at, expires_at)
    values (new.booking_id, new.customer_id, started_at, started_at + interval '2 minutes');
  end if;
  return new;
end;
$$;
revoke all on function public.create_razorpay_test_booking_hold() from public, anon, authenticated, service_role;
create trigger create_razorpay_test_booking_hold after insert on public.booking_quotes
for each row execute function public.create_razorpay_test_booking_hold();

alter table public.booking_parent_change_events
  alter column actor_id drop not null,
  add column actor_kind text not null default 'user',
  add constraint parent_change_actor_check check (
    (actor_kind = 'user' and actor_id is not null)
    or (actor_kind = 'system_payment_expiry' and actor_id is null)
  );
alter table public.booking_occurrence_assignment_events
  alter column actor_id drop not null,
  add column actor_kind text not null default 'user',
  add constraint occurrence_assignment_actor_check check (
    (actor_kind = 'user' and actor_id is not null)
    or (actor_kind = 'system_payment_expiry' and actor_id is null)
  );

create or replace function public.record_occurrence_assignment_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  previous_cook uuid;
  old_status text;
  actor uuid := auth.uid();
  actor_kind text := 'user';
  event_reason text := current_setting('rasoigo.occurrence_event_reason', true);
begin
  if tg_op = 'INSERT' then
    if new.assigned_cook_id is null and new.status = 'planned' then return new; end if;
  else
    if new.assigned_cook_id is not distinct from old.assigned_cook_id
      and new.status is not distinct from old.status then return new; end if;
    previous_cook := old.assigned_cook_id;
    old_status := old.status;
    if new.status = 'cancelled' and new.assigned_cook_id is null
      and exists (select 1 from public.razorpay_test_booking_holds
        where booking_id = new.booking_id and status = 'expired')
    then
      actor := null;
      actor_kind := 'system_payment_expiry';
      event_reason := 'Two-minute test payment window expired';
    end if;
  end if;
  if (actor is null and actor_kind = 'user') or event_reason is null
    or char_length(btrim(event_reason)) not between 1 and 500 then
    raise exception 'An actor and reason are required for an occurrence transition';
  end if;
  insert into public.booking_occurrence_assignment_events (
    occurrence_id, previous_cook_id, assigned_cook_id, previous_status,
    new_status, actor_id, actor_kind, reason
  ) values (new.id, previous_cook, new.assigned_cook_id, old_status,
    new.status, actor, actor_kind, btrim(event_reason));
  return new;
end;
$$;

create or replace function public.protect_parent_occurrences()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  affected integer;
  saved_reason text := current_setting('rasoigo.occurrence_event_reason', true);
begin
  if row(new.customer_id, new.address_id, new.cook_id, new.cuisine, new.party_size,
         new.schedule_type, new.service_date, new.subscription_start_date, new.weekdays,
         new.recurrence_frequency, new.start_time, new.end_time,
         new.assignment_mode, new.selected_items)
     is distinct from
     row(old.customer_id, old.address_id, old.cook_id, old.cuisine, old.party_size,
         old.schedule_type, old.service_date, old.subscription_start_date, old.weekdays,
         old.recurrence_frequency, old.start_time, old.end_time,
         old.assignment_mode, old.selected_items)
    and exists (select 1 from public.booking_occurrences where booking_id = old.id)
  then
    raise exception 'Contact support before changing a booking with individual visits';
  end if;

  if old.status = 'confirmed' and new.status = 'cancelled'
    and exists (select 1 from public.razorpay_test_booking_holds
      where booking_id = old.id and status = 'expired')
  then
    update public.booking_occurrences set status = 'cancelled', assigned_cook_id = null
    where booking_id = old.id and status in ('planned', 'scheduled');
    get diagnostics affected = row_count;
    insert into public.booking_parent_change_events
      (booking_id, actor_id, actor_kind, previous_status, new_status, reason, affected_occurrences)
    values (old.id, null, 'system_payment_expiry', old.status, new.status,
      'Two-minute test payment window expired', affected);
    return new;
  end if;

  if not exists (select 1 from public.booking_occurrences where booking_id = old.id)
    or new.status is not distinct from old.status then return new; end if;
  if old.status <> 'confirmed' or new.status <> 'cancelled'
    or auth.uid() is distinct from old.customer_id then
    raise exception 'This booking status change is not available';
  end if;
  if exists (
    select 1 from public.booking_occurrences as occurrence
    left join public.booking_visits as visit on visit.occurrence_id = occurrence.id
    where occurrence.booking_id = old.id
      and (
        (visit.completed_at is null and (visit.arrived_at is not null or visit.started_at is not null))
        or (occurrence.status = 'scheduled'
          and ((occurrence.service_date + occurrence.start_time) at time zone 'Asia/Kolkata') <= statement_timestamp()
          and ((occurrence.service_date + occurrence.end_time) at time zone 'Asia/Kolkata') > statement_timestamp())
      )
  ) then raise exception 'Contact support before cancelling a visit in progress'; end if;
  perform set_config('rasoigo.occurrence_event_reason', 'Customer cancelled booking', true);
  update public.booking_occurrences as occurrence
  set status = 'cancelled', assigned_cook_id = null
  where occurrence.booking_id = old.id and occurrence.status in ('planned', 'scheduled')
    and ((occurrence.service_date + occurrence.start_time) at time zone 'Asia/Kolkata') > statement_timestamp()
    and not exists (select 1 from public.booking_visits as visit
      where visit.occurrence_id = occurrence.id and visit.completed_at is not null);
  get diagnostics affected = row_count;
  perform set_config('rasoigo.occurrence_event_reason', coalesce(saved_reason, ''), true);
  insert into public.booking_parent_change_events
    (booking_id, actor_id, previous_status, new_status, reason, affected_occurrences)
  values (old.id, auth.uid(), old.status, new.status, 'Customer cancelled booking', affected);
  return new;
end;
$$;

create function public.expire_razorpay_test_booking(p_booking_id uuid, p_customer_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  booking public.customer_bookings%rowtype;
  hold public.razorpay_test_booking_holds%rowtype;
begin
  select * into booking from public.customer_bookings
    where id = p_booking_id and customer_id = p_customer_id for update;
  if not found then return 'not_held'; end if;
  select * into hold from public.razorpay_test_booking_holds where booking_id = booking.id for update;
  if not found then return 'not_held'; end if;
  if hold.status <> 'pending' or clock_timestamp() < hold.expires_at then return hold.status; end if;
  if exists (select 1 from public.booking_visits v
    left join public.booking_occurrences o on o.id = v.occurrence_id
    where coalesce(v.booking_id, o.booking_id) = booking.id
      and (v.arrived_at is not null or v.started_at is not null or v.completed_at is not null))
  then
    update public.razorpay_test_booking_holds set status = 'review_required' where booking_id = booking.id;
    return 'review_required';
  end if;
  update public.razorpay_test_booking_holds set status = 'expired' where booking_id = booking.id;
  update public.customer_bookings set status = 'cancelled'
    where id = booking.id and status = 'confirmed';
  return 'expired';
end;
$$;
revoke all on function public.expire_razorpay_test_booking(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.remove_unscheduled_booking_visits()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.razorpay_test_booking_holds
    where booking_id = new.id and status = 'expired') then return new; end if;
  delete from public.booking_visits as visit
  where visit.booking_id = new.id and visit.started_at is null and visit.completed_at is null
    and not public.booking_visit_matches_schedule(new.id, visit.service_date);
  return new;
end;
$$;

create function public.run_razorpay_test_booking_expiry()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  booking record;
  processed integer := 0;
begin
  for booking in
    select b.id, b.customer_id from public.razorpay_test_booking_holds h
    join public.customer_bookings b on b.id = h.booking_id
    where h.status = 'pending' and h.expires_at <= clock_timestamp()
    order by h.expires_at, b.id limit 100 for update of b skip locked
  loop
    perform public.expire_razorpay_test_booking(booking.id, booking.customer_id);
    processed := processed + 1;
  end loop;
  return processed;
end;
$$;
revoke all on function public.run_razorpay_test_booking_expiry() from public, anon, authenticated, service_role;
grant execute on function public.run_razorpay_test_booking_expiry() to service_role;

create function public.get_razorpay_test_payment_hold(p_booking_id uuid, p_customer_id uuid)
returns table (status text, expires_at timestamptz, server_now timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.customer_bookings where id = p_booking_id and customer_id = p_customer_id;
  if not found then raise exception 'Booking not found'; end if;
  perform public.expire_razorpay_test_booking(p_booking_id, p_customer_id);
  return query select h.status, h.expires_at, clock_timestamp()
    from public.razorpay_test_booking_holds h
    where h.booking_id = p_booking_id and h.customer_id = p_customer_id;
end;
$$;
revoke all on function public.get_razorpay_test_payment_hold(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_razorpay_test_payment_hold(uuid, uuid) to service_role;

alter function public.reserve_razorpay_test_order(uuid,uuid,text) rename to reserve_razorpay_test_order_before_holds;
revoke all on function public.reserve_razorpay_test_order_before_holds(uuid,uuid,text)
  from public, anon, authenticated, service_role;
create function public.reserve_razorpay_test_order(p_booking_id uuid, p_customer_id uuid, p_key_id text)
returns table (
  outcome text, amount_paise bigint, currency text, receipt text, claim_id uuid, provider_order_id text
)
language plpgsql security definer set search_path = '' as $$
begin
  if public.expire_razorpay_test_booking(p_booking_id, p_customer_id)
    not in ('not_held', 'pending') then return; end if;
  return query select * from public.reserve_razorpay_test_order_before_holds(p_booking_id, p_customer_id, p_key_id);
end;
$$;
revoke all on function public.reserve_razorpay_test_order(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.reserve_razorpay_test_order(uuid,uuid,text) to service_role;

alter function public.record_razorpay_test_verified_payment(uuid,uuid,text,text,text,bigint,text)
  rename to record_razorpay_test_verified_payment_before_holds;
revoke all on function public.record_razorpay_test_verified_payment_before_holds(uuid,uuid,text,text,text,bigint,text)
  from public, anon, authenticated, service_role;
create function public.record_razorpay_test_verified_payment(
  p_booking_id uuid, p_customer_id uuid, p_order_id text, p_payment_id text,
  p_key_id text, p_amount_paise bigint, p_currency text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  result text;
begin
  perform public.expire_razorpay_test_booking(p_booking_id, p_customer_id);
  result := public.record_razorpay_test_verified_payment_before_holds(
    p_booking_id, p_customer_id, p_order_id, p_payment_id, p_key_id, p_amount_paise, p_currency);
  if result = 'verified' then
    update public.razorpay_test_booking_holds set status = 'paid'
      where booking_id = p_booking_id and status = 'pending';
    if exists (select 1 from public.razorpay_test_booking_holds
      where booking_id = p_booking_id and status in ('expired', 'review_required')) then
      return 'review_required';
    end if;
  end if;
  return result;
end;
$$;
revoke all on function public.record_razorpay_test_verified_payment(uuid,uuid,text,text,text,bigint,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_razorpay_test_verified_payment(uuid,uuid,text,text,text,bigint,text) to service_role;

create function public.guard_unpaid_test_visit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  parent_id uuid;
begin
  if new.arrived_at is null and new.started_at is null and new.completed_at is null then return new; end if;
  parent_id := coalesce(new.booking_id, (select booking_id from public.booking_occurrences where id = new.occurrence_id));
  perform 1 from public.customer_bookings where id = parent_id for update;
  if exists (select 1 from public.razorpay_test_booking_holds where booking_id = parent_id and status <> 'paid') then
    raise exception 'Test payment must be verified before starting this visit';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_unpaid_test_visit() from public, anon, authenticated, service_role;
create trigger guard_unpaid_test_visit before insert or update on public.booking_visits
for each row execute function public.guard_unpaid_test_visit();

grant select on public.razorpay_test_orders to service_role;

notify pgrst, 'reload schema';
commit;
