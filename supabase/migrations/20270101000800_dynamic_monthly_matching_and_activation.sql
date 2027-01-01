begin;

create or replace function public.cook_schedule_within_availability(
  p_cook_id uuid,
  p_schedule_type text,
  p_service_date date,
  p_subscription_start_date date,
  p_weekdays smallint[],
  p_start time,
  p_end time
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  profile public.cook_profiles%rowtype;
begin
  if p_schedule_type = 'one_time' then
    return public.cook_window_contains(p_cook_id,p_service_date,p_start,p_end);
  end if;
  select * into profile
  from public.cook_profiles
  where id=p_cook_id;
  if not found or p_schedule_type <> 'recurring' or p_subscription_start_date is null then
    return false;
  end if;

  if p_weekdays is null then
    if profile.available_weekdays is null
      or cardinality(profile.available_weekdays) < 6
    then
      return false;
    end if;
  elsif not (
    profile.available_weekdays @> p_weekdays
  )
  then
    return false;
  end if;

  if profile.evening_available_from is null
    or profile.evening_available_to is null
    or not (
      (profile.available_from <= p_start and profile.available_to >= p_end)
      or (profile.evening_available_from <= p_start and profile.evening_available_to >= p_end)
    )
  then
    return false;
  end if;

  return not exists (
    select 1
    from public.cook_availability_overrides override
    cross join lateral generate_series(
      greatest(override.valid_from,p_subscription_start_date)::timestamp,
      override.valid_until::timestamp,
      interval '1 day'
    ) day
    where override.cook_id=p_cook_id
      and override.cancelled_at is null
      and extract(isodow from day)::smallint=override.weekday
      and public.leave_matches_schedule(
        day::date,
        p_schedule_type,
        p_service_date,
        p_subscription_start_date,
        p_weekdays
      )
      and not public.cook_window_contains(
        p_cook_id,
        day::date,
        p_start,
        p_end
      )
  );
end;
$$;

revoke all on function public.cook_schedule_within_availability(
  uuid,text,date,date,smallint[],time,time
) from public,anon,authenticated,service_role;

create or replace function public.activate_monthly_package_payment(
  p_entitlement_id uuid,
  p_customer_id uuid,
  p_order_id text,
  p_payment_id text,
  p_key_id text,
  p_amount_paise bigint,
  p_currency text
)
returns text
language plpgsql
security definer
set search_path=''
as $$
declare
  entitlement public.monthly_package_entitlements%rowtype;
  order_row public.monthly_package_test_orders%rowtype;
  booking_id uuid;
  visit record;
  occurrence_id uuid;
  cook public.cook_profiles%rowtype;
  cook_name text;
  first_start time;
  first_duration smallint;
  per_visit integer;
  base_price integer;
begin
  select * into entitlement
  from public.monthly_package_entitlements
  where id=p_entitlement_id and customer_id=p_customer_id
  for update;
  if not found then
    raise exception 'Package entitlement not found';
  end if;

  select * into order_row
  from public.monthly_package_test_orders
  where entitlement_id=p_entitlement_id
    and customer_id=p_customer_id;
  if not found
    or order_row.status<> 'created'
    or order_row.provider_order_id<>p_order_id
    or order_row.amount_paise<>p_amount_paise
    or p_currency<>'INR'
    or order_row.key_id<>p_key_id
  then
    raise exception 'Package payment order is not available';
  end if;

  if entitlement.status in ('active','exhausted','expired','cancelled') then
    return entitlement.status;
  end if;

  select * into cook
  from public.cook_profiles
  where id=entitlement.cook_id;
  cook_name:=coalesce(cook.display_name,'Package cook');
  first_start:=entitlement.start_times[1];
  first_duration:=entitlement.durations[1];
  per_visit:=entitlement.amount_paise/entitlement.total_visits;
  base_price:=round(per_visit::numeric*60/first_duration)::integer;

  for visit in
    select *
    from public.monthly_package_entitlement_visits
    where entitlement_id=entitlement.id
    order by service_date,visit_slot
  loop
    if not exists (
      select 1
      from public.find_available_cooks(
        entitlement.address_id,
        null,
        'one_time',
        visit.service_date,
        null,
        null,
        visit.start_time,
        visit.end_time
      ) candidate
      where candidate.id=entitlement.cook_id
    )
    then
      raise exception 'Selected cook is unavailable for a package occurrence';
    end if;
  end loop;

  insert into public.customer_bookings(
    customer_id,address_id,cook_id,cook_name,cuisine,party_size,
    schedule_type,recurrence_frequency,subscription_start_date,weekdays,
    start_time,end_time,assignment_mode,selected_items,status
  ) values(
    entitlement.customer_id,
    entitlement.address_id,
    entitlement.cook_id,
    cook_name,
    'Other',
    entitlement.party_size,
    'recurring',
    'monthly',
    entitlement.start_date,
    null,
    first_start,
    (first_start+make_interval(mins=>first_duration))::time,
    entitlement.assignment_mode,
    entitlement.selected_items,
    'confirmed'
  ) returning id into booking_id;

  insert into public.booking_quotes(
    booking_id,customer_id,request_id,request_details,currency,frequency,
    selected_items,service_duration_minutes,pricing_key,pricing_updated_at,
    base_price,per_visit_price,visit_count,total
  ) values(
    booking_id,
    entitlement.customer_id,
    entitlement.request_id,
    entitlement.quote_snapshot,
    'INR',
    case entitlement.frequency
      when 'monthly_once' then 'monthly_once'
      else 'monthly_twice'
    end,
    entitlement.selected_items,
    first_duration,
    'monthly_package',
    clock_timestamp(),
    base_price,
    per_visit,
    entitlement.total_visits,
    per_visit*entitlement.total_visits
  );

  for visit in
    select *
    from public.monthly_package_entitlement_visits
    where entitlement_id=entitlement.id
    order by service_date,visit_slot
  loop
    insert into public.booking_occurrences(
      booking_id,
      service_date,
      start_time,
      end_time,
      status,
      assigned_cook_id
    ) values(
      booking_id,
      visit.service_date,
      visit.start_time,
      visit.end_time,
      'scheduled',
      entitlement.cook_id
    ) returning id into occurrence_id;

    update public.monthly_package_entitlement_visits
    set booking_id=booking_id,
        occurrence_id=occurrence_id,
        status='scheduled',
        updated_at=clock_timestamp()
    where id=visit.id;
  end loop;

  insert into public.monthly_package_test_verified_payments(
    provider_payment_id,
    entitlement_id,
    customer_id,
    provider_order_id,
    amount_paise,
    currency
  ) values(
    p_payment_id,
    entitlement.id,
    entitlement.customer_id,
    p_order_id,
    p_amount_paise,
    p_currency
  )
  on conflict do nothing;

  update public.monthly_package_entitlements
  set booking_id=booking_id,
      status='active',
      payment_status='verified',
      payment_reference=p_payment_id,
      activated_at=clock_timestamp(),
      updated_at=clock_timestamp()
  where id=entitlement.id;

  insert into public.monthly_package_entitlement_audit(
    entitlement_id,
    actor_id,
    action,
    details
  ) values(
    entitlement.id,
    entitlement.customer_id,
    'payment_verified_and_activated',
    jsonb_build_object(
      'provider_order_id',p_order_id,
      'provider_payment_id',p_payment_id,
      'amount_paise',p_amount_paise,
      'booking_id',booking_id
    )
  );

  return 'active';
end;
$$;

revoke all on function public.activate_monthly_package_payment(
  uuid,uuid,text,text,text,bigint,text
) from public,anon,authenticated,service_role;
grant execute on function public.activate_monthly_package_payment(
  uuid,uuid,text,text,text,bigint,text
) to service_role;

commit;
