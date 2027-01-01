begin;

create or replace function public.maintain_customer_booking_frequency()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.schedule_type = 'one_time' then
    new.recurrence_frequency := null;
    new.weekdays := null;
  elsif new.schedule_type = 'recurring'
    and new.recurrence_frequency = 'monthly'
  then
    new.weekdays := null;
  elsif new.schedule_type = 'recurring' then
    new.recurrence_frequency := 'weekly';
    new.weekdays := array[1,2,3,4,5,6,7]::smallint[];
  end if;
  return new;
end;
$$;

revoke all on function public.maintain_customer_booking_frequency()
  from public, anon, authenticated, service_role;
grant execute on function public.maintain_customer_booking_frequency()
  to service_role;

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
      and (
        booking.schedule_type = 'one_time'
        and booking.service_date = day.value::date
        or booking.schedule_type = 'recurring'
        and (
          booking.recurrence_frequency = 'monthly'
          and public.monthly_recurrence_date(
            booking.subscription_start_date,
            (
              extract(year from day.value::date)::integer
              - extract(year from booking.subscription_start_date)::integer
            ) * 12
            + extract(month from day.value::date)::integer
            - extract(month from booking.subscription_start_date)::integer
          ) = day.value::date
          or booking.recurrence_frequency = 'weekly'
          and public.cook_schedule_within_availability(
            booking.cook_id,
            'recurring',
            null,
            booking.subscription_start_date,
            array[extract(isodow from day.value::date)::smallint],
            booking.start_time,
            booking.end_time
          )
        )
      )
      and (day.value::date + booking.start_time) at time zone 'Asia/Kolkata'
        > statement_timestamp()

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
      and public.cook_schedule_within_availability(
        booking.cook_id,
        'recurring',
        null,
        booking.subscription_start_date,
        array[extract(isodow from day.value::date)::smallint],
        booking.second_start_time,
        booking.second_end_time
      )
      and (day.value::date + booking.second_start_time) at time zone 'Asia/Kolkata'
        > statement_timestamp()
  )
  select visit_date,visit_start,visit_end
  from booking_days
  order by visit_date,visit_start;
$$;

revoke all on function public.booking_source_slots(uuid)
  from public, anon, authenticated, service_role;

commit;
