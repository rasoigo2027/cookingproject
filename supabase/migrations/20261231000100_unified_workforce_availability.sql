begin;
set local search_path = public, extensions;

create table public.cook_availability_overrides (
  id uuid primary key default gen_random_uuid(),
  cook_id uuid not null references public.cook_profiles(id) on delete restrict,
  valid_from date not null check (isfinite(valid_from)),
  valid_until date not null check (isfinite(valid_until)),
  weekday smallint not null check (weekday between 1 and 7),
  is_day_off boolean not null,
  morning_from time,
  morning_to time,
  evening_from time,
  evening_to time,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  check (valid_from <= valid_until),
  check (
    (is_day_off and morning_from is null and morning_to is null
      and evening_from is null and evening_to is null)
    or (not is_day_off
      and morning_from is not null and morning_to is not null
      and evening_from is not null and evening_to is not null
      and morning_from >= time '06:00' and morning_to <= time '16:00'
      and morning_from < morning_to
      and evening_from >= time '16:00' and evening_to <= time '21:00'
      and evening_from < evening_to
      and (morning_to - morning_from) + (evening_to - evening_from) <= interval '8 hours')
  ),
  exclude using gist (
    cook_id with =, weekday with =,
    daterange(valid_from, valid_until, '[]') with &&
  ) where (cancelled_at is null)
);

create table public.cook_availability_change_events (
  id uuid primary key default gen_random_uuid(),
  cook_id uuid not null references public.cook_profiles(id) on delete restrict,
  actor_id uuid not null references auth.users(id) on delete restrict,
  outcome text not null check (outcome in ('saved', 'rejected')),
  proposed_change jsonb not null,
  conflicts jsonb not null default '[]'::jsonb check (jsonb_typeof(conflicts) = 'array'),
  created_at timestamptz not null default now()
);
create index cook_availability_change_events_cook_created_idx
  on public.cook_availability_change_events(cook_id, created_at desc);

alter table public.cook_availability_overrides enable row level security;
alter table public.cook_availability_change_events enable row level security;
revoke all on public.cook_availability_overrides, public.cook_availability_change_events
  from public, anon, authenticated, service_role;
grant select on public.cook_availability_overrides to authenticated, service_role;
grant select on public.cook_availability_change_events to service_role;
create policy "Cooks can view their dated availability"
  on public.cook_availability_overrides for select to authenticated
  using (cook_id = (select auth.uid()));

create function public.reject_availability_event_changes()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Availability change history is immutable';
end;
$$;
revoke all on function public.reject_availability_event_changes()
  from public, anon, authenticated, service_role;
create trigger availability_change_events_immutable
before update or delete on public.cook_availability_change_events
for each row execute function public.reject_availability_event_changes();

create function public.cook_availability_on_date(
  p_cook_id uuid, p_date date, p_base jsonb default null,
  p_replace_id uuid default null, p_proposed jsonb default null
)
returns table (
  working_day boolean, configured boolean, source text,
  morning_from time, morning_to time, evening_from time, evening_to time
)
language sql stable security definer set search_path = '' as $$
  with profile as (
    select coalesce(p_base, to_jsonb(cook)) as settings
    from public.cook_profiles cook where cook.id = p_cook_id
  ), dated as (
    select to_jsonb(override) as settings
    from public.cook_availability_overrides override
    where override.cook_id = p_cook_id and override.cancelled_at is null
      and override.id is distinct from p_replace_id
      and p_date between override.valid_from and override.valid_until
      and override.weekday = extract(isodow from p_date)::smallint
    union all
    select p_proposed
    where p_proposed is not null
      and p_date between (p_proposed->>'valid_from')::date and (p_proposed->>'valid_until')::date
      and (p_proposed->>'weekday')::smallint = extract(isodow from p_date)::smallint
  )
  select
    case when dated.settings is not null then not (dated.settings->>'is_day_off')::boolean
      else (profile.settings->'available_weekdays') @> to_jsonb(extract(isodow from p_date)::integer) end,
    case when dated.settings is not null then true
      else profile.settings->>'evening_available_from' is not null
        and profile.settings->>'evening_available_to' is not null end,
    case when dated.settings is null then 'weekly' else 'dated_override' end,
    case when dated.settings is not null then (dated.settings->>'morning_from')::time
      else (profile.settings->>'available_from')::time end,
    case when dated.settings is not null then (dated.settings->>'morning_to')::time
      else (profile.settings->>'available_to')::time end,
    case when dated.settings is not null then (dated.settings->>'evening_from')::time
      else (profile.settings->>'evening_available_from')::time end,
    case when dated.settings is not null then (dated.settings->>'evening_to')::time
      else (profile.settings->>'evening_available_to')::time end
  from profile left join dated on true;
$$;
revoke all on function public.cook_availability_on_date(uuid, date, jsonb, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function public.cook_window_contains(
  p_cook_id uuid, p_date date, p_start time, p_end time,
  p_base jsonb default null, p_replace_id uuid default null, p_proposed jsonb default null
)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(bool_and(availability.working_day and availability.configured
    and p_start is not null and p_end is not null and p_start < p_end
    and ((availability.morning_from <= p_start and availability.morning_to >= p_end)
      or (availability.evening_from <= p_start and availability.evening_to >= p_end))), false)
  from public.cook_availability_on_date(p_cook_id, p_date, p_base, p_replace_id, p_proposed) availability;
$$;
revoke all on function public.cook_window_contains(uuid, date, time, time, jsonb, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function public.cook_schedule_within_availability(
  p_cook_id uuid, p_schedule_type text, p_service_date date,
  p_subscription_start_date date, p_weekdays smallint[], p_start time, p_end time
)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  profile public.cook_profiles%rowtype;
begin
  if p_schedule_type = 'one_time' then
    return public.cook_window_contains(p_cook_id, p_service_date, p_start, p_end);
  end if;
  select * into profile from public.cook_profiles where id = p_cook_id;
  if not found or p_schedule_type <> 'recurring' or p_subscription_start_date is null then
    return false;
  end if;
  if not (profile.available_weekdays @> coalesce(p_weekdays, array[1,2,3,4,5,6,7]::smallint[]))
    or profile.evening_available_from is null or profile.evening_available_to is null
    or not ((profile.available_from <= p_start and profile.available_to >= p_end)
      or (profile.evening_available_from <= p_start and profile.evening_available_to >= p_end))
  then return false; end if;
  return not exists (
    select 1 from public.cook_availability_overrides override
    cross join lateral generate_series(
      greatest(override.valid_from, p_subscription_start_date)::timestamp,
      override.valid_until::timestamp, interval '1 day'
    ) day
    where override.cook_id = p_cook_id and override.cancelled_at is null
      and extract(isodow from day)::smallint = override.weekday
      and public.leave_matches_schedule(day::date, p_schedule_type, p_service_date,
        p_subscription_start_date, p_weekdays)
      and not public.cook_window_contains(p_cook_id, day::date, p_start, p_end)
  );
end;
$$;
revoke all on function public.cook_schedule_within_availability(uuid, text, date, date, smallint[], time, time)
  from public, anon, authenticated, service_role;

create function public.booking_travel_minutes(p_from_address uuid, p_to_address uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select case when p_from_address = p_to_address then 0 else (
    select route.travel_minutes
    from public.customer_addresses origin
    join public.customer_addresses destination on destination.id = p_to_address
    join public.locality_travel_times route
      on route.from_service_area_id = origin.service_area_id
      and route.to_service_area_id = destination.service_area_id
    where origin.id = p_from_address
  ) end;
$$;
revoke all on function public.booking_travel_minutes(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.booking_travel_leg_fits(
  p_from_address uuid, p_to_address uuid, p_gap interval, p_buffer integer
)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(p_gap >= make_interval(
    mins => p_buffer + public.booking_travel_minutes(p_from_address, p_to_address)
  ), false);
$$;

create function public.workforce_day_visits(
  p_date date, p_cook_id uuid default null,
  p_exclude_booking_id uuid default null, p_exclude_occurrence_id uuid default null
)
returns table (
  visit_key text, booking_id uuid, occurrence_id uuid, cook_id uuid,
  service_date date, starts_at timestamptz, ends_at timestamptz,
  address_id uuid, service_area_id uuid, interval_source text
)
language sql stable security definer set search_path = '' as $$
  select 'legacy:' || booking.id::text || ':' || p_date::text, booking.id, null::uuid,
    coalesce(assignment.assigned_cook_id, booking.cook_id), p_date,
    (p_date + booking.start_time) at time zone 'Asia/Kolkata',
    (p_date + booking.end_time) at time zone 'Asia/Kolkata',
    booking.address_id, address.service_area_id, 'scheduled'::text
  from public.customer_bookings booking
  join public.customer_addresses address on address.id = booking.address_id
  left join public.booking_occurrence_assignments assignment
    on assignment.booking_id = booking.id and assignment.service_date = p_date
  where booking.status = 'confirmed'
    and booking.id is distinct from p_exclude_booking_id
    and (p_cook_id is null or coalesce(assignment.assigned_cook_id, booking.cook_id) = p_cook_id)
    and public.booking_visit_matches_schedule(booking.id, p_date)
    and public.legacy_parent_reservation_required(booking.id, p_date)
  union all
  select 'occurrence:' || occurrence.id::text, occurrence.booking_id, occurrence.id,
    occurrence.assigned_cook_id, occurrence.service_date,
    occurrence.interval_start, occurrence.interval_end,
    occurrence.address_id, occurrence.service_area_id, occurrence.interval_source
  from public.admin_workforce_occurrences(p_date) occurrence
  where occurrence.assigned_cook_id is not null
    and (p_cook_id is null or occurrence.assigned_cook_id = p_cook_id)
    and (occurrence.status in ('scheduled', 'completed') or occurrence.interval_source = 'actual')
    and occurrence.id is distinct from p_exclude_occurrence_id
    and (p_exclude_occurrence_id is not null
      or occurrence.booking_id is distinct from p_exclude_booking_id);
$$;
revoke all on function public.workforce_day_visits(date, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create function public.cook_workforce_eligible(p_cook_id uuid, p_date date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.cook_profiles cook
    where cook.id = p_cook_id and cook.is_active
      and exists (
        select 1 from public.cook_service_areas coverage
        join public.service_areas area on area.id = coverage.service_area_id and area.is_active
        where coverage.cook_id = cook.id and coverage.service_area_id = cook.primary_service_area_id
      )
      and (select count(*) from public.cook_documents document
        where document.cook_id = cook.id and document.is_current and document.status = 'approved'
          and (document.expires_on is null or document.expires_on >= greatest(p_date,
            (statement_timestamp() at time zone 'Asia/Kolkata')::date))) = 4
  );
$$;
revoke all on function public.cook_workforce_eligible(uuid, date)
  from public, anon, authenticated, service_role;

create function public.cook_day_capacity(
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
  ), net as (
    select coalesce((select range_agg(tstzrange(starts, ends, '[)')) from shifts), '{}'::tstzmultirange)
      - coalesce((select range_agg(tstzrange(starts, ends, '[)')) from leave_intervals), '{}'::tstzmultirange) as windows
  ), raw_visits as (
    select distinct on (visit_key) visit.*
    from (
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
      lead(visit_key) over visits_order as next_key
    from visits visit
    window visits_order as (order by starts_at, visit_key)
  ), legs as (
    select ordered.*, public.booking_travel_minutes(address_id, next_address) as travel
    from ordered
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
    select
      least(480, coalesce((select sum(extract(epoch from upper(available_window) - lower(available_window)) / 60)
        from net cross join lateral unnest(net.windows) available_window), 0)) as capacity,
      coalesce(sum(extract(epoch from ends - starts) / 60) filter (where kind = 'cooking'), 0) as cooking,
      coalesce(sum(extract(epoch from ends - starts) / 60) filter (where kind = 'travel'), 0) as travel,
      coalesce(sum(extract(epoch from ends - starts) / 60) filter (where kind = 'buffer'), 0) as buffer,
      exists (select 1 from legs where next_key is not null and travel is null) as missing_route,
      exists (select 1 from legs where next_key is not null
        and next_start < ends_at + make_interval(mins => buffer_minutes::integer + travel)) as schedule_conflict
    from clipped
  )
  select jsonb_build_object(
    'cook_id', p_cook_id, 'source', availability.source,
    'configured', availability.configured, 'working_day', availability.working_day,
    'eligible', public.cook_workforce_eligible(p_cook_id, p_date),
    'shifts', coalesce((select jsonb_agg(jsonb_build_object('start', starts, 'end', ends)) from shifts), '[]'::jsonb),
    'leave', coalesce((select jsonb_agg(jsonb_build_object('start', starts, 'end', ends)) from leave_intervals), '[]'::jsonb),
    'visits', coalesce((select jsonb_agg(jsonb_build_object('start', greatest(starts_at, day_start),
      'end', least(ends_at, day_end), 'occurrence_id', occurrence_id, 'booking_id', booking_id,
      'source', interval_source) order by starts_at, visit_key) from visits
      where starts_at < day_end and ends_at > day_start), '[]'::jsonb),
    'busy', coalesce((select jsonb_agg(jsonb_build_object('start', starts, 'end', ends, 'kind', kind)) from clipped), '[]'::jsonb),
    'capacity_minutes', metrics.capacity, 'cooking_minutes', metrics.cooking,
    'travel_minutes', case when metrics.missing_route then null else metrics.travel end,
    'buffer_minutes', metrics.buffer, 'workload_known', not metrics.missing_route,
    'schedule_conflict', metrics.schedule_conflict,
    'total_minutes', case when metrics.missing_route then null else metrics.cooking + metrics.travel + metrics.buffer end,
    'within_capacity', not metrics.missing_route and not metrics.schedule_conflict
      and metrics.cooking + metrics.travel + metrics.buffer <= metrics.capacity
      and (select workload.within_capacity from public.calculate_cook_daily_workload(
        ceil(metrics.cooking)::integer, ceil(metrics.travel)::integer, ceil(metrics.buffer)::integer) workload)
  ) into result from metrics cross join availability;
  return result;
end;
$$;
revoke all on function public.cook_day_capacity(uuid, date, uuid, uuid, uuid, time, time, jsonb, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function public.admin_workforce_capacity(p_date date)
returns table (cook_id uuid, capacity jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_date is null then raise exception 'Choose a workforce date'; end if;
  return query select cook.id, public.cook_day_capacity(cook.id, p_date)
    from public.cook_profiles cook order by cook.id;
end;
$$;
revoke all on function public.admin_workforce_capacity(date) from public, anon, authenticated, service_role;
grant execute on function public.admin_workforce_capacity(date) to service_role;

commit;
