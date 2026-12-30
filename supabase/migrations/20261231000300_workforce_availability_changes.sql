begin;

create function public.validate_availability_override(
  p_cook_id uuid, p_replace_id uuid, p_proposed jsonb
)
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  proposed public.cook_availability_overrides%rowtype;
begin
  if p_cook_id is null or not exists (select 1 from public.cook_profiles where id = p_cook_id)
    or (p_replace_id is null and p_proposed is null)
  then raise exception 'Choose a cook and availability change'; end if;
  if p_replace_id is not null and not exists (
    select 1 from public.cook_availability_overrides
    where id = p_replace_id and cook_id = p_cook_id and cancelled_at is null
      and valid_until >= (statement_timestamp() at time zone 'Asia/Kolkata')::date
  ) then raise exception 'The dated availability has changed; refresh and retry'; end if;
  if p_proposed is null then return; end if;
  select * into proposed from jsonb_populate_record(null::public.cook_availability_overrides, p_proposed);
  if proposed.valid_from is null or proposed.valid_until is null
    or not isfinite(proposed.valid_from) or not isfinite(proposed.valid_until)
    or proposed.valid_from < (statement_timestamp() at time zone 'Asia/Kolkata')::date
    or proposed.valid_from > proposed.valid_until
    or proposed.weekday is null or proposed.weekday not between 1 and 7 or proposed.is_day_off is null
  then raise exception 'Choose valid future dates and a weekday'; end if;
  if proposed.valid_from + ((proposed.weekday - extract(isodow from proposed.valid_from)::integer + 7) % 7)
      > proposed.valid_until
  then raise exception 'The selected weekday does not occur in this date range'; end if;
  if proposed.is_day_off then
    if proposed.morning_from is not null or proposed.morning_to is not null
      or proposed.evening_from is not null or proposed.evening_to is not null
    then raise exception 'A day off cannot contain working windows'; end if;
  elsif proposed.morning_from is null or proposed.morning_to is null
    or proposed.evening_from is null or proposed.evening_to is null
    or proposed.morning_from < time '06:00' or proposed.morning_to > time '16:00'
    or proposed.morning_from >= proposed.morning_to
    or proposed.evening_from < time '16:00' or proposed.evening_to > time '21:00'
    or proposed.evening_from >= proposed.evening_to
    or (proposed.morning_to - proposed.morning_from)
      + (proposed.evening_to - proposed.evening_from) > interval '8 hours'
  then raise exception 'Choose morning and evening windows totaling at most 8 hours'; end if;
  if exists (
    select 1 from public.cook_availability_overrides existing
    where existing.cook_id = p_cook_id and existing.cancelled_at is null
      and existing.id is distinct from p_replace_id and existing.weekday = proposed.weekday
      and daterange(existing.valid_from, existing.valid_until, '[]')
        && daterange(proposed.valid_from, proposed.valid_until, '[]')
  ) then raise exception 'Dated availability overlaps an existing override for this weekday'; end if;
end;
$$;
revoke all on function public.validate_availability_override(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function public.availability_change_conflicts(
  p_cook_id uuid, p_proposed jsonb, p_replace_id uuid default null, p_base jsonb default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  previous public.cook_availability_overrides%rowtype;
  first_day date;
  last_day date;
  conflicts jsonb;
begin
  select * into previous from public.cook_availability_overrides where id = p_replace_id;
  first_day := greatest((statement_timestamp() at time zone 'Asia/Kolkata')::date,
    least(previous.valid_from, (p_proposed->>'valid_from')::date));
  last_day := greatest(previous.valid_until, (p_proposed->>'valid_until')::date);
  with dates as (
    select day::date as day from generate_series(first_day::timestamp, last_day::timestamp, interval '1 day') day
    where p_base is null and (
      extract(isodow from day)::smallint = previous.weekday
      or extract(isodow from day)::smallint = (p_proposed->>'weekday')::smallint
    )
    union
    select day from public.workforce_request_dates(p_cook_id, 'recurring', null,
      (statement_timestamp() at time zone 'Asia/Kolkata')::date,
      array[1,2,3,4,5,6,7]::smallint[]) day where p_base is not null
  ), affected as (
    select visit.*, booking.schedule_type, cook.display_name,
      case
        when p_base is not null and not (p_base->'service_postal_codes') @> to_jsonb(address.postal_code)
          then 'The booking PIN would no longer be covered'
        when not public.cook_window_contains(p_cook_id, dates.day,
          (visit.starts_at at time zone 'Asia/Kolkata')::time,
          (visit.ends_at at time zone 'Asia/Kolkata')::time, p_base, p_replace_id, p_proposed)
          then 'The confirmed visit would be outside working windows or on a day off'
        when not (capacity.value->>'workload_known')::boolean
          then 'Existing travel is unknown; operational capacity cannot be verified'
        else 'Cooking, travel and buffers would exceed the available daily capacity'
      end as reason,
      dates.day as affected_date
    from dates
    cross join lateral public.workforce_day_visits(dates.day, p_cook_id) visit
    join public.customer_bookings booking on booking.id = visit.booking_id and booking.status = 'confirmed'
    join public.customer_addresses address on address.id = visit.address_id
    join public.cook_profiles cook on cook.id = p_cook_id
    cross join lateral (
      select public.cook_day_capacity(p_cook_id, dates.day, null, null, null, null, null,
        p_base, p_replace_id, p_proposed) as value
    ) capacity
    where not public.cook_window_contains(p_cook_id, dates.day,
        (visit.starts_at at time zone 'Asia/Kolkata')::time,
        (visit.ends_at at time zone 'Asia/Kolkata')::time, p_base, p_replace_id, p_proposed)
      or not (capacity.value->>'within_capacity')::boolean
      or (p_base is not null and not (p_base->'service_postal_codes') @> to_jsonb(address.postal_code))
  ), reported as (
    select distinct on (booking_id, occurrence_id,
      case when p_base is null or schedule_type = 'one_time' or occurrence_id is not null then affected_date end,
      case when p_base is not null and schedule_type = 'recurring' and occurrence_id is null
        then extract(isodow from affected_date) end)
      * from affected
    order by booking_id, occurrence_id,
      case when p_base is null or schedule_type = 'one_time' or occurrence_id is not null then affected_date end,
      case when p_base is not null and schedule_type = 'recurring' and occurrence_id is null
        then extract(isodow from affected_date) end, affected_date, starts_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'cook_id', p_cook_id, 'cook_name', display_name, 'booking_id', booking_id,
    'occurrence_id', occurrence_id, 'date', affected_date,
    'start', to_char(starts_at at time zone 'Asia/Kolkata', 'HH24:MI'),
    'end', to_char(ends_at at time zone 'Asia/Kolkata', 'HH24:MI'),
    'recurring_series', p_base is not null and schedule_type = 'recurring' and occurrence_id is null,
    'reason', reason
  ) order by affected_date, starts_at, booking_id), '[]'::jsonb) into conflicts from reported;
  return conflicts;
end;
$$;
revoke all on function public.availability_change_conflicts(uuid, jsonb, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function public.preview_cook_availability_override(
  p_cook_id uuid, p_replace_id uuid, p_proposed jsonb
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.validate_availability_override(p_cook_id, p_replace_id, p_proposed);
  return public.availability_change_conflicts(p_cook_id, p_proposed, p_replace_id);
end;
$$;
revoke all on function public.preview_cook_availability_override(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_cook_availability_override(uuid, uuid, jsonb) to service_role;

create function public.save_cook_availability_override(
  p_cook_id uuid, p_actor_id uuid, p_replace_id uuid, p_proposed jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  conflicts jsonb;
  previous public.cook_availability_overrides%rowtype;
  proposed public.cook_availability_overrides%rowtype;
  new_id uuid;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Availability changes require read committed isolation';
  end if;
  if p_actor_id is null or not exists (select 1 from auth.users where id = p_actor_id) then
    raise exception 'A verified administrator is required';
  end if;
  perform 1 from public.cook_profiles where id = p_cook_id for update;
  if not found then raise exception 'Cook profile not found'; end if;
  perform public.validate_availability_override(p_cook_id, p_replace_id, p_proposed);
  conflicts := public.availability_change_conflicts(p_cook_id, p_proposed, p_replace_id);
  if jsonb_array_length(conflicts) > 0 then
    insert into public.cook_availability_change_events(cook_id, actor_id, outcome, proposed_change, conflicts)
      values (p_cook_id, p_actor_id, 'rejected',
        jsonb_build_object('replace_id', p_replace_id, 'override', p_proposed), conflicts);
    return jsonb_build_object('saved', false, 'conflicts', conflicts);
  end if;
  if p_replace_id is not null then
    select * into previous from public.cook_availability_overrides where id = p_replace_id for update;
    if previous.valid_from < (statement_timestamp() at time zone 'Asia/Kolkata')::date then
      update public.cook_availability_overrides
        set valid_until = (statement_timestamp() at time zone 'Asia/Kolkata')::date - 1
        where id = p_replace_id;
    else
      update public.cook_availability_overrides set cancelled_at = clock_timestamp() where id = p_replace_id;
    end if;
  end if;
  if p_proposed is not null then
    select * into proposed from jsonb_populate_record(null::public.cook_availability_overrides, p_proposed);
    insert into public.cook_availability_overrides(
      cook_id, valid_from, valid_until, weekday, is_day_off,
      morning_from, morning_to, evening_from, evening_to, created_by
    ) values (
      p_cook_id, proposed.valid_from, proposed.valid_until, proposed.weekday, proposed.is_day_off,
      proposed.morning_from, proposed.morning_to, proposed.evening_from, proposed.evening_to, p_actor_id
    ) returning id into new_id;
  end if;
  insert into public.cook_availability_change_events(cook_id, actor_id, outcome, proposed_change)
    values (p_cook_id, p_actor_id, 'saved', jsonb_build_object(
      'replace_id', p_replace_id, 'previous', case when previous.id is null then null else to_jsonb(previous) end,
      'override', p_proposed, 'new_id', new_id));
  return jsonb_build_object('saved', true, 'conflicts', '[]'::jsonb, 'id', new_id);
end;
$$;
revoke all on function public.save_cook_availability_override(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_cook_availability_override(uuid, uuid, uuid, jsonb) to service_role;

create function public.guard_weekly_availability_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  conflicts jsonb;
begin
  if (new.available_weekdays, new.available_from, new.available_to,
      new.evening_available_from, new.evening_available_to, new.service_postal_codes)
    is not distinct from
    (old.available_weekdays, old.available_from, old.available_to,
      old.evening_available_from, old.evening_available_to, old.service_postal_codes)
  then return new; end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Availability changes require read committed isolation';
  end if;
  conflicts := public.availability_change_conflicts(new.id, null, null, to_jsonb(new));
  if jsonb_array_length(conflicts) > 0 then
    raise sqlstate 'P2001' using message = 'Availability conflicts with confirmed visits', detail = conflicts::text;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_weekly_availability_change()
  from public, anon, authenticated, service_role;
create trigger guard_weekly_availability_change
before update of available_weekdays, available_from, available_to,
  evening_available_from, evening_available_to, service_postal_codes
on public.cook_profiles for each row execute function public.guard_weekly_availability_change();

create function public.update_cook_workforce_availability(
  p_service_postal_codes text[], p_available_weekdays smallint[],
  p_available_from time, p_available_to time, p_evening_from time, p_evening_to time
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  conflicts_text text;
  conflicts jsonb := '[]'::jsonb;
  proposed jsonb := jsonb_build_object(
    'kind', 'weekly', 'service_postal_codes', p_service_postal_codes, 'available_weekdays', p_available_weekdays,
    'available_from', p_available_from, 'available_to', p_available_to,
    'evening_available_from', p_evening_from, 'evening_available_to', p_evening_to);
begin
  begin
    perform public.update_cook_availability(p_service_postal_codes, p_available_weekdays,
      p_available_from, p_available_to, p_evening_from, p_evening_to);
  exception when sqlstate 'P2001' then
    get stacked diagnostics conflicts_text = pg_exception_detail;
    conflicts := conflicts_text::jsonb;
  end;
  insert into public.cook_availability_change_events(cook_id, actor_id, outcome, proposed_change, conflicts)
    values (auth.uid(), auth.uid(),
      case when jsonb_array_length(conflicts) = 0 then 'saved' else 'rejected' end, proposed, conflicts);
  return jsonb_build_object('saved', jsonb_array_length(conflicts) = 0, 'conflicts', conflicts);
end;
$$;
revoke all on function public.update_cook_workforce_availability(text[], smallint[], time, time, time, time)
  from public, anon, authenticated, service_role;
grant execute on function public.update_cook_workforce_availability(text[], smallint[], time, time, time, time) to authenticated;

notify pgrst, 'reload schema';
commit;
