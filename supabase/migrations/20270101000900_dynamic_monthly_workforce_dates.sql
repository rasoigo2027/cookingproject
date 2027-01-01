begin;

create or replace function public.workforce_request_dates(
  p_cook_id uuid,
  p_schedule_type text,
  p_service_date date,
  p_subscription_start_date date,
  p_weekdays smallint[]
)
returns setof date
language sql
stable
security definer
set search_path = ''
as $$
  with profile as (
    select available_weekdays
    from public.cook_profiles
    where id=p_cook_id
  ),
  finite_dates as (
    select booking.service_date as day
    from public.customer_bookings booking
    where booking.status='confirmed'
      and booking.cook_id=p_cook_id
      and booking.schedule_type='one_time'
    union
    select assignment.service_date
    from public.booking_occurrence_assignments assignment
    where assignment.assigned_cook_id=p_cook_id
       or assignment.original_cook_id=p_cook_id
    union
    select occurrence.service_date
    from public.booking_occurrences occurrence
    join public.customer_bookings booking on booking.id=occurrence.booking_id
    where occurrence.assigned_cook_id=p_cook_id
       or booking.cook_id=p_cook_id
    union
    select request.leave_date
    from public.cook_leave_requests request
    where request.cook_id=p_cook_id
      and request.status='approved'
    union
    select (visit.completed_at at time zone 'Asia/Kolkata')::date
    from public.booking_visits visit
    where visit.completed_by_cook_id=p_cook_id
      and visit.completed_at is not null
    union
    select (statement_timestamp() at time zone 'Asia/Kolkata')::date
  ),
  recurring as (
    select booking.*
    from public.customer_bookings booking
    where booking.status='confirmed'
      and booking.cook_id=p_cook_id
      and booking.schedule_type='recurring'
  ),
  boundaries as (
    select p_subscription_start_date as day
    where p_schedule_type='recurring'
    union
    select subscription_start_date
    from recurring
    where p_schedule_type='recurring'
      and subscription_start_date>p_subscription_start_date
    union
    select override.valid_from
    from public.cook_availability_overrides override
    where p_schedule_type='recurring'
      and override.cook_id=p_cook_id
      and override.cancelled_at is null
      and override.valid_from>p_subscription_start_date
    union
    select override.valid_until+1
    from public.cook_availability_overrides override
    where p_schedule_type='recurring'
      and override.cook_id=p_cook_id
      and override.cancelled_at is null
      and override.valid_until>=p_subscription_start_date
    union
    select greatest(p_subscription_start_date,max(day)+1)
    from finite_dates
    where p_schedule_type='recurring'
    having count(*)>0
  ),
  periods as (
    select day as starts,
      coalesce(
        lead(day) over(order by day)-1,
        (day+interval '400 years')::date-1
      ) as ends
    from boundaries
  ),
  monthly_needed as (
    select p_weekdays is null
      or exists (
        select 1
        from recurring
        where weekdays is null
      ) as needed
  ),
  calendar as (
    select periods.starts,day.value::date as day
    from periods
    cross join lateral generate_series(
      periods.starts::timestamp,
      least(
        periods.ends,
        periods.starts+7*((
          select count(*)::integer
          from finite_dates
          where finite_dates.day between periods.starts and periods.ends
        )+1)-1
      )::timestamp,
      interval '1 day'
    ) day(value)
    where not (select needed from monthly_needed)
    union
    select periods.starts,day.value::date
    from periods
    cross join lateral generate_series(
      periods.starts::timestamp,
      periods.ends::timestamp,
      interval '1 month'
    ) day(value)
    where (select needed from monthly_needed)
  ),
  normal_days as (
    select calendar.day
    from calendar
    cross join profile
    where public.leave_matches_schedule(
        calendar.day,
        'recurring',
        null,
        p_subscription_start_date,
        p_weekdays
      )
      and (
        profile.available_weekdays is null
        or extract(isodow from calendar.day)::smallint
          = any(profile.available_weekdays)
      )
      and not exists (
        select 1
        from finite_dates
        where finite_dates.day=calendar.day
      )
  )
  select p_service_date
  where p_schedule_type='one_time'
  union
  select normal_days.day
  from normal_days
  where p_schedule_type='recurring'
  union
  select finite.day
  from finite_dates finite
  cross join profile
  where p_schedule_type='recurring'
    and finite.day>=p_subscription_start_date
    and (
      profile.available_weekdays is null
      or extract(isodow from finite.day)::smallint
        = any(profile.available_weekdays)
    )
    and public.leave_matches_schedule(
      finite.day,
      'recurring',
      null,
      p_subscription_start_date,
      p_weekdays
    );
$$;

revoke all on function public.workforce_request_dates(
  uuid,text,date,date,smallint[]
) from public,anon,authenticated,service_role;

commit;
