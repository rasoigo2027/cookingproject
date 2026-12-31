begin;

create or replace function public.admin_command_center_metrics(p_today date default null)
returns jsonb
language plpgsql stable security definer set search_path=''
as $$
declare
  today date := coalesce(p_today,(statement_timestamp() at time zone 'Asia/Kolkata')::date);
  horizon date := today+30;
  active_cooks integer;
  available_cooks integer;
  eligible_cooks integer;
  request_context_bookable integer:=0;
  request record;
  work jsonb;
  cook record;
  forecast record;
  forecast_rows integer:=0;
  forecast_shortages integer:=0;
  forecast_insufficient integer:=0;
  peak_required integer:=0;
  pending_leave integer;
  approved_leave integer;
  approved_leave_upcoming integer;
  locality_gaps integer;
  unassigned integer;
  conflicting integer:=0;
  missing_health integer:=0;
  booking_health record;
  booking_ids uuid[];
begin
  select count(*) into active_cooks
  from public.cook_profiles where is_active;

  available_cooks:=0;
  eligible_cooks:=0;
  for cook in select id from public.cook_profiles where is_active loop
    work:=public.cook_day_capacity(cook.id,today);
    if coalesce((work->>'eligible')::boolean,false) then eligible_cooks:=eligible_cooks+1; end if;
    if coalesce((work->>'eligible')::boolean,false)
      and coalesce((work->>'working_day')::boolean,false)
      and coalesce((work->>'configured')::boolean,false)
      and coalesce((work->>'within_capacity')::boolean,false)
    then available_cooks:=available_cooks+1; end if;
  end loop;

  if to_regprocedure('public.admin_workforce_requests(date)') is not null
    and to_regprocedure('public.admin_workforce_bookability(uuid,date,uuid)') is not null
  then
    for request in
      select distinct booking_id,occurrence_id
      from public.admin_workforce_requests(today)
    loop
      if exists(select 1 from public.admin_workforce_bookability(
        request.booking_id,today,request.occurrence_id))
      then request_context_bookable:=request_context_bookable+1; end if;
    end loop;
  end if;

  select count(*) into pending_leave
  from public.cook_leave_requests where status='pending';
  select count(*) into approved_leave
  from public.cook_leave_requests where status='approved';
  select count(*) into approved_leave_upcoming
  from public.cook_leave_requests
  where status='approved' and leave_date between today and horizon;

  select count(*) into locality_gaps
  from public.cook_profiles profile
  where profile.is_active and (
    profile.primary_service_area_id is null
    or not exists(select 1 from public.cook_service_areas coverage
      where coverage.cook_id=profile.id)
  );

  select count(*) into unassigned
  from public.booking_occurrences occurrence
  join public.customer_bookings booking on booking.id=occurrence.booking_id
  where booking.status='confirmed'
    and occurrence.status in ('planned','scheduled')
    and occurrence.service_date between today and horizon
    and occurrence.assigned_cook_id is null;

  if to_regprocedure('public.admin_workforce_occurrence_conflicts(date)') is not null then
    select count(*) into conflicting
    from public.admin_workforce_occurrence_conflicts(today);
  end if;

  if to_regprocedure('public.admin_capacity_forecast(date,integer,uuid)') is not null then
    for forecast in
      select *
      from public.admin_capacity_forecast(today,7,null)
      where forecast_visits>0 or confidence='INSUFFICIENT'
    loop
      forecast_rows:=forecast_rows+1;
      peak_required:=greatest(peak_required,forecast.required_cooks);
      if forecast.surplus_cooks<0 then forecast_shortages:=forecast_shortages+1; end if;
      if forecast.confidence='INSUFFICIENT' then forecast_insufficient:=forecast_insufficient+1; end if;
    end loop;
  end if;

  select array_agg(id) into booking_ids
  from public.customer_bookings
  where status='confirmed';

  if booking_ids is not null
    and to_regprocedure('public.admin_booking_schedule_health(uuid[])') is not null
  then
    for booking_health in
      select missing_visits,missed_visits
      from public.admin_booking_schedule_health(booking_ids)
    loop
      missing_health:=missing_health
        +(booking_health.missing_visits>0)::integer
        +(booking_health.missed_visits>0)::integer;
    end loop;
  end if;

  return jsonb_build_object(
    'as_of_date',today,
    'confirmed_parent_bookings',(select count(*) from public.customer_bookings where status='confirmed'),
    'future_dated_visits',(select count(*) from public.booking_occurrences occurrence
      join public.customer_bookings booking on booking.id=occurrence.booking_id
      where booking.status='confirmed' and occurrence.status<> 'cancelled'
      and occurrence.service_date between today and horizon),
    'completed_occurrence_visits',(select count(*) from public.booking_visits
      where occurrence_id is not null and completed_at is not null),
    'completed_legacy_visits',(select count(*) from public.booking_visits
      where occurrence_id is null and completed_at is not null),
    'unassigned_occurrences',unassigned,
    'conflicting_occurrences',conflicting,
    'active_cooks',active_cooks,
    'eligible_today',eligible_cooks,
    'available_today',available_cooks,
    'request_context_bookable_requests',request_context_bookable,
    'pending_leave',pending_leave,
    'approved_leave',approved_leave,
    'approved_leave_next_30',approved_leave_upcoming,
    'locality_coverage_gaps',locality_gaps,
    'forecast_7d_rows',forecast_rows,
    'forecast_7d_shortages',forecast_shortages,
    'forecast_7d_insufficient',forecast_insufficient,
    'forecast_7d_peak_required_cooks',peak_required,
    'missing_or_missed_workflows',missing_health
  );
end;
$$;

revoke all on function public.admin_command_center_metrics(date)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_command_center_metrics(date) to service_role;

commit;
