begin;

create or replace function public.admin_hiring_classification(
  p_start_date date,
  p_days integer,
  p_area_id uuid default null
)
returns table(
  horizon_days integer,
  area_id uuid,
  area_name text,
  classification text,
  shortage_dates integer,
  peak_required_cooks integer,
  peak_available_cooks integer,
  confidence text,
  reason text
)
language plpgsql stable security definer set search_path=''
as $$
declare
  area record;
  shortage_count integer;
  peak_required integer;
  peak_available integer;
  recurring_count integer;
  overall_confidence text;
  classification text;
begin
  if p_start_date is null or p_days is null or p_days not in (7,15,30) then
    raise exception 'Choose a valid forecast start date and horizon';
  end if;
  for area in select id,name from public.service_areas
    where is_active and (p_area_id is null or id=p_area_id) order by name,id
  loop
    select count(*) filter(where peak.surplus_cooks<0),
      coalesce(max(peak.required_cooks),0),
      coalesce(min(peak.available_cooks),0),
      case when bool_and(peak.confidence='INSUFFICIENT') then 'INSUFFICIENT'
        when bool_or(peak.confidence='HIGH') then 'HIGH'
        when bool_or(peak.confidence='MEDIUM') then 'MEDIUM'
        else 'LOW' end
    into shortage_count,peak_required,peak_available,overall_confidence
    from public.admin_peak_concurrent_forecast(p_start_date,p_days,area.id) peak;

    select count(*) into recurring_count
    from (
      select extract(isodow from peak.service_date)::integer
      from public.admin_peak_concurrent_forecast(p_start_date,p_days,area.id) peak
      where peak.surplus_cooks<0
      group by extract(isodow from peak.service_date)::integer
      having count(*)>=2
    ) recurring;

    if overall_confidence='INSUFFICIENT' then
      classification := 'INSUFFICIENT_FORECAST_DATA';
    elsif shortage_count=0 then
      classification := 'NO_SHORTAGE';
    elsif p_days=30 and shortage_count>=ceil(p_days*0.60) then
      classification := 'LONG_TERM_HIRING_REQUIRED';
    elsif shortage_count>=ceil(p_days*0.50) then
      classification := 'SUSTAINED_SHORTAGE';
    elsif recurring_count>0 then
      classification := 'RECURRING_SHORTAGE';
    else
      classification := 'TEMPORARY_SHORTAGE';
    end if;

    return query select p_days,area.id,area.name,classification,shortage_count,
      peak_required,peak_available,overall_confidence,
      case classification
        when 'INSUFFICIENT_FORECAST_DATA' then 'Insufficient historical or forecast evidence; no hiring recommendation was fabricated.'
        when 'NO_SHORTAGE' then 'No projected reserve shortage in the selected horizon.'
        when 'TEMPORARY_SHORTAGE' then 'A limited, non-repeating shortage was detected; avoid hiring until sustained evidence appears.'
        when 'RECURRING_SHORTAGE' then 'Shortage repeats on the same weekday pattern and warrants operational review.'
        when 'SUSTAINED_SHORTAGE' then 'Shortage covers at least half of the selected horizon; sustained hiring review is warranted.'
        else 'Shortage persists across at least 60 percent of a 30-day horizon; long-term hiring review is warranted.'
      end;
  end loop;
end;
$$;

revoke all on function public.admin_hiring_classification(date,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_hiring_classification(date,integer,uuid)
  to service_role;

create or replace function public.admin_workforce_window_forecast(
  p_start_date date,
  p_days integer,
  p_area_id uuid default null
)
returns table(
  horizon_days integer,
  service_date date,
  area_id uuid,
  area_name text,
  hour integer,
  peak_concurrent_demand integer,
  confirmed_occurrences integer,
  available_cooks integer,
  eligible_cooks integer,
  required_cooks integer,
  reserve_required integer,
  surplus_cooks integer,
  confidence text,
  limitation text
)
language plpgsql stable security definer set search_path=''
as $$
declare
  day date;
  area record;
  cook record;
  hour integer;
  window_start timestamptz;
  window_end timestamptz;
  work jsonb;
  peak_count integer;
  visit_count integer;
  available_count integer;
  eligible_count integer;
  required_count integer;
  forecast_confidence text;
begin
  if p_start_date is null or p_days is null or p_days not in (7,15,30) then
    raise exception 'Choose a valid forecast start date and horizon';
  end if;
  for day in select p_start_date+day_offset
    from generate_series(0,p_days-1) steps(day_offset)
  loop
    for area in select id,name from public.service_areas
      where is_active and (p_area_id is null or id=p_area_id) order by name,id
    loop
      for hour in 6..21 loop
        window_start := (day+make_interval(mins=>hour*60)) at time zone 'Asia/Kolkata';
        window_end := (day+make_interval(mins=>(hour+1)*60)) at time zone 'Asia/Kolkata';

        with visits as (
          select distinct visit.visit_key,visit.starts_at,visit.ends_at
          from public.workforce_day_visits(day,null::uuid,null::uuid,null::uuid) visit
          where visit.service_area_id=area.id
            and visit.starts_at<window_end and visit.ends_at>window_start
        ), events as (
          select at,count(*) as change from (
            select greatest(starts_at,window_start) at,1 change from visits
            union all
            select least(ends_at,window_end),-1 change from visits
          ) raw group by at
        ), running as (
          select sum(change) over(order by at rows unbounded preceding) concurrent
          from events
        )
        select coalesce(max(concurrent),0) into peak_count from running;

        select coalesce(count(distinct visit.visit_key),0) into visit_count
        from public.workforce_day_visits(day,null::uuid,null::uuid,null::uuid) visit
        where visit.service_area_id=area.id
          and visit.starts_at<window_end and visit.ends_at>window_start;

        available_count:=0;
        eligible_count:=0;
        for cook in
          select profile.id
          from public.cook_profiles profile
          join public.cook_service_areas coverage
            on coverage.cook_id=profile.id and coverage.service_area_id=area.id
          where profile.is_active
        loop
          work:=public.cook_day_capacity(cook.id,day);
          if coalesce((work->>'eligible')::boolean,false) then
            eligible_count:=eligible_count+1;
          end if;
          if coalesce((work->>'eligible')::boolean,false)
            and coalesce((work->>'working_day')::boolean,false)
            and coalesce((work->>'configured')::boolean,false)
            and coalesce((work->>'workload_known')::boolean,false)
            and coalesce((work->>'within_capacity')::boolean,false)
            and exists (
              select 1 from jsonb_array_elements(work->'shifts') shift
              where (shift->>'start')::timestamptz<=window_start
                and (shift->>'end')::timestamptz>=window_end
            )
            and not exists (
              select 1 from jsonb_array_elements(work->'busy') busy
              where (busy->>'start')::timestamptz<window_end
                and (busy->>'end')::timestamptz>window_start
            )
          then available_count:=available_count+1;
          end if;
        end loop;

        select coalesce(case
          when bool_or(forecast_row.confidence='INSUFFICIENT') then 'INSUFFICIENT'
          when bool_or(forecast_row.confidence='HIGH') then 'HIGH'
          when bool_or(forecast_row.confidence='MEDIUM') then 'MEDIUM'
          else 'LOW' end,'INSUFFICIENT')
        into forecast_confidence
        from public.admin_capacity_forecast(day,p_days,area.id) forecast_row
        where forecast_row.service_date=day;

        required_count:=ceil(peak_count*1.20)::integer;
        return query select p_days,day,area.id,area.name,hour,
          peak_count,visit_count,available_count,eligible_count,
          required_count,required_count,greatest(0,available_count-required_count),
          forecast_confidence,
          case forecast_confidence
            when 'INSUFFICIENT' then 'Insufficient historical evidence; observed concurrent demand is shown, but hiring is not inferred.'
            else 'Observed concurrent intervals are corroborated by the existing locality forecast.'
          end;
      end loop;
    end loop;
  end loop;
end;
$$;

revoke all on function public.admin_workforce_window_forecast(date,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_workforce_window_forecast(date,integer,uuid)
  to service_role;

commit;
