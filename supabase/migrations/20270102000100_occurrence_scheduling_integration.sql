begin;
set local search_path=public,extensions;

alter table public.booking_occurrences
  add column source_service_date date,
  add column source_start_time time,
  add check ((source_service_date is null) = (source_start_time is null));
create unique index booking_occurrences_source_slot_key
  on public.booking_occurrences(booking_id,source_service_date,source_start_time)
  where source_service_date is not null;
alter table public.booking_occurrences drop constraint booking_occurrences_no_booking_overlap,
  add constraint booking_occurrences_no_booking_overlap exclude using gist (
    booking_id with =,tsrange(service_date+start_time,service_date+end_time,'[)') with &&
  ) where (status<>'cancelled');

alter table public.booking_occurrence_assignment_events
  add column previous_service_date date, add column new_service_date date,
  add column previous_start_time time, add column new_start_time time,
  add column previous_end_time time, add column new_end_time time,
  drop constraint occurrence_assignment_events_change_check,
  add constraint occurrence_assignment_events_change_check check (
    previous_cook_id is distinct from assigned_cook_id or previous_status is distinct from new_status
    or previous_service_date is distinct from new_service_date
    or previous_start_time is distinct from new_start_time or previous_end_time is distinct from new_end_time);
alter table public.booking_parent_change_events add column details jsonb not null default '{}'::jsonb;

create or replace function public.reject_occurrence_identity_changes()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.id is distinct from old.id or new.booking_id is distinct from old.booking_id
    or (old.source_service_date is not null and
      row(new.source_service_date,new.source_start_time) is distinct from row(old.source_service_date,old.source_start_time))
    or (old.source_service_date is null and new.source_service_date is not null and
      row(new.source_service_date,new.source_start_time) is distinct from row(old.service_date,old.start_time))
  then raise exception 'Occurrence identity and booking cannot be changed'; end if;
  return new;
end;
$$;

create or replace function public.record_occurrence_assignment_event()
returns trigger language plpgsql security definer set search_path='' as $$
declare previous_cook uuid; old_status text; actor uuid:=auth.uid(); actor_kind text:='user';
  event_reason text:=current_setting('rasoigo.occurrence_event_reason',true);
  old_date date; old_start time; old_end time;
begin
  if tg_op='INSERT' then
    if new.assigned_cook_id is null and new.status='planned' then return new; end if;
  else
    if row(new.assigned_cook_id,new.status,new.service_date,new.start_time,new.end_time)
      is not distinct from row(old.assigned_cook_id,old.status,old.service_date,old.start_time,old.end_time)
    then return new; end if;
    previous_cook:=old.assigned_cook_id; old_status:=old.status;
    old_date:=old.service_date; old_start:=old.start_time; old_end:=old.end_time;
    if new.status='cancelled' and new.assigned_cook_id is null
      and exists(select 1 from public.razorpay_test_booking_holds where booking_id=new.booking_id and status='expired')
    then actor:=null; actor_kind:='system_payment_expiry'; event_reason:='Two-minute test payment window expired'; end if;
  end if;
  if (actor is null and actor_kind='user') or event_reason is null or char_length(btrim(event_reason)) not between 1 and 500
  then raise exception 'An actor and reason are required for an occurrence transition'; end if;
  insert into public.booking_occurrence_assignment_events
    (occurrence_id,previous_cook_id,assigned_cook_id,previous_status,new_status,actor_id,actor_kind,reason,
     previous_service_date,new_service_date,previous_start_time,new_start_time,previous_end_time,new_end_time)
  values(new.id,previous_cook,new.assigned_cook_id,old_status,new.status,actor,actor_kind,btrim(event_reason),
    old_date,new.service_date,old_start,new.start_time,old_end,new.end_time);
  return new;
end;
$$;
drop trigger record_occurrence_assignment_event on public.booking_occurrences;
create trigger record_occurrence_assignment_event
after insert or update of assigned_cook_id,status,service_date,start_time,end_time on public.booking_occurrences
for each row execute function public.record_occurrence_assignment_event();

create function public.booking_uses_primary_occurrences(p_booking_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.booking_occurrences where booking_id=p_booking_id and source_service_date is not null);
$$;
revoke all on function public.booking_uses_primary_occurrences(uuid) from public,anon,authenticated,service_role;

create function public.legacy_visit_history_exists(p_booking_id uuid,p_date date)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.booking_visits where booking_id=p_booking_id and (p_date is null or service_date=p_date))
    or exists(select 1 from public.booking_occurrence_assignments where booking_id=p_booking_id and (p_date is null or service_date=p_date))
    or exists(select 1 from public.booking_occurrence_assignment_audit where booking_id=p_booking_id and (p_date is null or service_date=p_date))
    or exists(select 1 from public.recurring_occurrence_exceptions where booking_id=p_booking_id and status='open' and (p_date is null or service_date=p_date));
$$;
revoke all on function public.legacy_visit_history_exists(uuid,date) from public,anon,authenticated,service_role;

create or replace function public.legacy_parent_reservation_required(p_booking_id uuid,p_date date)
returns boolean language sql stable security definer set search_path='' as $$
  select not exists (
    select 1 from public.booking_occurrences occurrence join public.customer_bookings booking on booking.id=occurrence.booking_id
    where booking.id=p_booking_id
      and coalesce(occurrence.source_service_date,occurrence.service_date)=coalesce(p_date,
        case when booking.schedule_type='one_time' then booking.service_date end)
      and (occurrence.source_service_date is null or occurrence.status in ('scheduled','completed','cancelled'))
  ) or public.legacy_visit_history_exists(p_booking_id,
    case when public.booking_uses_primary_occurrences(p_booking_id) then p_date end);
$$;

create or replace function public.workforce_day_visits(
  p_date date,p_cook_id uuid default null,p_exclude_booking_id uuid default null,p_exclude_occurrence_id uuid default null
)
returns table(visit_key text,booking_id uuid,occurrence_id uuid,cook_id uuid,service_date date,
  starts_at timestamptz,ends_at timestamptz,address_id uuid,service_area_id uuid,interval_source text)
language sql stable security definer set search_path='' as $$
  select 'legacy:'||booking.id::text||':'||p_date::text,booking.id,null::uuid,
    coalesce(assignment.assigned_cook_id,booking.cook_id),p_date,
    (p_date+booking.start_time) at time zone 'Asia/Kolkata',(p_date+booking.end_time) at time zone 'Asia/Kolkata',
    booking.address_id,address.service_area_id,'scheduled'::text
  from public.customer_bookings booking join public.customer_addresses address on address.id=booking.address_id
  left join public.booking_occurrence_assignments assignment on assignment.booking_id=booking.id and assignment.service_date=p_date
  where booking.status='confirmed' and booking.id is distinct from p_exclude_booking_id
    and (p_cook_id is null or coalesce(assignment.assigned_cook_id,booking.cook_id)=p_cook_id)
    and public.booking_visit_matches_schedule(booking.id,p_date)
    and public.legacy_parent_reservation_required(booking.id,p_date)
  union all
  select 'occurrence:'||occurrence.id::text,occurrence.booking_id,occurrence.id,occurrence.assigned_cook_id,
    occurrence.service_date,occurrence.interval_start,occurrence.interval_end,
    occurrence.address_id,occurrence.service_area_id,occurrence.interval_source
  from public.admin_workforce_occurrences(p_date) occurrence
  where occurrence.assigned_cook_id is not null
    and (p_cook_id is null or occurrence.assigned_cook_id=p_cook_id)
    and (occurrence.status in ('scheduled','completed') or occurrence.interval_source='actual')
    and occurrence.id is distinct from p_exclude_occurrence_id;
$$;
comment on function public.workforce_day_visits(date,uuid,uuid,uuid) is
  'Excluding a legacy reservation never discards independent normalized siblings; exclude an individual visit by occurrence ID.';

create function public.booking_source_slots(p_booking_id uuid)
returns table(service_date date,start_time time,end_time time)
language sql stable security definer set search_path='' as $$
  select day.value::date,booking.start_time,booking.end_time
  from public.customer_bookings booking
  cross join lateral generate_series(
    case when booking.schedule_type='one_time' then booking.service_date
      else (statement_timestamp() at time zone 'Asia/Kolkata')::date end::timestamp,
    case when booking.schedule_type='one_time' then booking.service_date
      else (statement_timestamp() at time zone 'Asia/Kolkata')::date+27 end::timestamp,interval '1 day') day(value)
  where booking.id=p_booking_id and booking.status='confirmed'
    and public.booking_visit_matches_schedule(booking.id,day.value::date)
    and (day.value::date+booking.start_time) at time zone 'Asia/Kolkata'>statement_timestamp();
$$;
revoke all on function public.booking_source_slots(uuid) from public,anon,authenticated,service_role;

create function public.occurrence_parent_exclusion(p_booking_id uuid,p_occurrence_id uuid,p_date date)
returns uuid language sql stable security definer set search_path='' as $$
  select case when p_occurrence_id is null or exists(
    select 1 from public.booking_occurrences occurrence
    where occurrence.id=p_occurrence_id and occurrence.booking_id=p_booking_id
      and coalesce(occurrence.source_service_date,occurrence.service_date)=p_date
      and (occurrence.source_service_date is not null
        or not public.legacy_parent_reservation_required(p_booking_id,p_date))
  ) then p_booking_id end;
$$;
revoke all on function public.occurrence_parent_exclusion(uuid,uuid,date) from public,anon,authenticated,service_role;

create function public.occurrence_schedule_cooks(p_booking_id uuid,p_occurrence_id uuid,p_date date,p_start time,p_end time)
returns table(id uuid,display_name text,capacity jsonb)
language plpgsql stable security definer set search_path='' as $$
declare booking public.customer_bookings%rowtype;
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
begin
  select * into booking from public.customer_bookings where customer_bookings.id=p_booking_id and status='confirmed';
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  if p_date is null or p_start is null or p_end is null or p_end<=p_start or p_end>='24:00'::time
    or extract(epoch from p_end-p_start) not between 60 and 9000
  then raise exception 'Choose a valid visit date and time'; end if;
  if p_occurrence_id is not null then
    perform 1 from public.booking_occurrences
      where booking_occurrences.id=p_occurrence_id and booking_id=p_booking_id and status in ('planned','scheduled');
    if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  end if;
  perform set_config('request.jwt.claim.sub',booking.customer_id::text,true);
  return query select candidate.id,candidate.display_name,work.value
    from public.find_available_cooks_cross_model(booking.address_id,booking.cuisine,'one_time',
      p_date,null,null,p_start,p_end,booking.id,p_occurrence_id) candidate
    cross join lateral(select public.cook_day_capacity(candidate.id,p_date,
      public.occurrence_parent_exclusion(booking.id,p_occurrence_id,p_date),
      p_occurrence_id,booking.address_id,p_start,p_end) value) work
    where (work.value->>'within_capacity')::boolean
      and (not exists(select 1 from jsonb_array_elements(booking.selected_items) item where item->>'dietaryType'='non_vegetarian')
        or exists(select 1 from public.cook_profiles cook where cook.id=candidate.id and cook.can_cook_non_veg));
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
end;
$$;
revoke all on function public.occurrence_schedule_cooks(uuid,uuid,date,time,time) from public,anon,authenticated,service_role;

create or replace function public.find_available_cooks_for_occurrence(p_booking_id uuid,p_occurrence_id uuid)
returns table(occurrence_id uuid,service_date date,start_time time,duration_minutes integer,
  id uuid,display_name text,supported_cuisines text[],service_postal_codes text[],
  available_weekdays smallint[],available_from time,available_to time)
language plpgsql security definer set search_path='' as $$
declare occurrence public.booking_occurrences%rowtype;
begin
  select * into occurrence from public.booking_occurrences where booking_occurrences.id=p_occurrence_id
    and booking_id=p_booking_id and status in ('planned','scheduled');
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  return query select occurrence.id,occurrence.service_date,occurrence.start_time,occurrence.duration_minutes,
    candidate.id,candidate.display_name,cook.supported_cuisines,cook.service_postal_codes,
    cook.available_weekdays,cook.available_from,cook.available_to
  from public.occurrence_schedule_cooks(p_booking_id,p_occurrence_id,occurrence.service_date,occurrence.start_time,occurrence.end_time) candidate
  join public.cook_profiles cook on cook.id=candidate.id;
end;
$$;

create function public.preview_booking_occurrences(p_booking_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare booking public.customer_bookings%rowtype; slot record; existing_id uuid; reason text; result jsonb:='[]';
begin
  select * into booking from public.customer_bookings where id=p_booking_id and status='confirmed';
  if not found then raise exception 'Choose a confirmed booking'; end if;
  for slot in select * from public.booking_source_slots(booking.id) loop
    existing_id:=null; reason:=null;
    select id into existing_id from public.booking_occurrences where booking_id=booking.id
      and coalesce(source_service_date,service_date)=slot.service_date
      and coalesce(source_start_time,start_time)=slot.start_time order by created_at,id limit 1;
    if existing_id is null then
      if public.legacy_visit_history_exists(booking.id,slot.service_date)
      then reason:='Legacy execution, assignment history or an open exception protects this date; retain its legacy reservation.';
      elsif not exists(select 1 from public.occurrence_schedule_cooks(booking.id,null,slot.service_date,slot.start_time,slot.end_time)
        where id=booking.cook_id)
      then reason:=public.occurrence_capacity_conflict_reason(booking.id,null,booking.cook_id,slot.service_date,slot.start_time,slot.end_time); end if;
    end if;
    result:=result||jsonb_build_array(jsonb_build_object('date',slot.service_date,'start',slot.start_time,'end',slot.end_time,
      'cook_id',booking.cook_id,'occurrence_id',existing_id,'status',case when existing_id is not null then 'existing'
      when reason is not null then 'conflict' else 'ready' end,'reason',reason));
  end loop;
  return jsonb_build_object('booking_id',booking.id,'horizon_days',28,'visits',result,
    'signature',md5(jsonb_build_object('booking',to_jsonb(booking),
      'day',(statement_timestamp() at time zone 'Asia/Kolkata')::date)::text));
end;
$$;
revoke all on function public.preview_booking_occurrences(uuid) from public,anon,authenticated,service_role;
grant execute on function public.preview_booking_occurrences(uuid) to service_role;

create function public.materialize_booking_occurrences(p_booking_id uuid,p_actor uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare booking public.customer_bookings%rowtype; preview jsonb; item jsonb; created_id uuid; failure text;
  visits jsonb:='[]'; created_count integer:=0;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'Scheduling requires read committed isolation'; end if;
  if p_actor is null or not exists(select 1 from auth.users where id=p_actor)
    or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500
  then raise exception 'An authorized actor and reason are required'; end if;
  select * into booking from public.customer_bookings where id=p_booking_id and status='confirmed' for update;
  if not found then raise exception 'Choose a confirmed booking'; end if;
  perform 1 from public.cook_profiles where id=booking.cook_id for update;
  preview:=public.preview_booking_occurrences(booking.id);
  for item in select value from jsonb_array_elements(preview->'visits') loop
    if item->>'status'='ready' then
      begin
        insert into public.booking_occurrences(booking_id,service_date,start_time,end_time,source_service_date,source_start_time)
        values(booking.id,(item->>'date')::date,(item->>'start')::time,(item->>'end')::time,
          (item->>'date')::date,(item->>'start')::time) returning id into created_id;
        perform public.assign_booking_occurrence(booking.id,created_id,(item->>'date')::date,booking.cook_id,p_actor,p_reason);
        item:=item||jsonb_build_object('status','created','occurrence_id',created_id);
        created_count:=created_count+1;
      exception when exclusion_violation or raise_exception then
        get stacked diagnostics failure=message_text;
        item:=item||jsonb_build_object('status','conflict','reason',failure);
        raise warning 'Occurrence materialization blocked for booking %, date %: %',booking.id,item->>'date',failure;
      end;
    end if;
    visits:=visits||jsonb_build_array(item);
  end loop;
  preview:=preview||jsonb_build_object('visits',visits,'created',created_count);
  insert into public.booking_parent_change_events(booking_id,actor_id,previous_status,new_status,reason,affected_occurrences,details)
    values(booking.id,p_actor,booking.status,booking.status,btrim(p_reason),created_count,preview);
  return preview;
end;
$$;
revoke all on function public.materialize_booking_occurrences(uuid,uuid,text) from public,anon,authenticated,service_role;
create function public.materialize_booking_occurrences(p_booking_id uuid,p_actor uuid,p_reason text,p_signature text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.customer_bookings where id=p_booking_id and status='confirmed' for update;
  if not found then raise exception 'Choose a confirmed booking'; end if;
  if p_signature is null or public.preview_booking_occurrences(p_booking_id)->>'signature'<>p_signature
  then raise exception 'Booking or horizon changed; refresh the preview before materializing'; end if;
  return public.materialize_booking_occurrences(p_booking_id,p_actor,p_reason);
end;
$$;
revoke all on function public.materialize_booking_occurrences(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.materialize_booking_occurrences(uuid,uuid,text,text) to service_role;

alter function public.create_customer_booking_with_duration(uuid,text,date,date,smallint[],time,text,uuid,uuid[],uuid[],smallint,smallint)
  rename to create_customer_booking_before_materialization;
revoke all on function public.create_customer_booking_before_materialization(uuid,text,date,date,smallint[],time,text,uuid,uuid[],uuid[],smallint,smallint)
  from public,anon,authenticated,service_role;
create function public.create_customer_booking_with_duration(
  p_address_id uuid,p_schedule_type text,p_service_date date,p_subscription_start_date date,p_weekdays smallint[],
  p_start_time time,p_assignment_mode text,p_cook_id uuid,p_selected_dish_ids uuid[],p_selected_extra_ids uuid[],
  p_party_size smallint,p_optional_duration_minutes smallint)
returns uuid language plpgsql security definer set search_path='' as $$
declare booking_id uuid; result jsonb;
begin
  booking_id:=public.create_customer_booking_before_materialization(p_address_id,p_schedule_type,p_service_date,
    p_subscription_start_date,p_weekdays,p_start_time,p_assignment_mode,p_cook_id,p_selected_dish_ids,
    p_selected_extra_ids,p_party_size,p_optional_duration_minutes);
  result:=public.materialize_booking_occurrences(booking_id,auth.uid(),'Customer booking occurrence allocation');
  if exists(select 1 from jsonb_array_elements(result->'visits') item where item->>'status'='conflict')
  then raise exception 'New booking occurrence allocation failed; review availability and retry'; end if;
  return booking_id;
end;
$$;
revoke all on function public.create_customer_booking_with_duration(uuid,text,date,date,smallint[],time,text,uuid,uuid[],uuid[],smallint,smallint)
  from public,anon,authenticated,service_role;

create function public.admin_booking_schedule_health(p_booking_ids uuid[])
returns table(booking_id uuid,missing_visits bigint,missed_visits bigint,horizon_until date)
language sql stable security definer set search_path='' as $$
  select booking.id,count(slot.service_date) filter(where occurrence.id is null),missed.value,
    (statement_timestamp() at time zone 'Asia/Kolkata')::date+27
  from public.customer_bookings booking
  left join lateral public.booking_source_slots(booking.id) slot on true
  left join lateral(select id from public.booking_occurrences where booking_occurrences.booking_id=booking.id
    and coalesce(source_service_date,service_date)=slot.service_date
    and coalesce(source_start_time,start_time)=slot.start_time order by id limit 1) occurrence on true
  cross join lateral(
    select count(*) as value from generate_series(greatest(
      (statement_timestamp() at time zone 'Asia/Kolkata')::date-27,
      (select min(source_service_date) from public.booking_occurrences where booking_id=booking.id)
    )::timestamp,(statement_timestamp() at time zone 'Asia/Kolkata')::date::timestamp,interval '1 day')day(value)
    where booking.status='confirmed' and public.booking_uses_primary_occurrences(booking.id)
      and public.booking_visit_matches_schedule(booking.id,day.value::date)
      and (day.value::date+booking.start_time) at time zone 'Asia/Kolkata'<=statement_timestamp()
      and not exists(select 1 from public.booking_occurrences where booking_id=booking.id
        and coalesce(source_service_date,service_date)=day.value::date
        and coalesce(source_start_time,start_time)=booking.start_time)
      and not public.legacy_visit_history_exists(booking.id,day.value::date)
  )missed
  where booking.id=any(p_booking_ids) group by booking.id,missed.value;
$$;
revoke all on function public.admin_booking_schedule_health(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.admin_booking_schedule_health(uuid[]) to service_role;

create function public.portal_occurrence_reservation_dates()
returns table(booking_id uuid,service_date date,primary_occurrences boolean)
language sql stable security definer set search_path='' as $$
  select distinct booking.id,coalesce(occurrence.source_service_date,occurrence.service_date),
    public.booking_uses_primary_occurrences(booking.id)
  from public.customer_bookings booking join public.booking_occurrences occurrence on occurrence.booking_id=booking.id
  where auth.uid() is not null and (booking.customer_id=auth.uid() or booking.cook_id=auth.uid()
    or occurrence.assigned_cook_id=auth.uid())
    and not public.legacy_parent_reservation_required(booking.id,coalesce(occurrence.source_service_date,occurrence.service_date));
$$;
revoke all on function public.portal_occurrence_reservation_dates() from public,anon,authenticated,service_role;
grant execute on function public.portal_occurrence_reservation_dates() to authenticated;

create function public.preview_occurrence_reschedule(p_booking_id uuid,p_occurrence_id uuid,p_date date,p_start time)
returns jsonb language plpgsql security definer set search_path='' as $$
declare occurrence public.booking_occurrences%rowtype; booking public.customer_bookings%rowtype;
  proposed_end time; cooks jsonb; capacity jsonb; conflicts jsonb:='[]';
begin
  select * into booking from public.customer_bookings where id=p_booking_id and status='confirmed';
  select * into occurrence from public.booking_occurrences where id=p_occurrence_id
    and booking_id=p_booking_id and status in ('planned','scheduled');
  if booking.id is null or occurrence.id is null then raise exception 'Occurrence not found or booking unavailable'; end if;
  if exists(select 1 from public.booking_visits where occurrence_id=occurrence.id) then
    raise exception 'Visit execution requires admin review before rescheduling'; end if;
  if public.legacy_visit_history_exists(booking.id,coalesce(occurrence.source_service_date,occurrence.service_date))
  then raise exception 'Legacy history protects this date; resolve compatibility before rescheduling'; end if;
  proposed_end:=p_start+make_interval(mins=>occurrence.duration_minutes);
  if p_date is null or p_start is null or proposed_end<=p_start or proposed_end>='24:00'::time
    or (p_date+p_start) at time zone 'Asia/Kolkata'<=statement_timestamp()
    or (occurrence.service_date+occurrence.start_time) at time zone 'Asia/Kolkata'<=statement_timestamp()
  then raise exception 'Choose a future occurrence and valid replacement time'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',candidate.id,'display_name',candidate.display_name,
    'capacity',candidate.capacity) order by candidate.display_name,candidate.id),'[]')
  into cooks from public.occurrence_schedule_cooks(booking.id,occurrence.id,p_date,p_start,proposed_end) candidate;
  if occurrence.assigned_cook_id is not null then
    capacity:=public.cook_day_capacity(occurrence.assigned_cook_id,p_date,
      public.occurrence_parent_exclusion(booking.id,occurrence.id,p_date),
      occurrence.id,booking.address_id,p_start,proposed_end);
    if not (capacity->>'eligible')::boolean then conflicts:=conflicts||jsonb_build_array('Cook eligibility or document verification failed.'); end if;
    if not (capacity->>'working_day')::boolean then conflicts:=conflicts||jsonb_build_array('Weekly off or date-effective day off.'); end if;
    if not (capacity->>'configured')::boolean then conflicts:=conflicts||jsonb_build_array('Working windows are not configured.'); end if;
    if not (capacity->>'workload_known')::boolean then conflicts:=conflicts||jsonb_build_array('A directional travel route is missing.'); end if;
    if (capacity->>'schedule_conflict')::boolean then conflicts:=conflicts||jsonb_build_array('Travel, visit buffer or another assignment conflicts with this time.'); end if;
    if not (capacity->>'within_capacity')::boolean then conflicts:=conflicts||jsonb_build_array('Cooking, travel and buffers exceed available capacity or the 480-minute daily cap.'); end if;
    if exists(select 1 from jsonb_array_elements(capacity->'leave') leave_interval
      where (leave_interval->>'start')::timestamptz<(p_date+proposed_end) at time zone 'Asia/Kolkata'
        and (leave_interval->>'end')::timestamptz>(p_date+p_start) at time zone 'Asia/Kolkata')
    then conflicts:=conflicts||jsonb_build_array('Approved leave overlaps the requested visit.'); end if;
    if not exists(select 1 from jsonb_array_elements(cooks) cook where cook->>'id'=occurrence.assigned_cook_id::text)
      and jsonb_array_length(conflicts)=0
    then conflicts:=conflicts||jsonb_build_array(public.occurrence_capacity_conflict_reason(
      booking.id,occurrence.id,occurrence.assigned_cook_id,p_date,p_start,proposed_end)); end if;
  end if;
  return jsonb_build_object('date',p_date,'start',p_start,'end',proposed_end,
    'duration_minutes',occurrence.duration_minutes,'cooks',cooks,'current_capacity',capacity,'conflicts',conflicts);
end;
$$;
revoke all on function public.preview_occurrence_reschedule(uuid,uuid,date,time) from public,anon,authenticated,service_role;
grant execute on function public.preview_occurrence_reschedule(uuid,uuid,date,time) to service_role;

create function public.reschedule_booking_occurrence(
  p_booking_id uuid,p_occurrence_id uuid,p_expected_date date,p_expected_start time,p_expected_cook_id uuid,
  p_date date,p_start time,p_cook_id uuid,p_actor uuid,p_reason text)
returns uuid language plpgsql security definer set search_path='' as $$
declare occurrence public.booking_occurrences%rowtype; preview jsonb;
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
  previous_reason text:=current_setting('rasoigo.occurrence_event_reason',true);
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'Scheduling requires read committed isolation'; end if;
  if p_actor is null or not exists(select 1 from auth.users where id=p_actor) or p_cook_id is null
    or p_expected_date is null or p_expected_start is null or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500
  then raise exception 'An authorized actor, cook and reason are required'; end if;
  perform 1 from public.customer_bookings where id=p_booking_id and status='confirmed' for update;
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  select * into occurrence from public.booking_occurrences where id=p_occurrence_id and booking_id=p_booking_id for update;
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  if row(occurrence.service_date,occurrence.start_time,occurrence.assigned_cook_id)
    is distinct from row(p_expected_date,p_expected_start,p_expected_cook_id) then
    if occurrence.status='scheduled' and row(occurrence.service_date,occurrence.start_time,occurrence.assigned_cook_id)
      is not distinct from row(p_date,p_start,p_cook_id)
      and exists(select 1 from public.booking_occurrence_assignment_events event where event.id=(
        select max(id) from public.booking_occurrence_assignment_events where occurrence_id=occurrence.id)
        and event.actor_id=p_actor and event.reason=btrim(p_reason) and event.previous_service_date=p_expected_date
        and event.previous_start_time=p_expected_start and event.previous_cook_id is not distinct from p_expected_cook_id)
    then return occurrence.id; end if;
    raise exception 'Visit schedule changed; refresh and preview again';
  end if;
  if row(p_date,p_start,p_cook_id) is not distinct from
    row(occurrence.service_date,occurrence.start_time,occurrence.assigned_cook_id)
  then raise exception 'Choose a different date, time or cook'; end if;
  perform 1 from public.cook_profiles where id=any(array[occurrence.assigned_cook_id,p_cook_id]) order by id for update;
  preview:=public.preview_occurrence_reschedule(p_booking_id,p_occurrence_id,p_date,p_start);
  if not exists(select 1 from jsonb_array_elements(preview->'cooks') cook where cook->>'id'=p_cook_id::text)
  then raise exception 'The selected cook is not eligible or available'; end if;
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('rasoigo.occurrence_event_reason',btrim(p_reason),true);
  update public.booking_occurrences set source_service_date=coalesce(source_service_date,service_date),
    source_start_time=coalesce(source_start_time,start_time),service_date=p_date,start_time=p_start,
    end_time=(preview->>'end')::time,assigned_cook_id=p_cook_id,status='scheduled' where id=occurrence.id;
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  perform set_config('rasoigo.occurrence_event_reason',coalesce(previous_reason,''),true);
  return occurrence.id;
end;
$$;
revoke all on function public.reschedule_booking_occurrence(uuid,uuid,date,time,uuid,date,time,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.reschedule_booking_occurrence(uuid,uuid,date,time,uuid,date,time,uuid,uuid,text) to service_role;

alter function public.assign_booking_occurrence(uuid,uuid,date,uuid,uuid,text) rename to assign_booking_occurrence_before_retry;
revoke all on function public.assign_booking_occurrence_before_retry(uuid,uuid,date,uuid,uuid,text) from public,anon,authenticated,service_role;
create function public.assign_booking_occurrence(p_booking_id uuid,p_occurrence_id uuid,p_service_date date,p_cook_id uuid,p_admin_id uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare occurrence public.booking_occurrences%rowtype;
begin
  if p_booking_id is null or p_occurrence_id is null or p_service_date is null or p_cook_id is null
    or p_admin_id is null or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500
    or not exists(select 1 from auth.users where id=p_admin_id)
  then raise exception 'Invalid assignment details'; end if;
  if current_setting('transaction_isolation')<>'read committed'
  then raise exception 'Occurrence assignment requires read committed isolation'; end if;
  perform 1 from public.customer_bookings where id=p_booking_id and status='confirmed' for update;
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  select * into occurrence from public.booking_occurrences where id=p_occurrence_id and booking_id=p_booking_id
    and service_date=p_service_date for update;
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  if occurrence.status='scheduled' and occurrence.assigned_cook_id=p_cook_id and exists(
    select 1 from public.booking_occurrence_assignment_events where id=(
      select max(id) from public.booking_occurrence_assignment_events where occurrence_id=occurrence.id)
      and actor_id=p_admin_id and reason=btrim(p_reason)) then return; end if;
  perform public.assign_booking_occurrence_before_retry(p_booking_id,p_occurrence_id,p_service_date,p_cook_id,p_admin_id,p_reason);
end;
$$;
revoke all on function public.assign_booking_occurrence(uuid,uuid,date,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.assign_booking_occurrence(uuid,uuid,date,uuid,uuid,text) to service_role;

alter function public.reassign_assigned_booking_occurrence(uuid,uuid,date,uuid,uuid,uuid,text)
  rename to reassign_assigned_occurrence_before_retry;
revoke all on function public.reassign_assigned_occurrence_before_retry(uuid,uuid,date,uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
create function public.reassign_assigned_booking_occurrence(p_booking_id uuid,p_occurrence_id uuid,p_service_date date,
  p_expected_cook_id uuid,p_cook_id uuid,p_admin_id uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare occurrence public.booking_occurrences%rowtype;
begin
  if p_booking_id is null or p_occurrence_id is null or p_service_date is null
    or p_expected_cook_id is null or p_cook_id is null or p_admin_id is null or p_reason is null
    or char_length(btrim(p_reason)) not between 1 and 500
    or not exists(select 1 from auth.users where id=p_admin_id)
  then raise exception 'Invalid assignment details'; end if;
  if current_setting('transaction_isolation')<>'read committed'
  then raise exception 'Occurrence assignment requires read committed isolation'; end if;
  perform 1 from public.customer_bookings where id=p_booking_id and status='confirmed' for update;
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  select * into occurrence from public.booking_occurrences where id=p_occurrence_id and booking_id=p_booking_id
    and service_date=p_service_date for update;
  if not found then raise exception 'Occurrence not found or booking unavailable'; end if;
  if occurrence.status='scheduled' and occurrence.assigned_cook_id=p_cook_id and exists(
    select 1 from public.booking_occurrence_assignment_events where id=(
      select max(id) from public.booking_occurrence_assignment_events where occurrence_id=occurrence.id)
      and previous_cook_id=p_expected_cook_id and actor_id=p_admin_id and reason=btrim(p_reason)) then return; end if;
  perform 1 from public.cook_profiles where id=any(array[occurrence.assigned_cook_id,p_cook_id]) order by id for update;
  perform public.reassign_assigned_occurrence_before_retry(p_booking_id,p_occurrence_id,p_service_date,p_expected_cook_id,p_cook_id,p_admin_id,p_reason);
end;
$$;
revoke all on function public.reassign_assigned_booking_occurrence(uuid,uuid,date,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.reassign_assigned_booking_occurrence(uuid,uuid,date,uuid,uuid,uuid,text) to service_role;

create or replace function public.guard_cross_model_visit_collision()
returns trigger language plpgsql security definer set search_path='' as $$
declare parent_id uuid; source_date date;
begin
  if new.booking_id is not null and new.occurrence_id is not null then return new; end if;
  if new.booking_id is not null then parent_id:=new.booking_id;
  else select booking_id,coalesce(source_service_date,service_date) into parent_id,source_date
    from public.booking_occurrences where id=new.occurrence_id; end if;
  if parent_id is null then return new; end if;
  perform 1 from public.customer_bookings where id=parent_id for update;
  if new.booking_id is not null and exists(select 1 from public.booking_occurrences where booking_id=parent_id) then
    if exists(select 1 from public.booking_occurrences where booking_id=parent_id
      and coalesce(source_service_date,service_date)=new.service_date)
    then raise exception 'An individual visit exists for this booking and date; contact support'; end if;
    if not public.booking_uses_primary_occurrences(parent_id)
      or (tg_op='INSERT' and not public.legacy_visit_history_exists(parent_id,new.service_date))
    then raise exception 'Individual visits exist for this booking; legacy execution is read-only'; end if;
  end if;
  if new.occurrence_id is not null and tg_op='INSERT' and exists(select 1 from public.booking_visits
    where booking_id=parent_id and service_date=source_date)
  then raise exception 'A legacy visit exists for this booking and date; contact support'; end if;
  return new;
end;
$$;
create or replace function public.guard_legacy_visit_codes()
returns trigger language plpgsql security definer set search_path='' as $$
declare parent_id uuid; visit_date date;
begin
  select booking_id,service_date into parent_id,visit_date from public.booking_visits
    where id=case when tg_op='DELETE' then old.visit_id else new.visit_id end;
  if parent_id is not null then
    perform 1 from public.customer_bookings where id=parent_id for update;
    if exists(select 1 from public.booking_occurrences where booking_id=parent_id
      and (not public.booking_uses_primary_occurrences(parent_id)
        or coalesce(source_service_date,service_date)=visit_date))
    then raise exception 'Individual visits exist for this booking; legacy execution is read-only'; end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
create function public.can_prepare_customer_legacy_visit(p_booking_id uuid,p_service_date date)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists(select 1 from public.customer_bookings where id=p_booking_id and customer_id=auth.uid())
  then raise exception 'Authentication required'; end if;
  if p_service_date is null then raise exception 'Choose a scheduled visit date'; end if;
  return public.booking_uses_primary_occurrences(p_booking_id)
    and public.legacy_visit_history_exists(p_booking_id,p_service_date)
    and not exists(select 1 from public.booking_occurrences where booking_id=p_booking_id
      and coalesce(source_service_date,service_date)=p_service_date);
end;
$$;
revoke all on function public.can_prepare_customer_legacy_visit(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.can_prepare_customer_legacy_visit(uuid,date) to authenticated;
create or replace function public.guard_legacy_occurrence_assignment()
returns trigger language plpgsql security definer set search_path='' as $$
declare slot record;
begin
  for slot in select distinct parent_id,visit_date from (values
    (case when tg_op<>'INSERT' then old.booking_id end,case when tg_op<>'INSERT' then old.service_date end),
    (case when tg_op<>'DELETE' then new.booking_id end,case when tg_op<>'DELETE' then new.service_date end)
  ) input(parent_id,visit_date) where parent_id is not null order by parent_id,visit_date
  loop
    perform 1 from public.customer_bookings where id=slot.parent_id for update;
    if exists(select 1 from public.booking_occurrences where booking_id=slot.parent_id
      and (not public.booking_uses_primary_occurrences(slot.parent_id)
        or coalesce(source_service_date,service_date)=slot.visit_date))
    then raise exception 'Individual visits exist for this booking; use occurrence assignment'; end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
create or replace function public.reassign_booking_occurrence(p_booking_id uuid,p_service_date date,p_cook_id uuid,p_admin_id uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.customer_bookings where id=p_booking_id for update;
  if exists(select 1 from public.booking_occurrences where booking_id=p_booking_id
    and (not public.booking_uses_primary_occurrences(p_booking_id)
      or coalesce(source_service_date,service_date)=p_service_date))
  then raise exception 'Individual visits exist for this booking; use occurrence assignment'; end if;
  perform public.reassign_legacy_booking_occurrence_internal(p_booking_id,p_service_date,p_cook_id,p_admin_id,p_reason);
end;
$$;
create function public.preview_legacy_occurrence_reassignment(p_booking_id uuid,p_service_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare booking public.customer_bookings%rowtype; cooks jsonb; current_cook uuid; conflicts jsonb:='[]';
begin
  select * into booking from public.customer_bookings where id=p_booking_id and status='confirmed' and schedule_type='recurring';
  if not found or p_service_date is null or not public.booking_visit_matches_schedule(booking.id,p_service_date)
    or (p_service_date+booking.start_time) at time zone 'Asia/Kolkata'<=statement_timestamp()
  then raise exception 'Choose a future scheduled recurring visit'; end if;
  if exists(select 1 from public.booking_occurrences where booking_id=booking.id
    and (not public.booking_uses_primary_occurrences(booking.id)
      or coalesce(source_service_date,service_date)=p_service_date))
  then raise exception 'Individual visits exist for this booking; use occurrence assignment'; end if;
  if exists(select 1 from public.booking_visits where booking_id=booking.id and service_date=p_service_date
    and (arrived_at is not null or started_at is not null or completed_at is not null))
  then raise exception 'The visit has already started'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',candidate.id,'display_name',candidate.display_name,
    'capacity',candidate.capacity) order by candidate.display_name,candidate.id),'[]')
  into cooks from public.occurrence_schedule_cooks(booking.id,null,p_service_date,booking.start_time,booking.end_time) candidate;
  current_cook:=public.occurrence_assigned_cook(booking.id,p_service_date);
  if not exists(select 1 from jsonb_array_elements(cooks) cook where cook->>'id'=current_cook::text)
  then conflicts:=jsonb_build_array(public.occurrence_capacity_conflict_reason(
    booking.id,null,current_cook,p_service_date,booking.start_time,booking.end_time)); end if;
  return jsonb_build_object('booking_id',booking.id,'service_date',p_service_date,
    'current_cook_id',current_cook,'cooks',cooks,'conflicts',conflicts,'current_capacity',
    public.cook_day_capacity(current_cook,p_service_date,booking.id,null,booking.address_id,booking.start_time,booking.end_time));
end;
$$;
revoke all on function public.preview_legacy_occurrence_reassignment(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.preview_legacy_occurrence_reassignment(uuid,date) to service_role;

create function public.reassign_booking_occurrence(p_booking_id uuid,p_service_date date,p_cook_id uuid,p_admin_id uuid,p_reason text,p_expected_cook_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare current_cook uuid;
begin
  if p_admin_id is null or p_expected_cook_id is null or p_cook_id is null or p_reason is null
    or char_length(btrim(p_reason)) not between 1 and 500 or not exists(select 1 from auth.users where id=p_admin_id)
  then raise exception 'Invalid reassignment details'; end if;
  if current_setting('transaction_isolation')<>'read committed'
  then raise exception 'Occurrence assignment requires read committed isolation'; end if;
  perform 1 from public.customer_bookings where id=p_booking_id and status='confirmed' for update;
  if not found then raise exception 'Choose a future scheduled recurring visit'; end if;
  current_cook:=public.occurrence_assigned_cook(p_booking_id,p_service_date);
  if current_cook is distinct from p_expected_cook_id then
    if current_cook=p_cook_id and exists(select 1 from public.booking_occurrence_assignment_audit where id=(
      select max(id) from public.booking_occurrence_assignment_audit where booking_id=p_booking_id and service_date=p_service_date)
      and previous_cook_id=p_expected_cook_id and new_cook_id=p_cook_id and actor_id=p_admin_id and reason=btrim(p_reason))
    then return; end if;
    raise exception 'The occurrence assignment changed; refresh and try again';
  end if;
  perform public.reassign_booking_occurrence(p_booking_id,p_service_date,p_cook_id,p_admin_id,p_reason);
end;
$$;
revoke all on function public.reassign_booking_occurrence(uuid,date,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.reassign_booking_occurrence(uuid,date,uuid,uuid,text,uuid) to service_role;

create function public.occurrence_capacity_conflict_reason(p_booking_id uuid,p_occurrence_id uuid,p_cook_id uuid,p_date date,p_start time,p_end time)
returns text language plpgsql stable security definer set search_path='' as $$
declare booking public.customer_bookings%rowtype; work jsonb;
begin
  select * into strict booking from public.customer_bookings where id=p_booking_id;
  work:=public.cook_day_capacity(p_cook_id,p_date,public.occurrence_parent_exclusion(booking.id,p_occurrence_id,p_date),
    p_occurrence_id,booking.address_id,p_start,p_end);
  if not (work->>'eligible')::boolean then return 'Cook eligibility or current document verification failed.'; end if;
  if exists(select 1 from jsonb_array_elements(booking.selected_items) item where item->>'dietaryType'='non_vegetarian')
    and not exists(select 1 from public.cook_profiles where id=p_cook_id and can_cook_non_veg)
  then return 'Cook cannot prepare the selected non-vegetarian dishes.'; end if;
  if booking.cuisine is not null and not exists(select 1 from public.cook_profiles
    where id=p_cook_id and booking.cuisine=any(supported_cuisines))
  then return 'Cook does not support the selected cuisine.'; end if;
  if not (work->>'working_day')::boolean then return 'Weekly off or date-effective day off affects this visit.'; end if;
  if not (work->>'configured')::boolean then return 'Working windows are not configured for this date.'; end if;
  if exists(select 1 from public.cook_leave_requests where cook_id=p_cook_id and leave_date=p_date
    and status='approved' and start_time<p_end and end_time>p_start)
  then return 'Approved leave overlaps this visit.'; end if;
  if not (work->>'workload_known')::boolean then return 'A directional travel route between consecutive visits is missing.'; end if;
  if (work->>'total_minutes')::numeric>least(480,(work->>'capacity_minutes')::numeric)
  then return format('Cooking, travel and buffers total %s minutes; available capacity is %s minutes with a 480-minute daily cap.',
    work->>'total_minutes',work->>'capacity_minutes'); end if;
  if (work->>'schedule_conflict')::boolean then return 'Another assignment, directional travel or the configured visit buffer conflicts with this visit.'; end if;
  return 'Assigned cook does not meet locality, working-window or duration rules.';
end;
$$;
revoke all on function public.occurrence_capacity_conflict_reason(uuid,uuid,uuid,date,time,time) from public,anon,authenticated,service_role;

create or replace function public.admin_legacy_recurring_occurrence_exceptions()
returns setof public.recurring_occurrence_exceptions
language sql stable security definer set search_path='' as $$
  select exception.* from public.recurring_occurrence_exceptions exception
  where public.legacy_parent_reservation_required(exception.booking_id,exception.service_date);
$$;

create function public.legacy_date_revalidation_required(p_booking_id uuid,p_date date)
returns boolean language sql stable security definer set search_path='' as $$
  select public.legacy_parent_reservation_required(p_booking_id,p_date) and (
    not exists(select 1 from public.booking_occurrences where booking_id=p_booking_id)
    or public.booking_uses_primary_occurrences(p_booking_id)
  );
$$;
revoke all on function public.legacy_date_revalidation_required(uuid,date) from public,anon,authenticated,service_role;
comment on function public.legacy_date_revalidation_required(uuid,date) is
  'Date-aware hybrid revalidation requires trusted source anchors; untouched historical nullable-source adapters retain their prior operational boundary.';

create or replace function public.run_recurring_revalidation()
returns integer language plpgsql security definer set search_path='' as $$
declare
  item record; booking public.customer_bookings%rowtype; individual public.booking_occurrences%rowtype;
  assigned_cook uuid; current_revision bigint; previous_subject text:=current_setting('request.jwt.claim.sub',true);
  eligible boolean; due_48 boolean; failure_reason text; previous_status text; processed integer:=0;
begin
  if not pg_try_advisory_xact_lock(20261227,8) then return 0; end if;
  select revision into strict current_revision from public.recurring_revalidation_revision where id;
  for item in
    select e.booking_id,e.service_date from public.recurring_occurrence_exceptions e
    where e.status='open' and public.legacy_date_revalidation_required(e.booking_id,e.service_date)
    order by e.booking_id,e.service_date
  loop
    select * into booking from public.customer_bookings where id=item.booking_id for update;
    if not public.legacy_date_revalidation_required(booking.id,item.service_date) then continue; end if;
    if booking.status<>'confirmed' or booking.schedule_type<>'recurring'
      or not public.booking_visit_matches_schedule(booking.id,item.service_date) then
      update public.recurring_occurrence_exceptions set status='resolved',updated_at=clock_timestamp()
      where booking_id=booking.id and service_date=item.service_date and status='open';
      if found then
        insert into public.recurring_occurrence_exception_audit(booking_id,service_date,cook_id,action,reason)
        select booking_id,service_date,cook_id,'resolved','Booking no longer includes this occurrence'
        from public.recurring_occurrence_exceptions where booking_id=booking.id and service_date=item.service_date;
      end if;
    end if;
  end loop;
  for item in
    select b.id,d.day::date as service_date from public.customer_bookings b
    cross join lateral generate_series((statement_timestamp() at time zone 'Asia/Kolkata')::date,
      (statement_timestamp() at time zone 'Asia/Kolkata')::date+28,interval '1 day')d(day)
    left join public.recurring_occurrence_revalidations prior on prior.booking_id=b.id and prior.service_date=d.day::date
    where b.status='confirmed' and b.schedule_type='recurring'
      and public.legacy_date_revalidation_required(b.id,d.day::date)
      and ((d.day::date+b.start_time) at time zone 'Asia/Kolkata')>statement_timestamp()
      and ((d.day::date+b.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()+interval '28 days'
      and public.booking_visit_matches_schedule(b.id,d.day::date)
      and (prior.booking_id is null or prior.route_revision<>current_revision
        or (prior.checked_at at time zone 'Asia/Kolkata')::date<(statement_timestamp() at time zone 'Asia/Kolkata')::date
        or (not prior.checked_within_48_hours and ((d.day::date+b.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()+interval '48 hours'))
    order by b.id,d.day
  loop
    select * into booking from public.customer_bookings where id=item.id for update;
    if booking.status<>'confirmed' or booking.schedule_type<>'recurring'
      or not public.legacy_date_revalidation_required(booking.id,item.service_date)
      or not public.booking_visit_matches_schedule(booking.id,item.service_date)
      or ((item.service_date+booking.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()
    then continue; end if;
    assigned_cook:=public.occurrence_assigned_cook(booking.id,item.service_date);
    perform 1 from public.cook_profiles where id=assigned_cook for update;
    due_48:=((item.service_date+booking.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()+interval '48 hours';
    failure_reason:=null;
    perform set_config('request.jwt.claim.sub',booking.customer_id::text,true);
    begin
      select exists(select 1 from public.find_available_cooks_internal(booking.address_id,booking.cuisine,'one_time',
        item.service_date,null,null,booking.start_time,booking.end_time,booking.id) candidate where candidate.id=assigned_cook) into eligible;
    exception when raise_exception then
      eligible:=false;
      failure_reason:='The eligibility check could not complete. Review booking and travel configuration.';
      raise warning 'Recurring eligibility check failed for booking %, date %: %',booking.id,item.service_date,sqlerrm;
    end;
    perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
    if exists(select 1 from jsonb_array_elements(booking.selected_items) menu_item where menu_item->>'dietaryType'='non_vegetarian')
      and not exists(select 1 from public.cook_profiles where id=assigned_cook and can_cook_non_veg)
    then eligible:=false; end if;
    if not eligible and failure_reason is null then
      if (select count(*) from public.cook_documents where cook_id=assigned_cook and is_current and status='approved'
        and (expires_on is null or expires_on>=item.service_date))<>4
      then failure_reason:='Required cook documents are missing, unapproved or expired for this date.';
      elsif exists(select 1 from public.cook_leave_requests where cook_id=assigned_cook and status='approved'
        and leave_date=item.service_date and start_time<booking.end_time and end_time>booking.start_time)
      then failure_reason:='Approved leave overlaps this visit.';
      else failure_reason:=public.occurrence_capacity_conflict_reason(booking.id,null,assigned_cook,item.service_date,booking.start_time,booking.end_time);
      end if;
    end if;
    insert into public.recurring_occurrence_revalidations(booking_id,service_date,cook_id,checked_at,route_revision,checked_within_48_hours,status,reason)
    values(booking.id,item.service_date,assigned_cook,clock_timestamp(),current_revision,due_48,
      case when eligible then 'eligible' else 'exception' end,failure_reason)
    on conflict(booking_id,service_date) do update set cook_id=excluded.cook_id,checked_at=excluded.checked_at,
      route_revision=excluded.route_revision,checked_within_48_hours=excluded.checked_within_48_hours,status=excluded.status,reason=excluded.reason;
    select status into previous_status from public.recurring_occurrence_exceptions where booking_id=booking.id and service_date=item.service_date;
    if not eligible then
      insert into public.recurring_occurrence_exceptions(booking_id,service_date,cook_id,reason,status)
      values(booking.id,item.service_date,assigned_cook,failure_reason,'open')
      on conflict(booking_id,service_date) do update set cook_id=excluded.cook_id,reason=excluded.reason,status='open',updated_at=clock_timestamp();
      if previous_status is distinct from 'open' then
        insert into public.recurring_occurrence_exception_audit(booking_id,service_date,cook_id,action,reason)
        values(booking.id,item.service_date,assigned_cook,case when previous_status is null then 'opened' else 'reopened' end,failure_reason);
      end if;
    elsif previous_status='open' then
      update public.recurring_occurrence_exceptions set status='resolved',cook_id=assigned_cook,updated_at=clock_timestamp()
      where booking_id=booking.id and service_date=item.service_date;
      insert into public.recurring_occurrence_exception_audit(booking_id,service_date,cook_id,action,reason)
      values(booking.id,item.service_date,assigned_cook,'resolved','Eligibility check passed');
    end if;
    processed:=processed+1;
  end loop;
  for item in
    select o.id,o.booking_id from public.booking_occurrences o join public.customer_bookings b on b.id=o.booking_id
    left join public.occurrence_revalidation_results r on r.occurrence_id=o.id
    where b.status='confirmed' and b.schedule_type='recurring' and o.status in ('planned','scheduled')
      and ((o.service_date+o.start_time) at time zone 'Asia/Kolkata')>statement_timestamp()
      and ((o.service_date+o.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()+interval '28 days'
      and (r.occurrence_id is null or r.route_revision<>current_revision or r.checked_cook_id is distinct from o.assigned_cook_id
        or r.checked_status is distinct from o.status
        or (r.checked_at at time zone 'Asia/Kolkata')::date<(statement_timestamp() at time zone 'Asia/Kolkata')::date
        or (not r.checked_within_48_hours and ((o.service_date+o.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()+interval '48 hours'))
    order by o.booking_id,o.id
  loop
    select * into booking from public.customer_bookings where id=item.booking_id for update;
    select * into individual from public.booking_occurrences where id=item.id and booking_id=booking.id for update;
    if booking.status<>'confirmed' or booking.schedule_type<>'recurring' or individual.status not in ('planned','scheduled')
      or ((individual.service_date+individual.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()
    then continue; end if;
    assigned_cook:=individual.assigned_cook_id;
    if assigned_cook is not null then perform 1 from public.cook_profiles where id=assigned_cook for update; end if;
    due_48:=((individual.service_date+individual.start_time) at time zone 'Asia/Kolkata')<=statement_timestamp()+interval '48 hours';
    failure_reason:=null; eligible:=false;
    if assigned_cook is null then failure_reason:='No cook is assigned to this individual visit.';
    elsif individual.status<>'scheduled' then failure_reason:='This individual visit has an inconsistent assignment status.';
    else
      begin
        select exists(select 1 from public.find_available_cooks_for_occurrence(booking.id,individual.id) where id=assigned_cook) into eligible;
      exception when raise_exception then
        failure_reason:='The eligibility check could not complete. Review booking and travel configuration.';
        raise warning 'Occurrence eligibility check failed for occurrence %: %',individual.id,sqlerrm;
      end;
      if not eligible and failure_reason is null then
        failure_reason:=public.occurrence_capacity_conflict_reason(booking.id,individual.id,assigned_cook,individual.service_date,individual.start_time,individual.end_time);
      end if;
    end if;
    insert into public.occurrence_revalidation_results(occurrence_id,checked_cook_id,checked_status,checked_at,route_revision,checked_within_48_hours,status,reason)
    values(individual.id,assigned_cook,individual.status,clock_timestamp(),current_revision,due_48,
      case when eligible then 'eligible' else 'exception' end,failure_reason)
    on conflict(occurrence_id) do update set checked_cook_id=excluded.checked_cook_id,checked_status=excluded.checked_status,
      checked_at=excluded.checked_at,route_revision=excluded.route_revision,checked_within_48_hours=excluded.checked_within_48_hours,
      status=excluded.status,reason=excluded.reason;
    processed:=processed+1;
  end loop;
  return processed;
end;
$$;

create trigger invalidate_workforce_profiles after update on public.cook_profiles
for each statement execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_windows after insert or update or delete on public.cook_availability_overrides
for each statement execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_coverage after insert or update or delete on public.cook_service_areas
for each statement execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_documents after insert or update or delete on public.cook_documents
for each statement execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_leave after update on public.cook_leave_requests
for each row when ((old.status='approved' or new.status='approved') and
  row(old.status,old.cook_id,old.leave_date,old.start_time,old.end_time)
    is distinct from row(new.status,new.cook_id,new.leave_date,new.start_time,new.end_time))
execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_leave_insert after insert on public.cook_leave_requests
for each row when (new.status='approved') execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_leave_delete after delete on public.cook_leave_requests
for each row when (old.status='approved') execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_booking after insert or update or delete on public.customer_bookings
for each statement execute function public.invalidate_recurring_routes();
create trigger invalidate_workforce_occurrence after insert or update or delete on public.booking_occurrences
for each statement execute function public.invalidate_recurring_routes();

create or replace function public.admin_occurrence_revalidation_exceptions()
returns table(id uuid,booking_id uuid,service_date date,start_time time,end_time time,duration_minutes integer,
  status text,assigned_cook_id uuid,reason text,checked_at timestamptz,booking_status text)
language sql stable security definer set search_path='' as $$
  select occurrence.id,occurrence.booking_id,occurrence.service_date,occurrence.start_time,occurrence.end_time,
    occurrence.duration_minutes,occurrence.status,occurrence.assigned_cook_id,
    case when result.occurrence_id is null then 'Revalidation has not run. Preview current bookability; automated revalidation remains disabled.'
      when result.route_revision<>revision.revision or result.checked_cook_id is distinct from occurrence.assigned_cook_id
        or result.checked_status is distinct from occurrence.status
        or (result.checked_at at time zone 'Asia/Kolkata')::date<(statement_timestamp() at time zone 'Asia/Kolkata')::date
      then 'Workforce, leave, travel or schedule changed. Revalidation is pending; preview current bookability.'
      else result.reason end,result.checked_at,booking.status
  from public.booking_occurrences occurrence join public.customer_bookings booking on booking.id=occurrence.booking_id
  cross join public.recurring_revalidation_revision revision
  left join public.occurrence_revalidation_results result on result.occurrence_id=occurrence.id
  where booking.status='confirmed' and booking.schedule_type='recurring' and occurrence.status in ('planned','scheduled')
    and (occurrence.service_date+occurrence.start_time) at time zone 'Asia/Kolkata'>statement_timestamp()
    and (result.occurrence_id is null or result.status='exception' or result.route_revision<>revision.revision
      or result.checked_cook_id is distinct from occurrence.assigned_cook_id or result.checked_status is distinct from occurrence.status
      or (result.checked_at at time zone 'Asia/Kolkata')::date<(statement_timestamp() at time zone 'Asia/Kolkata')::date);
$$;

notify pgrst,'reload schema';
commit;
