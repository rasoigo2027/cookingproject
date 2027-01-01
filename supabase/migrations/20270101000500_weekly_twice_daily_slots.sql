begin;

alter table public.customer_bookings
  add column if not exists second_start_time time,
  add column if not exists second_end_time time;

alter table public.customer_bookings
  drop constraint if exists customer_bookings_second_slot_check,
  add constraint customer_bookings_second_slot_check check (
    (second_start_time is null and second_end_time is null)
    or (
      second_start_time is not null
      and second_end_time is not null
      and second_start_time < second_end_time
      and (second_start_time <= start_time or second_start_time >= end_time)
    )
  );

create or replace function public.set_weekly_twice_daily_slots(
  p_booking_id uuid,
  p_second_start_time time,
  p_second_end_time time
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  booking public.customer_bookings%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_second_start_time is null
    or p_second_end_time is null
    or p_second_start_time >= p_second_end_time
  then
    raise exception 'Choose a valid second visit time';
  end if;
  select * into booking
  from public.customer_bookings
  where id = p_booking_id
    and customer_id = auth.uid()
    and schedule_type = 'recurring'
    and recurrence_frequency = 'weekly'
  for update;
  if not found then
    raise exception 'Weekly booking not found';
  end if;
  if p_second_start_time < booking.end_time
    and p_second_end_time > booking.start_time
  then
    raise exception 'Weekly visit times cannot overlap';
  end if;
  update public.customer_bookings
  set second_start_time = p_second_start_time,
      second_end_time = p_second_end_time
  where id = p_booking_id;
  perform public.materialize_booking_occurrences(
    p_booking_id,
    auth.uid(),
    'Customer selected twice-daily weekly service'
  );
end;
$$;

revoke all on function public.set_weekly_twice_daily_slots(uuid,time,time)
  from public, anon, authenticated, service_role;
grant execute on function public.set_weekly_twice_daily_slots(uuid,time,time)
  to authenticated;

create or replace function public.booking_source_slots(p_booking_id uuid)
returns table(service_date date,start_time time,end_time time)
language sql
stable
security definer
set search_path = ''
as $$
  with booking_days as (
    select
      day.value::date as visit_date,
      booking.start_time as visit_start,
      booking.end_time as visit_end
    from public.customer_bookings booking
    cross join lateral generate_series(
      case
        when booking.schedule_type = 'one_time' then booking.service_date
        else (statement_timestamp() at time zone 'Asia/Kolkata')::date
      end::timestamp,
      case
        when booking.schedule_type = 'one_time' then booking.service_date
        else (statement_timestamp() at time zone 'Asia/Kolkata')::date + 27
      end::timestamp,
      interval '1 day'
    ) day(value)
    where booking.id = p_booking_id
      and booking.status = 'confirmed'
      and public.booking_visit_matches_schedule(booking.id, day.value::date)
      and (day.value::date + booking.start_time) at time zone 'Asia/Kolkata' > statement_timestamp()

    union all

    select
      day.value::date,
      booking.second_start_time,
      booking.second_end_time
    from public.customer_bookings booking
    cross join lateral generate_series(
      (statement_timestamp() at time zone 'Asia/Kolkata')::date::timestamp,
      (statement_timestamp() at time zone 'Asia/Kolkata')::date + 27,
      interval '1 day'
    ) day(value)
    where booking.id = p_booking_id
      and booking.schedule_type = 'recurring'
      and booking.recurrence_frequency = 'weekly'
      and booking.second_start_time is not null
      and booking.second_end_time is not null
      and booking.status = 'confirmed'
      and public.booking_visit_matches_schedule(booking.id, day.value::date)
      and (day.value::date + booking.second_start_time) at time zone 'Asia/Kolkata' > statement_timestamp()
  )
  select visit_date, visit_start, visit_end
  from booking_days
  order by visit_date, visit_start;
$$;

revoke all on function public.booking_source_slots(uuid)
  from public, anon, authenticated, service_role;

commit;
