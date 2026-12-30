begin;

alter table public.cook_leave_requests
  add column request_group_id uuid,
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references auth.users(id) on delete restrict,
  add column leave_days numeric,
  add column paid_days numeric not null default 0,
  add column unpaid_days numeric not null default 0,
  add column entitlement_status text not null default 'unallocated';
update public.cook_leave_requests
set request_group_id = id,
  entitlement_status = case when status = 'approved' then 'unclassified' else 'unallocated' end;
alter table public.cook_leave_requests
  alter column request_group_id set not null,
  alter column request_group_id set default gen_random_uuid(),
  alter column reason drop not null;
do $$
declare item record;
begin
  for item in select conname from pg_constraint
    where conrelid = 'public.cook_leave_requests'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) like '%status%' or pg_get_constraintdef(oid) like '%reason%')
  loop execute format('alter table public.cook_leave_requests drop constraint %I', item.conname); end loop;
end;
$$;
alter table public.cook_leave_requests
  add check (reason is null or char_length(btrim(reason)) between 1 and 500),
  add check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  add check ((reviewed_by is null) = (reviewed_at is null)),
  add check (status not in ('approved', 'rejected') or reviewed_by is not null),
  add check (status <> 'pending' or reviewed_by is null),
  add check ((status = 'cancelled' and cancelled_at is not null and cancelled_by is not null)
    or (status <> 'cancelled' and cancelled_at is null and cancelled_by is null)),
  add check (entitlement_status in ('unallocated', 'classified', 'unclassified')),
  add check (paid_days >= 0 and unpaid_days >= 0 and paid_days <= 1),
  add check (entitlement_status <> 'classified' or
    (leave_days > 0 and leave_days <= 1 and paid_days + unpaid_days = leave_days));
create index cook_leave_group_idx on public.cook_leave_requests(request_group_id, leave_date);
create index cook_leave_active_lookup on public.cook_leave_requests(cook_id, leave_date)
  where status in ('pending', 'approved');
alter table public.cook_leave_audit drop constraint cook_leave_audit_action_check;
alter table public.cook_leave_audit
  add column details jsonb not null default '{}'::jsonb,
  add check (action in ('submitted', 'approved', 'rejected', 'cancelled', 'approval_blocked'));
create trigger cook_leave_audit_immutable before update or delete on public.cook_leave_audit
  for each row execute function public.reject_availability_event_changes();
revoke insert, update, delete on public.cook_leave_requests, public.cook_leave_audit from service_role;

create function public.cook_leave_fraction(p_cook uuid, p_date date, p_start time, p_end time, p_full boolean)
returns numeric language sql stable security definer set search_path = '' as $$
  select case when p_full then 1::numeric
    else coalesce(least(1, round(sum(greatest(0, extract(epoch from
      least(w.ends, p_end) - greatest(w.starts, p_start))) / 60)
      / nullif(least(480, sum(extract(epoch from w.ends - w.starts) / 60)), 0), 8)), 0) end
  from public.cook_availability_on_date(p_cook, p_date) availability
  cross join lateral (values (availability.morning_from, availability.morning_to),
    (availability.evening_from, availability.evening_to)) w(starts, ends)
  where availability.working_day and availability.configured and w.ends > w.starts;
$$;
revoke all on function public.cook_leave_fraction(uuid, date, time, time, boolean)
  from public, anon, authenticated, service_role;

create function public.submit_cook_leave_range(
  p_from date, p_until date, p_start time, p_end time, p_full_day boolean, p_reason text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare cook uuid := auth.uid(); group_id uuid := gen_random_uuid(); day date; new_id uuid;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Leave changes require read committed isolation'; end if;
  if cook is null or p_from is null or p_until is null or not isfinite(p_from) or not isfinite(p_until)
    or p_from < (statement_timestamp() at time zone 'Asia/Kolkata')::date
    or p_until < p_from or p_until - p_from >= 31 or p_full_day is null
    or char_length(coalesce(btrim(p_reason), '')) > 500
    or (not p_full_day and (p_from <> p_until or p_start is null or p_end is null or p_start >= p_end))
  then raise exception 'Choose valid leave dates (at most 31 days) and times'; end if;
  perform 1 from public.cook_profiles where id = cook and is_active for update;
  if not found then raise exception 'Active cook profile required'; end if;
  if exists (select 1 from public.cook_leave_requests request where request.cook_id = cook
    and request.status in ('pending', 'approved') and request.leave_date between p_from and p_until
    and (p_full_day or (request.start_time < p_end and request.end_time > p_start)))
  then raise exception 'Leave overlaps an existing pending or approved request'; end if;
  for day in select d::date from generate_series(p_from::timestamp, p_until::timestamp, interval '1 day') d loop
    if not p_full_day and public.cook_leave_fraction(cook, day, p_start, p_end, false) <= 0
    then raise exception 'Partial leave must overlap saved working hours'; end if;
    new_id := case when day = p_from then group_id else gen_random_uuid() end;
    insert into public.cook_leave_requests(id, request_group_id, cook_id, leave_date, start_time,
      end_time, full_day, reason) values(new_id, group_id, cook, day,
      case when p_full_day then '00:00'::time else p_start end,
      case when p_full_day then '24:00'::time else p_end end, p_full_day, nullif(btrim(p_reason), ''));
    insert into public.cook_leave_audit(leave_id, actor_id, action, details)
      values(new_id, cook, 'submitted', jsonb_build_object('group_id', group_id, 'from', p_from, 'until', p_until));
  end loop;
  return group_id;
end;
$$;
revoke all on function public.submit_cook_leave_range(date,date,time,time,boolean,text)
  from public, anon, authenticated, service_role;
grant execute on function public.submit_cook_leave_range(date,date,time,time,boolean,text) to authenticated;
create or replace function public.submit_cook_leave(p_date date,p_start time,p_end time,p_full_day boolean,p_reason text)
returns uuid language sql security definer set search_path = '' as $$
  select public.submit_cook_leave_range(p_date,p_date,p_start,p_end,p_full_day,p_reason);
$$;

create function public.cook_leave_entitlement(p_leave_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare request public.cook_leave_requests%rowtype; item record; used numeric; fraction numeric;
  paid numeric; allocated jsonb := '[]'::jsonb; month date := null;
begin
  select * into request from public.cook_leave_requests where id = p_leave_id;
  if not found then raise exception 'Leave request not found'; end if;
  for item in select * from public.cook_leave_requests where request_group_id = request.request_group_id
    order by leave_date, id loop
    if month is distinct from date_trunc('month', item.leave_date)::date then
      month := date_trunc('month', item.leave_date)::date;
      if exists (select 1 from public.cook_leave_requests
        where cook_id=request.cook_id and status='approved' and entitlement_status='unclassified'
          and request_group_id<>request.request_group_id
          and leave_date>=month and leave_date<month+interval '1 month'
          and public.cook_leave_fraction(cook_id,leave_date,start_time,end_time,full_day)<=0) then
        raise exception 'Historical leave entitlement cannot be reconstructed for this month. Review working-window history before approving new leave.';
      end if;
      select coalesce(sum(case when entitlement_status = 'classified' then paid_days
        else public.cook_leave_fraction(cook_id, leave_date, start_time, end_time, full_day) end),0)
      into used from public.cook_leave_requests
      where cook_id = request.cook_id and status = 'approved'
        and request_group_id <> request.request_group_id
        and leave_date >= month and leave_date < month + interval '1 month';
    end if;
    fraction := public.cook_leave_fraction(item.cook_id,item.leave_date,item.start_time,item.end_time,item.full_day);
    if fraction<=0 then raise exception 'Partial leave no longer overlaps the saved working windows'; end if;
    paid := least(fraction,greatest(0,2-used));
    allocated := allocated || jsonb_build_array(jsonb_build_object(
      'id',item.id,'date',item.leave_date,'days',fraction,'paid',paid,'unpaid',fraction-paid));
    used := used + paid;
  end loop;
  return allocated;
end;
$$;
revoke all on function public.cook_leave_entitlement(uuid) from public, anon, authenticated, service_role;

create function public.leave_preview_capacity(p_cook uuid,p_date date,p_start time,p_end time)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.cook_day_capacity(p_cook,p_date,null,null,null,null,null,
    to_jsonb(cook) || jsonb_build_object('_proposed_leave',jsonb_build_object('start',p_start,'end',p_end)))
  from public.cook_profiles cook where cook.id = p_cook;
$$;
revoke all on function public.leave_preview_capacity(uuid,date,time,time)
  from public, anon, authenticated, service_role;

create function public.workforce_capacity_covers_window(p_capacity jsonb,p_start timestamptz,p_end timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select (p_capacity->>'eligible')::boolean and (p_capacity->>'within_capacity')::boolean
    and exists (select 1 from jsonb_array_elements(p_capacity->'shifts') w
      where (w->>'start')::timestamptz <= p_start and (w->>'end')::timestamptz >= p_end)
    and not exists (select 1 from jsonb_array_elements(p_capacity->'leave') w
      where (w->>'start')::timestamptz < p_end and (w->>'end')::timestamptz > p_start);
$$;
revoke all on function public.workforce_capacity_covers_window(jsonb,timestamptz,timestamptz)
  from public, anon, authenticated, service_role;

create function public.preview_cook_leave(p_leave_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare request public.cook_leave_requests%rowtype; conflicts jsonb; impact jsonb;
begin
  select * into request from public.cook_leave_requests where id = p_leave_id;
  if not found then raise exception 'Leave request not found'; end if;
  with days as (
    select * from public.cook_leave_requests where request_group_id = request.request_group_id
  ), affected as (
    select day.leave_date,visit.*,cook.display_name
    from days day cross join lateral public.workforce_day_visits(day.leave_date,day.cook_id) visit
    join public.cook_profiles cook on cook.id = day.cook_id
    cross join lateral (select public.leave_preview_capacity(day.cook_id,day.leave_date,day.start_time,day.end_time) value) capacity
    where (visit.starts_at < (day.leave_date+day.end_time) at time zone 'Asia/Kolkata'
      and visit.ends_at > (day.leave_date+day.start_time) at time zone 'Asia/Kolkata')
      or not (capacity.value->>'within_capacity')::boolean
      or exists (select 1 from jsonb_array_elements(capacity.value->'busy') busy
        where (busy->>'start')::timestamptz < (day.leave_date+day.end_time) at time zone 'Asia/Kolkata'
          and (busy->>'end')::timestamptz > (day.leave_date+day.start_time) at time zone 'Asia/Kolkata')
  )
  select coalesce(jsonb_agg(jsonb_build_object('cook_id',cook_id,'cook_name',display_name,
    'booking_id',booking_id,'occurrence_id',occurrence_id,'date',leave_date,
    'start',to_char(starts_at at time zone 'Asia/Kolkata','HH24:MI'),
    'end',to_char(ends_at at time zone 'Asia/Kolkata','HH24:MI'),
    'recurring_series',false,'reason','Leave overlaps confirmed work or reduces its cooking, travel and buffer capacity')
    order by leave_date,starts_at,visit_key),'[]'::jsonb) into conflicts from affected;
  with days as (
    select * from public.cook_leave_requests where request_group_id = request.request_group_id
  ), capacities as materialized (
    select day.leave_date,cook.id,
      public.cook_day_capacity(cook.id,day.leave_date) as before,
      case when cook.id=day.cook_id then public.leave_preview_capacity(cook.id,day.leave_date,day.start_time,day.end_time)
        else public.cook_day_capacity(cook.id,day.leave_date) end as after
    from days day cross join public.cook_profiles cook
  ), slots as (
    select day.leave_date,area.id as area_id,area.name,hour,
      (day.leave_date+make_time(hour,0,0)) at time zone 'Asia/Kolkata' as starts,
      (day.leave_date+make_time(hour+1,0,0)) at time zone 'Asia/Kolkata' as ends
    from days day join public.cook_service_areas coverage on coverage.cook_id=day.cook_id
    join public.service_areas area on area.id=coverage.service_area_id and area.is_active
    cross join generate_series(6,20) hour
    where make_time(hour,0,0)<day.end_time and make_time(hour+1,0,0)>day.start_time
  ), counts as (
    select slots.*,
      (select count(*) from capacities capacity join public.cook_service_areas coverage on coverage.cook_id=capacity.id
        where capacity.leave_date=slots.leave_date and coverage.service_area_id=slots.area_id
          and public.workforce_capacity_covers_window(capacity.before,slots.starts,slots.ends)) as before,
      (select count(*) from capacities capacity join public.cook_service_areas coverage on coverage.cook_id=capacity.id
        where capacity.leave_date=slots.leave_date and coverage.service_area_id=slots.area_id
          and public.workforce_capacity_covers_window(capacity.after,slots.starts,slots.ends)) as after,
      (select coalesce(max(concurrent),0) from (
        select sum(change) over(order by at rows unbounded preceding) concurrent
        from (select at,sum(change) change from (
            select starts_at,ends_at,service_area_id from public.workforce_day_visits(slots.leave_date)
            union all
            select occurrence.interval_start,occurrence.interval_end,occurrence.service_area_id
            from public.admin_workforce_occurrences(slots.leave_date) occurrence
            join public.customer_bookings booking on booking.id=occurrence.booking_id and booking.status='confirmed'
            where occurrence.status='planned' and occurrence.interval_source='scheduled'
              and not public.legacy_parent_reservation_required(occurrence.booking_id,slots.leave_date)
          ) visit
          cross join lateral (values(greatest(visit.starts_at,slots.starts),1),(least(visit.ends_at,slots.ends),-1)) event(at,change)
          where visit.service_area_id=slots.area_id and visit.starts_at<slots.ends and visit.ends_at>slots.starts
          group by at) events) peaks) as demand
    from slots
  )
  select coalesce(jsonb_agg(jsonb_build_object('date',leave_date,'area_id',area_id,'locality',name,
    'hour',hour,'before',before,'after',after,'demand',demand,'required',ceil(demand*1.20),
    'shortage_before',greatest(0,ceil(demand*1.20)-before),
    'shortage_after',greatest(0,ceil(demand*1.20)-after)) order by leave_date,name,hour),'[]'::jsonb)
    into impact from counts;
  return jsonb_build_object('conflicts',conflicts,'impact',impact,
    'entitlement',public.cook_leave_entitlement(p_leave_id));
end;
$$;
revoke all on function public.preview_cook_leave(uuid) from public, anon, authenticated, service_role;
grant execute on function public.preview_cook_leave(uuid) to service_role;

create function public.decide_cook_leave(p_leave_id uuid,p_actor uuid,p_decision text,p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare request public.cook_leave_requests%rowtype; preview jsonb; allocation jsonb; item record;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Leave changes require read committed isolation'; end if;
  if p_actor is null or not exists(select 1 from auth.users where id=p_actor)
    or p_decision not in ('approved','rejected') or p_decision is null
    or char_length(coalesce(p_note,''))>500 then raise exception 'Invalid leave decision'; end if;
  select * into request from public.cook_leave_requests where id=p_leave_id;
  if not found then raise exception 'Leave request not found'; end if;
  perform 1 from public.cook_profiles where id=request.cook_id for update;
  perform 1 from public.cook_leave_requests where request_group_id=request.request_group_id order by id for update;
  if request.cook_id=p_actor or exists(select 1 from public.cook_leave_requests
    where request_group_id=request.request_group_id and status<>'pending')
  then raise exception 'Leave request cannot be reviewed'; end if;
  if p_decision='approved' then
    if exists(select 1 from public.cook_leave_requests where request_group_id=request.request_group_id
      and leave_date<(statement_timestamp() at time zone 'Asia/Kolkata')::date)
    then raise exception 'Past leave cannot be approved'; end if;
    if exists(select 1 from public.cook_leave_requests own join public.cook_leave_requests other
      on other.cook_id=own.cook_id and other.leave_date=own.leave_date
      and other.request_group_id<>own.request_group_id and other.status in ('pending','approved')
      and own.start_time<other.end_time and own.end_time>other.start_time
      where own.request_group_id=request.request_group_id)
    then raise exception 'Leave overlaps another active request'; end if;
    preview := public.preview_cook_leave(p_leave_id);
    if jsonb_array_length(preview->'conflicts')>0 or exists(select 1 from jsonb_array_elements(preview->'entitlement') e
      where (e->>'days')::numeric<=0) then
      insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
        values(p_leave_id,p_actor,'approval_blocked',nullif(btrim(p_note),''),preview);
      return jsonb_build_object('saved',false,'preview',preview);
    end if;
    for allocation in select value from jsonb_array_elements(preview->'entitlement') loop
      update public.cook_leave_requests set leave_days=(allocation->>'days')::numeric,
        paid_days=(allocation->>'paid')::numeric,unpaid_days=(allocation->>'unpaid')::numeric,
        entitlement_status='classified' where id=(allocation->>'id')::uuid;
    end loop;
  end if;
  update public.cook_leave_requests set status=p_decision,reviewed_by=p_actor,
    reviewed_at=clock_timestamp(),review_note=nullif(btrim(p_note),'') where request_group_id=request.request_group_id;
  for item in select * from public.cook_leave_requests where request_group_id=request.request_group_id loop
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(item.id,p_actor,p_decision,nullif(btrim(p_note),''),
        jsonb_build_object('paid',item.paid_days,'unpaid',item.unpaid_days,'days',item.leave_days));
  end loop;
  return jsonb_build_object('saved',true);
end;
$$;
revoke all on function public.decide_cook_leave(uuid,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.decide_cook_leave(uuid,uuid,text,text) to service_role;
create or replace function public.review_cook_leave(p_leave_id uuid,p_reviewer_id uuid,p_decision text,p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (public.decide_cook_leave(p_leave_id,p_reviewer_id,p_decision,p_note)->>'saved')::boolean
    then raise exception 'Leave conflicts with confirmed visits'; end if;
end;
$$;

create function public.cancel_cook_leave(p_leave_id uuid,p_admin_actor uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare request public.cook_leave_requests%rowtype; actor uuid := auth.uid(); item record;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Leave changes require read committed isolation'; end if;
  if p_admin_actor is not null then
    if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
      and coalesce(current_setting('request.jwt.claims',true),'{}')::jsonb->>'role' is distinct from 'service_role'
    then raise exception 'Admin authorization required'; end if;
    actor := p_admin_actor;
  end if;
  select * into request from public.cook_leave_requests where id=p_leave_id;
  if not found or actor is null or not exists(select 1 from auth.users where id=actor)
    or (p_admin_actor is null and request.cook_id<>actor)
    then raise exception 'Leave request cannot be cancelled'; end if;
  perform 1 from public.cook_profiles where id=request.cook_id for update;
  perform 1 from public.cook_leave_requests where request_group_id=request.request_group_id order by id for update;
  if exists(select 1 from public.cook_leave_requests where request_group_id=request.request_group_id
    and status not in ('pending','approved'))
    or (exists(select 1 from public.cook_leave_requests where request_group_id=request.request_group_id and status='approved')
      and (p_admin_actor is null or exists(select 1 from public.cook_leave_requests
        where request_group_id=request.request_group_id
          and (leave_date+start_time) at time zone 'Asia/Kolkata' <= statement_timestamp())))
  then raise exception 'Only admins can cancel approved leave, before the entire period starts'; end if;
  update public.cook_leave_requests set status='cancelled',cancelled_by=actor,cancelled_at=clock_timestamp()
    where request_group_id=request.request_group_id;
  for item in select * from public.cook_leave_requests where request_group_id=request.request_group_id loop
    insert into public.cook_leave_audit(leave_id,actor_id,action,details)
      values(item.id,actor,'cancelled',jsonb_build_object('paid_released',item.paid_days,'unpaid',item.unpaid_days));
  end loop;
end;
$$;
revoke all on function public.cancel_cook_leave(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.cancel_cook_leave(uuid,uuid) to authenticated,service_role;

create or replace function public.cook_day_capacity(
  p_cook_id uuid, p_date date,
  p_exclude_booking_id uuid default null, p_exclude_occurrence_id uuid default null,
  p_candidate_address uuid default null, p_candidate_start time default null,
  p_candidate_end time default null, p_base jsonb default null,
  p_replace_id uuid default null, p_proposed jsonb default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  buffer_minutes numeric;
  result jsonb;
  day_start timestamptz := p_date::timestamp at time zone 'Asia/Kolkata';
  day_end timestamptz := (p_date + 1)::timestamp at time zone 'Asia/Kolkata';
begin
  if p_date is null or not exists (select 1 from public.cook_profiles where id = p_cook_id)
    or ((p_candidate_address is null)::integer + (p_candidate_start is null)::integer
      + (p_candidate_end is null)::integer) not in (0, 3)
    or (p_candidate_address is not null and (p_candidate_start >= p_candidate_end
      or not exists (select 1 from public.customer_addresses where id = p_candidate_address)))
  then raise exception 'Choose a valid cook, date and visit interval'; end if;
  select numeric_value into buffer_minutes from public.platform_settings
    where key = 'rise_visit_buffer_minutes';
  if buffer_minutes is null or buffer_minutes not between 0 and 480
    or buffer_minutes <> trunc(buffer_minutes)
  then raise exception 'Travel buffer is not configured'; end if;
  with availability as (
    select * from public.cook_availability_on_date(p_cook_id, p_date, p_base, p_replace_id, p_proposed)
  ), shifts as (
    select (p_date + period.starts) at time zone 'Asia/Kolkata' as starts,
      (p_date + period.ends) at time zone 'Asia/Kolkata' as ends
    from availability cross join lateral (
      values (availability.morning_from, availability.morning_to),
        (availability.evening_from, availability.evening_to)
    ) period(starts, ends)
    where availability.working_day and availability.configured
      and period.starts is not null and period.ends > period.starts
  ), leave_intervals as (
    select (p_date + request.start_time) at time zone 'Asia/Kolkata' as starts,
      (p_date + request.end_time) at time zone 'Asia/Kolkata' as ends
    from public.cook_leave_requests request
    where request.cook_id = p_cook_id and request.leave_date = p_date and request.status = 'approved'
    union all
    select (p_date + (p_base->'_proposed_leave'->>'start')::time) at time zone 'Asia/Kolkata',
      (p_date + (p_base->'_proposed_leave'->>'end')::time) at time zone 'Asia/Kolkata'
    where p_base->'_proposed_leave' is not null
  ), net as (
    select coalesce((select range_agg(tstzrange(starts, ends, '[)')) from shifts), '{}'::tstzmultirange)
      - coalesce((select range_agg(tstzrange(starts, ends, '[)')) from leave_intervals), '{}'::tstzmultirange) as windows
  ), raw_visits as (
    select distinct on (visit_key) visit.* from (
      select * from public.workforce_day_visits(p_date - 1, p_cook_id, p_exclude_booking_id, p_exclude_occurrence_id)
      union all
      select * from public.workforce_day_visits(p_date, p_cook_id, p_exclude_booking_id, p_exclude_occurrence_id)
    ) visit order by visit_key
  ), visits as (
    select * from raw_visits
    where starts_at < day_end and ends_at + make_interval(mins => buffer_minutes::integer) > day_start
    union all
    select 'candidate', null::uuid, null::uuid, p_cook_id, p_date,
      (p_date + p_candidate_start) at time zone 'Asia/Kolkata',
      (p_date + p_candidate_end) at time zone 'Asia/Kolkata',
      p_candidate_address, address.service_area_id, 'scheduled'
    from public.customer_addresses address where address.id = p_candidate_address
  ), ordered as (
    select visit.*, lead(address_id) over visits_order as next_address,
      lead(starts_at) over visits_order as next_start,
      lead(visit_key) over visits_order as next_key from visits visit
    window visits_order as (order by starts_at, visit_key)
  ), legs as (
    select ordered.*, public.booking_travel_minutes(address_id, next_address) as travel from ordered
  ), chunks as (
    select 'cooking'::text as kind, starts_at as starts, ends_at as ends from visits
    union all
    select 'buffer', ends_at, ends_at + make_interval(mins => buffer_minutes::integer)
    from visits where buffer_minutes > 0
    union all
    select 'travel', ends_at + make_interval(mins => buffer_minutes::integer),
      ends_at + make_interval(mins => buffer_minutes::integer + travel)
    from legs where next_key is not null and travel > 0
  ), clipped as (
    select kind, greatest(starts, day_start) as starts, least(ends, day_end) as ends
    from chunks where starts < day_end and ends > day_start and starts < ends
  ), metrics as (
    select least(480, coalesce((select sum(extract(epoch from upper(w) - lower(w)) / 60)
      from net cross join lateral unnest(net.windows) w), 0)) as capacity,
      coalesce(sum(extract(epoch from ends - starts) / 60) filter (where kind = 'cooking'), 0) as cooking,
      coalesce(sum(extract(epoch from ends - starts) / 60) filter (where kind = 'travel'), 0) as travel,
      coalesce(sum(extract(epoch from ends - starts) / 60) filter (where kind = 'buffer'), 0) as buffer,
      exists(select 1 from legs where next_key is not null and travel is null) as missing_route,
      exists(select 1 from legs where next_key is not null
        and next_start < ends_at + make_interval(mins => buffer_minutes::integer + travel)) as schedule_conflict
    from clipped
  )
  select jsonb_build_object(
    'cook_id',p_cook_id,'source',availability.source,'configured',availability.configured,
    'working_day',availability.working_day,'eligible',public.cook_workforce_eligible(p_cook_id,p_date),
    'shifts',coalesce((select jsonb_agg(jsonb_build_object('start',starts,'end',ends)) from shifts),'[]'::jsonb),
    'leave',coalesce((select jsonb_agg(jsonb_build_object('start',starts,'end',ends)) from leave_intervals),'[]'::jsonb),
    'visits',coalesce((select jsonb_agg(jsonb_build_object('start',greatest(starts_at,day_start),
      'end',least(ends_at,day_end),'occurrence_id',occurrence_id,'booking_id',booking_id,'source',interval_source)
      order by starts_at,visit_key) from visits where starts_at<day_end and ends_at>day_start),'[]'::jsonb),
    'busy',coalesce((select jsonb_agg(jsonb_build_object('start',starts,'end',ends,'kind',kind)) from clipped),'[]'::jsonb),
    'capacity_minutes',metrics.capacity,'cooking_minutes',metrics.cooking,
    'travel_minutes',case when metrics.missing_route then null else metrics.travel end,
    'buffer_minutes',metrics.buffer,'workload_known',not metrics.missing_route,
    'schedule_conflict',metrics.schedule_conflict,
    'total_minutes',case when metrics.missing_route then null else metrics.cooking+metrics.travel+metrics.buffer end,
    'within_capacity',not metrics.missing_route and not metrics.schedule_conflict
      and metrics.cooking+metrics.travel+metrics.buffer<=metrics.capacity
      and (select workload.within_capacity from public.calculate_cook_daily_workload(
        ceil(metrics.cooking)::integer,ceil(metrics.travel)::integer,ceil(metrics.buffer)::integer) workload)
  ) into result from metrics cross join availability;
  return result;
end;
$$;

notify pgrst, 'reload schema';
commit;
