begin;

create function public.workforce_request_dates(
  p_cook_id uuid, p_schedule_type text, p_service_date date,
  p_subscription_start_date date, p_weekdays smallint[]
)
returns setof date language sql stable security definer set search_path = '' as $$
  with finite_dates as (
    select booking.service_date as day from public.customer_bookings booking
    where booking.status = 'confirmed' and booking.cook_id = p_cook_id
      and booking.schedule_type = 'one_time'
    union
    select assignment.service_date from public.booking_occurrence_assignments assignment
    where assignment.assigned_cook_id = p_cook_id or assignment.original_cook_id = p_cook_id
    union
    select occurrence.service_date from public.booking_occurrences occurrence
    join public.customer_bookings booking on booking.id = occurrence.booking_id
    where occurrence.assigned_cook_id = p_cook_id or booking.cook_id = p_cook_id
    union
    select request.leave_date from public.cook_leave_requests request
    where request.cook_id = p_cook_id and request.status = 'approved'
    union
    select (visit.completed_at at time zone 'Asia/Kolkata')::date
    from public.booking_visits visit where visit.completed_by_cook_id = p_cook_id
      and visit.completed_at is not null
    union
    select (statement_timestamp() at time zone 'Asia/Kolkata')::date
  ), recurring as (
    select booking.* from public.customer_bookings booking
    where booking.status = 'confirmed' and booking.cook_id = p_cook_id
      and booking.schedule_type = 'recurring'
  ), boundaries as (
    select p_subscription_start_date as day where p_schedule_type = 'recurring'
    union
    select subscription_start_date from recurring
      where p_schedule_type = 'recurring' and subscription_start_date > p_subscription_start_date
    union
    select override.valid_from from public.cook_availability_overrides override
    where p_schedule_type = 'recurring' and override.cook_id = p_cook_id
      and override.cancelled_at is null and override.valid_from > p_subscription_start_date
    union
    select override.valid_until + 1 from public.cook_availability_overrides override
    where p_schedule_type = 'recurring' and override.cook_id = p_cook_id
      and override.cancelled_at is null and override.valid_until >= p_subscription_start_date
    union
    select greatest(p_subscription_start_date, max(day) + 1) from finite_dates
      where p_schedule_type = 'recurring' having count(*) > 0
  ), periods as (
    select day as starts, coalesce(lead(day) over (order by day) - 1,
      (day + interval '400 years')::date - 1) as ends from boundaries
  ), monthly_needed as (
    select p_weekdays is null or exists (select 1 from recurring where weekdays is null) as needed
  ), years as (
    select periods.*, calendar.starts::date as year_start,
      (calendar.starts + interval '1 year - 1 day')::date as year_end,
      extract(isodow from calendar.starts) as first_weekday,
      extract(day from calendar.starts + interval '2 months - 1 day') as february_days
    from periods cross join lateral generate_series(
      date_trunc('year', periods.starts::timestamp), date_trunc('year', periods.ends::timestamp),
      interval '1 year') calendar(starts)
    where (select needed from monthly_needed)
  ), full_years as (
    select years.*, not exists (
      select 1 from finite_dates finite where finite.day between year_start and year_end
    ) as clean from years where year_start >= starts and year_end <= ends
  ), clean_years as (
    select distinct on (starts, ends, first_weekday, february_days) *
    from full_years where clean order by starts, ends, first_weekday, february_days, year_start
  ), sample_years as (
    select starts, ends, year_start, year_end from clean_years
    union
    select starts, ends, year_start, year_end from years
      where year_start <= starts or year_end >= ends
    union
    select candidate.starts, candidate.ends, candidate.year_start, candidate.year_end
    from full_years candidate where not exists (
      select 1 from clean_years clean where clean.starts = candidate.starts and clean.ends = candidate.ends
        and clean.first_weekday = candidate.first_weekday and clean.february_days = candidate.february_days
    )
  ), calendar as (
    select periods.starts, day.value::date as day from periods
    cross join lateral generate_series(periods.starts::timestamp,
      least(periods.ends, periods.starts + 7 * ((select count(*)::integer from finite_dates finite
        where finite.day between periods.starts and periods.ends) + 1) - 1)::timestamp,
      interval '1 day') day(value) where not (select needed from monthly_needed)
    union
    select sample.starts, day.value::date from sample_years sample
    cross join lateral generate_series(greatest(sample.starts, sample.year_start)::timestamp,
      least(sample.ends, sample.year_end)::timestamp, interval '1 day') day(value)
  ), normal_days as (
    select min(calendar.day) as day from calendar
    where public.leave_matches_schedule(calendar.day, 'recurring', null,
      p_subscription_start_date, p_weekdays)
      and not exists (select 1 from finite_dates finite where finite.day = calendar.day)
    group by calendar.starts, extract(isodow from calendar.day),
      array(select booking.id from recurring booking where booking.weekdays is null
        and public.leave_matches_schedule(calendar.day, 'recurring', null,
          booking.subscription_start_date, null) order by booking.id)
  )
  select p_service_date where p_schedule_type = 'one_time'
  union
  select normal_days.day from normal_days where p_schedule_type = 'recurring'
  union
  select finite.day from finite_dates finite where p_schedule_type = 'recurring'
    and finite.day >= p_subscription_start_date
    and public.leave_matches_schedule(finite.day, 'recurring', null, p_subscription_start_date, p_weekdays);
$$;
revoke all on function public.workforce_request_dates(uuid, text, date, date, smallint[])
  from public, anon, authenticated, service_role;

comment on function public.workforce_request_dates(uuid, text, date, date, smallint[]) is
  'Known-schedule workload witnesses, not a forecast. Finite exceptions are checked individually. Stable periods use weekday and monthly-assignment patterns; one clean representative of each Gregorian calendar class suffices. Exceptional/partial years are retained when needed, with a final clean 400-year cycle after finite exceptions.';

create function public.cook_request_within_capacity(
  p_cook_id uuid, p_address_id uuid, p_schedule_type text,
  p_service_date date, p_subscription_start_date date, p_weekdays smallint[],
  p_start_time time, p_end_time time,
  p_exclude_booking_id uuid, p_exclude_occurrence_id uuid
)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from public.workforce_request_dates(p_cook_id, p_schedule_type, p_service_date,
      p_subscription_start_date, p_weekdays) day
    where not coalesce((public.cook_day_capacity(p_cook_id, day,
      p_exclude_booking_id, p_exclude_occurrence_id,
      p_address_id, p_start_time, p_end_time)->>'within_capacity')::boolean, false)
  );
$$;
revoke all on function public.cook_request_within_capacity(uuid, uuid, text, date, date, smallint[], time, time, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.find_available_cooks_before_documents(
  p_address_id uuid, p_cuisine text, p_schedule_type text, p_service_date date,
  p_subscription_start_date date, p_weekdays smallint[], p_start_time time,
  p_end_time time, p_exclude_booking_id uuid
)
returns table (
  id uuid, display_name text, supported_cuisines text[], service_postal_codes text[],
  available_weekdays smallint[], available_from time, available_to time
)
language plpgsql security definer set search_path = '' as $$
declare
  current_user_id uuid := auth.uid();
  requested_postal_code text;
  requested_locality uuid;
  requested_frequency text;
  requested_weekdays smallint[];
  local_now timestamptz := now();
begin
  if current_user_id is null then raise exception 'Authentication required'; end if;
  if p_cuisine is not null and p_cuisine not in (
    'North Indian', 'South Indian', 'Maharashtrian', 'Gujarati', 'Punjabi', 'Bengali', 'Other'
  ) then raise exception 'Cuisine is not supported'; end if;
  if p_start_time is null or p_end_time is null or p_start_time >= p_end_time then
    raise exception 'Invalid service time';
  end if;
  if p_schedule_type = 'one_time' then
    if p_service_date is null
      or p_service_date < (local_now at time zone 'Asia/Kolkata')::date
      or ((p_service_date + p_start_time) at time zone 'Asia/Kolkata') <= local_now
      or p_subscription_start_date is not null or p_weekdays is not null
    then raise exception 'Choose a future start time for a one-time booking'; end if;
    requested_frequency := 'one_time';
    requested_weekdays := array[extract(isodow from p_service_date)::smallint];
  elsif p_schedule_type = 'recurring' then
    if p_service_date is not null or p_subscription_start_date is null
      or p_subscription_start_date < (local_now at time zone 'Asia/Kolkata')::date
    then raise exception 'Choose a valid recurring start date'; end if;
    if p_weekdays is null then
      requested_frequency := 'monthly';
      requested_weekdays := array[1,2,3,4,5,6,7]::smallint[];
    else
      requested_frequency := 'weekly';
      if cardinality(p_weekdays) = 0 or not (p_weekdays <@ array[1,2,3,4,5,6,7]::smallint[])
        or cardinality(p_weekdays) <> (select count(distinct weekday)::integer from unnest(p_weekdays) weekday)
      then raise exception 'Choose a valid weekly schedule'; end if;
      if p_weekdays <> array[1,2,3,4,5]::smallint[] and p_weekdays <> array[6,7]::smallint[]
        and not (p_exclude_booking_id is not null and exists (
          select 1 from public.customer_bookings existing
          where existing.id = p_exclude_booking_id and existing.customer_id = current_user_id
            and existing.status = 'confirmed' and existing.recurrence_frequency = 'weekly'
            and existing.weekdays = p_weekdays
        ))
      then raise exception 'Choose weekdays or weekends'; end if;
      requested_weekdays := p_weekdays;
    end if;
  else raise exception 'Choose a valid schedule type'; end if;

  select address.postal_code, address.service_area_id into requested_postal_code, requested_locality
  from public.customer_addresses address
  where address.id = p_address_id and address.user_id = current_user_id for share;
  if requested_postal_code is null then raise exception 'Customer address not found'; end if;
  perform 1 from public.customer_addresses address
  join public.service_areas area on area.id = address.service_area_id
  where address.id = p_address_id and address.user_id = current_user_id
    and area.is_active and area.postal_codes @> array[address.postal_code]
    and lower(btrim(area.city)) = lower(btrim(address.city))
    and lower(btrim(area.state)) = lower(btrim(address.state))
  for share of area;
  if requested_locality is null or not found then
    raise exception 'Choose an active locality for this address before booking';
  end if;
  if not public.is_booking_service_area_ready(requested_postal_code) then
    raise exception 'This PIN code is not enabled for bookings yet';
  end if;
  if p_exclude_booking_id is not null and not exists (
    select 1 from public.customer_bookings booking where booking.id = p_exclude_booking_id
      and booking.customer_id = current_user_id and booking.status = 'confirmed'
  ) then raise exception 'Booking not found or no longer active'; end if;

  return query
  select cook.id, cook.display_name, cook.supported_cuisines, cook.service_postal_codes,
    cook.available_weekdays, cook.available_from, cook.available_to
  from public.cook_profiles cook
  where cook.is_active
    and public.cook_workforce_eligible(cook.id, coalesce(p_service_date, p_subscription_start_date))
    and exists (
      select 1 from public.cook_service_areas primary_coverage
      join public.service_areas primary_area on primary_area.id = primary_coverage.service_area_id
      where primary_coverage.cook_id = cook.id
        and primary_coverage.service_area_id = cook.primary_service_area_id and primary_area.is_active
      for share of primary_area
    )
    and exists (select 1 from public.cook_service_areas coverage
      where coverage.cook_id = cook.id and coverage.service_area_id = requested_locality)
    and (p_cuisine is null or cook.supported_cuisines @> array[p_cuisine])
    and cook.service_postal_codes @> array[requested_postal_code]
    and public.cook_schedule_within_availability(cook.id, p_schedule_type, p_service_date,
      p_subscription_start_date, p_weekdays, p_start_time, p_end_time)
    and not exists (
      select 1 from public.customer_bookings booking
      where booking.cook_id = cook.id and booking.status = 'confirmed'
        and public.legacy_parent_reservation_required(booking.id,
          case when p_schedule_type = 'one_time' then p_service_date else booking.service_date end)
        and booking.id is distinct from p_exclude_booking_id
        and booking.start_time < p_end_time and booking.end_time > p_start_time
        and (
          (p_schedule_type = 'one_time' and booking.schedule_type = 'one_time' and booking.service_date = p_service_date)
          or (p_schedule_type = 'one_time' and booking.schedule_type = 'recurring'
            and booking.recurrence_frequency = 'weekly' and booking.subscription_start_date <= p_service_date
            and extract(isodow from p_service_date)::smallint = any(booking.weekdays))
          or (p_schedule_type = 'one_time' and booking.schedule_type = 'recurring'
            and booking.recurrence_frequency = 'monthly' and p_service_date >= booking.subscription_start_date
            and public.monthly_recurrence_date(booking.subscription_start_date,
              ((extract(year from p_service_date)::integer - extract(year from booking.subscription_start_date)::integer) * 12
                + extract(month from p_service_date)::integer - extract(month from booking.subscription_start_date)::integer)) = p_service_date)
          or (booking.schedule_type = 'one_time' and p_schedule_type = 'recurring' and requested_frequency = 'weekly'
            and booking.service_date >= p_subscription_start_date
            and extract(isodow from booking.service_date)::smallint = any(p_weekdays))
          or (booking.schedule_type = 'one_time' and p_schedule_type = 'recurring' and requested_frequency = 'monthly'
            and booking.service_date >= p_subscription_start_date
            and public.monthly_recurrence_date(p_subscription_start_date,
              ((extract(year from booking.service_date)::integer - extract(year from p_subscription_start_date)::integer) * 12
                + extract(month from booking.service_date)::integer - extract(month from p_subscription_start_date)::integer)) = booking.service_date)
          or (p_schedule_type = 'recurring' and booking.schedule_type = 'recurring'
            and requested_frequency = 'weekly' and booking.recurrence_frequency = 'weekly' and booking.weekdays && p_weekdays)
          or (p_schedule_type = 'recurring' and booking.schedule_type = 'recurring'
            and requested_frequency = 'monthly' and booking.recurrence_frequency = 'monthly'
            and (extract(day from p_subscription_start_date)::integer = extract(day from booking.subscription_start_date)::integer
              or least(extract(day from p_subscription_start_date)::integer,
                extract(day from booking.subscription_start_date)::integer) >= 28))
          or (p_schedule_type = 'recurring' and booking.schedule_type = 'recurring'
            and requested_frequency <> booking.recurrence_frequency)
        )
    )
  order by cook.display_name, cook.id;
end;
$$;

create or replace function public.find_available_cooks_cross_model(
  p_address_id uuid, p_cuisine text, p_schedule_type text, p_service_date date,
  p_subscription_start_date date, p_weekdays smallint[], p_start_time time,
  p_end_time time, p_exclude_booking_id uuid, p_exclude_occurrence_id uuid
)
returns table (
  id uuid, display_name text, supported_cuisines text[], service_postal_codes text[],
  available_weekdays smallint[], available_from time, available_to time
)
language sql security definer set search_path = '' as $$
  select available.*
  from public.find_available_cooks_before_cross_model(
    p_address_id, p_cuisine, p_schedule_type, p_service_date, p_subscription_start_date,
    p_weekdays, p_start_time, p_end_time, p_exclude_booking_id
  ) available
  where not exists (
    select 1 from public.booking_occurrences occurrence
    join public.customer_bookings booking on booking.id = occurrence.booking_id
    join public.platform_settings buffer on buffer.key = 'rise_visit_buffer_minutes'
    where occurrence.assigned_cook_id = available.id and booking.status = 'confirmed'
      and occurrence.status in ('scheduled', 'completed')
      and occurrence.id is distinct from p_exclude_occurrence_id
      and public.leave_matches_schedule(occurrence.service_date, p_schedule_type,
        p_service_date, p_subscription_start_date, p_weekdays)
      and (
        (occurrence.start_time < p_end_time and occurrence.end_time > p_start_time)
        or (
          ((occurrence.end_time <= p_start_time and not public.booking_travel_leg_fits(
            booking.address_id, p_address_id, p_start_time - occurrence.end_time, buffer.numeric_value::integer))
          or (occurrence.start_time >= p_end_time and not public.booking_travel_leg_fits(
            p_address_id, booking.address_id, occurrence.start_time - p_end_time, buffer.numeric_value::integer)))
          and not exists (
            select 1 from public.customer_bookings nearer
            left join public.booking_occurrence_assignments assignment
              on assignment.booking_id = nearer.id and assignment.service_date = occurrence.service_date
            where nearer.status = 'confirmed'
              and public.legacy_parent_reservation_required(nearer.id, occurrence.service_date)
              and nearer.id is distinct from p_exclude_booking_id
              and coalesce(assignment.assigned_cook_id, nearer.cook_id) = available.id
              and public.booking_visit_matches_schedule(nearer.id, occurrence.service_date)
              and ((occurrence.end_time <= p_start_time
                  and nearer.end_time > occurrence.end_time and nearer.end_time <= p_start_time)
                or (occurrence.start_time >= p_end_time
                  and nearer.start_time < occurrence.start_time and nearer.start_time >= p_end_time))
          )
          and not exists (
            select 1 from public.booking_occurrences nearer
            join public.customer_bookings nearer_booking on nearer_booking.id = nearer.booking_id
            where nearer.assigned_cook_id = occurrence.assigned_cook_id
              and nearer.service_date = occurrence.service_date
              and nearer.status in ('scheduled', 'completed') and nearer_booking.status = 'confirmed'
              and nearer.id <> occurrence.id and nearer.id is distinct from p_exclude_occurrence_id
              and ((occurrence.end_time <= p_start_time and nearer.end_time > occurrence.end_time and nearer.end_time <= p_start_time)
                or (occurrence.start_time >= p_end_time and nearer.start_time < occurrence.start_time and nearer.start_time >= p_end_time))
          )
        )
      )
  )
  and public.cook_request_within_capacity(available.id, p_address_id, p_schedule_type,
    p_service_date, p_subscription_start_date, p_weekdays, p_start_time, p_end_time,
    p_exclude_booking_id, p_exclude_occurrence_id);
$$;

create function public.admin_workforce_bookability(
  p_booking_id uuid, p_date date, p_occurrence_id uuid default null
)
returns table (cook_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  booking public.customer_bookings%rowtype;
  saved_subject text := current_setting('request.jwt.claim.sub', true);
begin
  select * into booking from public.customer_bookings where id = p_booking_id and status = 'confirmed';
  if not found or p_date is null then raise exception 'Choose a confirmed booking and date'; end if;
  if p_occurrence_id is not null then
    if not exists (
      select 1 from public.booking_occurrences occurrence
      where occurrence.id = p_occurrence_id and occurrence.booking_id = booking.id
        and occurrence.service_date = p_date and occurrence.status in ('planned', 'scheduled')
    ) then raise exception 'Choose an individual visit on this date'; end if;
    return query select candidate.id from public.find_available_cooks_for_occurrence(booking.id, p_occurrence_id) candidate;
    return;
  end if;
  if not public.booking_visit_matches_schedule(booking.id, p_date)
    or not public.legacy_parent_reservation_required(booking.id, p_date)
  then raise exception 'Choose a retained legacy visit on this date'; end if;
  perform set_config('request.jwt.claim.sub', booking.customer_id::text, true);
  begin
    return query
      select candidate.id from public.find_available_cooks_internal(
        booking.address_id, booking.cuisine, 'one_time', p_date, null, null,
        booking.start_time, booking.end_time, booking.id
      ) candidate
      where not exists (select 1 from jsonb_array_elements(booking.selected_items) item
        where item->>'dietaryType' = 'non_vegetarian')
        or exists (select 1 from public.cook_profiles cook where cook.id = candidate.id and cook.can_cook_non_veg);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(saved_subject, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(saved_subject, ''), true);
end;
$$;
revoke all on function public.admin_workforce_bookability(uuid, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_workforce_bookability(uuid, date, uuid) to service_role;

create function public.admin_workforce_requests(p_date date)
returns table (booking_id uuid, occurrence_id uuid, start_time time, end_time time)
language sql stable security definer set search_path = '' as $$
  select visit.booking_id, visit.occurrence_id,
    (visit.starts_at at time zone 'Asia/Kolkata')::time,
    (visit.ends_at at time zone 'Asia/Kolkata')::time
  from public.workforce_day_visits(p_date) visit
  where visit.starts_at > statement_timestamp() and visit.interval_source = 'scheduled'
  union
  select occurrence.booking_id, occurrence.id, occurrence.start_time, occurrence.end_time
  from public.admin_workforce_occurrences(p_date) occurrence
  where occurrence.status = 'planned' and occurrence.interval_source = 'scheduled'
    and occurrence.interval_start > statement_timestamp();
$$;
revoke all on function public.admin_workforce_requests(date)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_workforce_requests(date) to service_role;

commit;
