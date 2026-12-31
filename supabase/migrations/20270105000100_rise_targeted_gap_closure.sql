begin;

create or replace function public.override_cook_leave(
  p_leave_id uuid,
  p_actor uuid,
  p_reason text,
  p_capacity_snapshot jsonb
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  request public.cook_leave_requests%rowtype;
  preview jsonb;
  shortage_found boolean := false;
  allocation record;
  item record;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Leave changes require read committed isolation';
  end if;
  if p_actor is null or p_reason is null or char_length(btrim(p_reason)) < 10
    or char_length(p_reason)>500 or jsonb_typeof(p_capacity_snapshot) is distinct from 'object'
  then raise exception 'Provide an authorized admin, a documented reason and the affected capacity';
  end if;
  if not exists(select 1 from auth.users where id=p_actor) then
    raise exception 'Admin actor not found';
  end if;
  select * into request from public.cook_leave_requests where id=p_leave_id;
  if not found then raise exception 'Leave request not found'; end if;
  perform 1 from public.cook_profiles where id=request.cook_id for update;
  perform 1 from public.cook_leave_requests
    where request_group_id=request.request_group_id order by id for update;
  if exists(select 1 from public.cook_leave_requests
    where request_group_id=request.request_group_id and status<> 'pending')
  then raise exception 'Only a pending leave request can be overridden';
  end if;

  preview := public.preview_cook_leave(p_leave_id);
  if jsonb_array_length(preview->'conflicts') > 0 then
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(p_leave_id,p_actor,'override_blocked',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'block_reason','confirmed_booking_or_assignment_conflict'));
    return jsonb_build_object('saved',false,'preview',preview,
      'reason','Confirmed booking or assignment conflicts cannot be overridden');
  end if;

  select exists(
    select 1 from jsonb_array_elements(preview->'impact') row
    where (row->>'shortage_after')::numeric>0
  ) into shortage_found;
  if not shortage_found then
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(p_leave_id,p_actor,'override_blocked',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'block_reason','no_capacity_shortage'));
    return jsonb_build_object('saved',false,'preview',preview,
      'reason','No capacity shortage is present to override');
  end if;

  for allocation in select value from jsonb_array_elements(preview->'entitlement') loop
    update public.cook_leave_requests set leave_days=(allocation->>'days')::numeric,
      paid_days=(allocation->>'paid')::numeric,unpaid_days=(allocation->>'unpaid')::numeric,
      entitlement_status='classified' where id=(allocation->>'id')::uuid;
  end loop;
  update public.cook_leave_requests set status='approved',reviewed_by=p_actor,
    reviewed_at=clock_timestamp(),
    review_note='Capacity shortage override: '||btrim(p_reason)
    where request_group_id=request.request_group_id;
  for item in select * from public.cook_leave_requests where request_group_id=request.request_group_id loop
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(item.id,p_actor,'capacity_override_approved',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'paid',item.paid_days,'unpaid',item.unpaid_days,'days',item.leave_days));
  end loop;
  return jsonb_build_object('saved',true,'preview',preview);
end;
$$;

revoke all on function public.override_cook_leave(uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.override_cook_leave(uuid,uuid,text,jsonb)
  to service_role;

create or replace function public.admin_peak_concurrent_forecast(
  p_start_date date,
  p_days integer,
  p_area_id uuid default null
)
returns table (
  horizon_days integer,
  service_date date,
  area_id uuid,
  area_name text,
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
  work jsonb;
  visit_count integer;
  peak_count integer;
  available_count integer;
  eligible_count integer;
  required_count integer;
  forecast_confidence text;
  forecast_limitation text;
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
      with visits as (
        select distinct visit.visit_key,visit.starts_at,visit.ends_at
        from public.workforce_day_visits(day,null::uuid,null::uuid,null::uuid) visit
        where visit.service_area_id=area.id
          and visit.starts_at<(day+1)::timestamp at time zone 'Asia/Kolkata'
          and visit.ends_at>day::timestamp at time zone 'Asia/Kolkata'
      ), events as (
        select at,count(*) as change from (
          select starts_at at,1 change from visits
          union all
          select ends_at,-1 change from visits
        ) raw group by at
      ), running as (
        select at,sum(change) over(order by at rows unbounded preceding) concurrent
        from events
      )
      select coalesce(max(concurrent),0) into peak_count from running;
      select coalesce(count(distinct visit.visit_key),0) into visit_count
      from public.workforce_day_visits(day,null::uuid,null::uuid,null::uuid) visit
      where visit.service_area_id=area.id
        and visit.starts_at<(day+1)::timestamp at time zone 'Asia/Kolkata'
        and visit.ends_at>day::timestamp at time zone 'Asia/Kolkata';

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
      forecast_limitation:=case forecast_confidence
        when 'INSUFFICIENT' then 'Insufficient matching history: peak demand is confirmed only and no hiring forecast is fabricated.'
        else 'Peak concurrency uses confirmed occurrence intervals; historical confidence is corroborative.' end;

      required_count:=ceil(peak_count*1.20)::integer;
      return query select p_days,day,area.id,area.name,peak_count,visit_count,
        available_count,eligible_count,required_count,required_count,
        greatest(0,available_count-required_count),forecast_confidence,forecast_limitation;
    end loop;
  end loop;
end;
$$;

revoke all on function public.admin_peak_concurrent_forecast(date,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_peak_concurrent_forecast(date,integer,uuid)
  to service_role;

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
      select extract(isodow from service_date)::integer
      from public.admin_peak_concurrent_forecast(p_start_date,p_days,area.id)
      where surplus_cooks<0
      group by extract(isodow from service_date)::integer
      having count(*)>=2
    ) recurring;

    if overall_confidence='INSUFFICIENT' or shortage_count=0 then
      classification := case when shortage_count=0 then 'NO_SHORTAGE' else 'INSUFFICIENT_FORECAST_DATA' end;
    elsif p_days=30 and shortage_count>=ceil(p_days*0.60) then
      classification := 'LONG_TERM_HIRING_REQUIRED';
    elsif shortage_count>=ceil(p_days*0.50) then
      classification := 'SUSTAINED_SHORTAGE';
    elsif recurring_count>0 then
      classification := 'RECURRING_SHORTAGE';
    elsif shortage_count>0 then
      classification := 'TEMPORARY_SHORTAGE';
    else
      classification := 'NO_SHORTAGE';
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

commit;
