begin;

create or replace function public.admin_capacity_forecast(
  p_start_date date,
  p_days integer,
  p_area_id uuid default null
)
returns table (
  horizon_days integer,
  service_date date,
  area_id uuid,
  area_name text,
  meal_window_id text,
  meal_window_label text,
  forecast_visits integer,
  confirmed_visits integer,
  historical_observations integer,
  confidence text,
  forecast_method text,
  available_cooks integer,
  eligible_cooks integer,
  capacity_minutes integer,
  existing_workload_minutes integer,
  required_cooks integer,
  reserve_required integer,
  surplus_cooks integer,
  recommendation text,
  limitation text
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  day date;
  area record;
  meal_window record;
  confirmed integer;
  historical integer;
  baseline numeric;
  forecast integer;
  confidence text;
  method text;
  limitation text;
  eligible_count integer;
  available_count integer;
  capacity_total integer;
  workload_total integer;
  required_count integer;
  reserve_count integer;
  surplus integer;
  cook record;
  work jsonb;
  window_capacity numeric;
  window_workload numeric;
  capacity_overlap numeric;
  busy_overlap numeric;
  busy record;
  shift record;
  shift_start timestamptz;
  shift_end timestamptz;
  window_start timestamptz;
  window_end timestamptz;
begin
  if p_start_date is null or p_days is null or p_days not in (7,15,30) then
    raise exception 'Choose a valid forecast start date and horizon';
  end if;

  for day in
    select p_start_date + day_offset
    from generate_series(0,p_days - 1) as steps(day_offset)
  loop
    for area in
      select id,name
      from public.service_areas
      where is_active
        and (p_area_id is null or id=p_area_id)
      order by name,id
    loop
      for meal_window in
        select id,
          case id
            when 'breakfast_lunch' then 'Breakfast and lunch'
            when 'evening_snacks' then 'Evening snacks'
            else 'Dinner'
          end as label,
          start_minute,end_minute
        from public.workforce_meal_windows
        order by start_minute,id
      loop
        confirmed := coalesce((
          select count(*)
          from public.workforce_day_visits(day,null::uuid,null::uuid,null::uuid) visit
          where visit.service_area_id=area.id
            and visit.starts_at < (day::timestamp + make_interval(mins => meal_window.end_minute)) at time zone 'Asia/Kolkata'
            and visit.ends_at > (day::timestamp + make_interval(mins => meal_window.start_minute)) at time zone 'Asia/Kolkata'
            and visit.starts_at < (day + 1)::timestamp at time zone 'Asia/Kolkata'
        ),0)::integer;

        select coalesce(sum(per_date.visit_count),0), coalesce(avg(per_date.visit_count),0)
        into historical,baseline
        from (
          select visit.service_date,count(*)::numeric as visit_count
          from (
            select visit.service_date,visit.id
            from public.booking_visits visit
            join public.customer_bookings booking on booking.id=visit.booking_id
            join public.customer_addresses address on address.id=booking.address_id
            where visit.completed_at is not null
              and visit.service_date between day-56 and day-1
              and extract(dow from visit.service_date)=extract(dow from day)
              and exists (
                select 1 from public.service_areas service_area
                where service_area.id=area.id
                  and address.postal_code=any(service_area.postal_codes)
              )
              and extract(hour from visit.completed_at at time zone 'Asia/Kolkata')*60
                + extract(minute from visit.completed_at at time zone 'Asia/Kolkata') >= meal_window.start_minute
              and extract(hour from visit.completed_at at time zone 'Asia/Kolkata')*60
                + extract(minute from visit.completed_at at time zone 'Asia/Kolkata') < meal_window.end_minute
          ) visit
          group by visit.service_date
        ) per_date;

        if confirmed > 0 then
          forecast := confirmed;
          method := 'confirmed_future_visits';
          if historical >= 4 then
            confidence := case
              when historical >= 12 then 'HIGH'
              when historical >= 8 then 'MEDIUM'
              else 'LOW'
            end;
          else
            confidence := 'LOW';
          end if;
          limitation := 'Confirmed future visits are available; historical corroboration is limited.';
        elsif historical >= 4 then
          forecast := greatest(0,round(baseline)::integer);
          method := 'historical_weekday_average';
          confidence := case
            when historical >= 12 then 'HIGH'
            when historical >= 8 then 'MEDIUM'
            else 'LOW'
          end;
          limitation := 'Baseline uses the same weekday and meal window from the prior 56 days.';
        else
          forecast := 0;
          method := 'insufficient_data';
          confidence := 'INSUFFICIENT';
          limitation := 'Fewer than four matching completed historical observations; demand is not fabricated.';
        end if;

        eligible_count := 0;
        available_count := 0;
        capacity_total := 0;
        workload_total := 0;
        for cook in
          select profile.id
          from public.cook_profiles profile
          join public.cook_service_areas coverage
            on coverage.cook_id=profile.id and coverage.service_area_id=area.id
          where profile.is_active
        loop
          work := public.cook_day_capacity(cook.id,day);
          if coalesce((work->>'eligible')::boolean,false)
             and coalesce((work->>'configured')::boolean,false)
             and coalesce((work->>'working_day')::boolean,false) then
            eligible_count := eligible_count+1;
          end if;

          window_capacity := 0;
          for shift in
            select value->>'start' as start_text,value->>'end' as end_text
            from jsonb_array_elements(coalesce(work->'shifts','[]'::jsonb)) value
          loop
            shift_start := shift.start_text::timestamptz;
            shift_end := shift.end_text::timestamptz;
            window_start := (day::timestamp + make_interval(mins => meal_window.start_minute)) at time zone 'Asia/Kolkata';
            window_end := (day::timestamp + make_interval(mins => meal_window.end_minute)) at time zone 'Asia/Kolkata';
            capacity_overlap := greatest(0,extract(epoch from (least(shift_end,window_end)-greatest(shift_start,window_start))/60));
            window_capacity := window_capacity+capacity_overlap;
          end loop;

          window_workload := 0;
          for busy in
            select value->>'start' as start_text,value->>'end' as end_text
            from jsonb_array_elements(coalesce(work->'busy','[]'::jsonb)) value
          loop
            shift_start := busy.start_text::timestamptz;
            shift_end := busy.end_text::timestamptz;
            window_start := (day::timestamp + make_interval(mins => meal_window.start_minute)) at time zone 'Asia/Kolkata';
            window_end := (day::timestamp + make_interval(mins => meal_window.end_minute)) at time zone 'Asia/Kolkata';
            busy_overlap := greatest(0,extract(epoch from (least(shift_end,window_end)-greatest(shift_start,window_start))/60));
            window_workload := window_workload+busy_overlap;
          end loop;
          window_capacity := least(window_capacity,480);
          window_workload := least(window_workload,480);
          if coalesce((work->>'workload_known')::boolean,false)
             and coalesce((work->>'within_capacity')::boolean,false)
             and coalesce((work->>'eligible')::boolean,false)
             and coalesce((work->>'working_day')::boolean,false)
             and greatest(0,window_capacity-window_workload)>0 then
            available_count := available_count+1;
          end if;
          capacity_total := capacity_total+floor(window_capacity)::integer;
          workload_total := workload_total+floor(window_workload)::integer;
        end loop;

        reserve_count := ceil(forecast*1.20)::integer;
        required_count := reserve_count;
        surplus := available_count-reserve_count;
        if confidence='INSUFFICIENT' then
          recommendation := 'Insufficient data: do not make a hiring decision';
        elsif surplus >= 0 then
          recommendation := 'Capacity covers the 20% reserve requirement';
        else
          recommendation := 'Advisory hiring review: projected reserve requirement exceeds available cooks';
        end if;

        return query select
          p_days,day,area.id,area.name,meal_window.id,meal_window.label,
          forecast,confirmed,historical,confidence,method,
          available_count,eligible_count,capacity_total,workload_total,
          required_count,reserve_count,surplus,recommendation,limitation;
      end loop;
    end loop;
  end loop;
end;
$$;

revoke all on function public.admin_capacity_forecast(date,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_capacity_forecast(date,integer,uuid)
  to service_role;

commit;
