begin;

drop function if exists public.create_monthly_package_entitlement(
  uuid,uuid,uuid,text,text,date,smallint,time[],smallint[],smallint,jsonb
);

create function public.create_monthly_package_entitlement(
  p_request_id uuid,
  p_customer_id uuid,
  p_address_id uuid,
  p_cook_id uuid,
  p_assignment_mode text,
  p_frequency text,
  p_start_date date,
  p_weekly_off smallint,
  p_start_times time[],
  p_durations smallint[],
  p_party_size smallint,
  p_selected_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  customer uuid := p_customer_id;
  address public.customer_addresses%rowtype;
  cook public.cook_profiles%rowtype;
  setting public.monthly_package_pricing%rowtype;
  preview record;
  occurrences jsonb;
  entitlement public.monthly_package_entitlements%rowtype;
  visit record;
begin
  if current_user not in ('service_role','postgres','supabase_admin') then
    raise exception 'Authenticated package identity is server-only';
  end if;
  if customer is null
    or p_request_id is null
    or p_address_id is null
    or p_cook_id is null
    or p_assignment_mode not in ('choose','auto')
    or p_frequency not in ('monthly_once','monthly_twice')
    or p_party_size not between 1 and 8
    or jsonb_typeof(p_selected_items) is distinct from 'array'
  then
    raise exception 'Invalid monthly package request';
  end if;

  select * into address
  from public.customer_addresses
  where id=p_address_id and user_id=customer;
  if not found then
    raise exception 'Address not found';
  end if;

  select * into cook
  from public.cook_profiles
  where id=p_cook_id and is_active;
  if not found then
    raise exception 'Selected cook is unavailable';
  end if;

  select * into setting
  from public.monthly_package_pricing
  where frequency=p_frequency and enabled;
  if not found then
    raise exception 'Package is unavailable';
  end if;

  select * into strict preview
  from public.preview_monthly_package(
    p_start_date,p_frequency,p_weekly_off
  );
  if not preview.schedule_supported then
    raise exception 'Package schedule is not supported';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'service_date',visit.service_date,
        'visit_slot',visit.visit_slot,
        'start_time',visit.start_time,
        'end_time',visit.end_time,
        'duration_minutes',visit.duration_minutes
      ) order by visit.service_date,visit.visit_slot
    ),
    '[]'::jsonb
  ) into occurrences
  from public.preview_monthly_package_occurrences(
    p_start_date,
    p_frequency,
    p_weekly_off,
    p_start_times,
    p_durations
  ) visit;

  insert into public.monthly_package_entitlements(
    customer_id,address_id,cook_id,frequency,start_date,expiry_date,
    weekly_off,start_times,durations,selected_items,party_size,
    assignment_mode,amount_paise,currency,pricing_version,
    quote_snapshot,request_id,total_visits
  ) values(
    customer,p_address_id,p_cook_id,p_frequency,p_start_date,preview.expiry_date,
    p_weekly_off,p_start_times,p_durations,p_selected_items,p_party_size,
    p_assignment_mode,setting.price_paise,'INR',setting.version,
    jsonb_build_object(
      'frequency',p_frequency,
      'price_paise',setting.price_paise,
      'pricing_version',setting.version,
      'visit_count',setting.visit_count,
      'start_date',p_start_date,
      'expiry_date',preview.expiry_date,
      'weekly_off',p_weekly_off,
      'start_times',p_start_times,
      'durations',p_durations,
      'occurrences',occurrences
    ),
    p_request_id,setting.visit_count
  ) on conflict (request_id) do nothing
  returning * into entitlement;

  if not found then
    select * into entitlement
    from public.monthly_package_entitlements
    where customer_id=customer and request_id=p_request_id;
  end if;

  for visit in
    select *
    from jsonb_to_recordset(occurrences) as v(
      service_date date,
      visit_slot integer,
      start_time time,
      end_time time,
      duration_minutes integer
    )
  loop
    insert into public.monthly_package_entitlement_visits(
      entitlement_id,service_date,visit_slot,start_time,end_time,duration_minutes,status
    ) values(
      entitlement.id,
      visit.service_date,
      visit.visit_slot,
      visit.start_time,
      visit.end_time,
      visit.duration_minutes,
      'scheduled'
    )
    on conflict (entitlement_id,service_date,visit_slot) do nothing;
  end loop;

  insert into public.monthly_package_entitlement_audit(
    entitlement_id,actor_id,action,details
  ) values(
    entitlement.id,
    customer,
    'pending_payment',
    jsonb_build_object(
      'amount_paise',entitlement.amount_paise,
      'total_visits',entitlement.total_visits,
      'quote',entitlement.quote_snapshot
    )
  );

  return jsonb_build_object(
    'entitlement_id',entitlement.id,
    'request_id',entitlement.request_id,
    'amount_paise',entitlement.amount_paise,
    'currency',entitlement.currency,
    'visit_count',entitlement.total_visits,
    'start_date',entitlement.start_date,
    'expiry_date',entitlement.expiry_date,
    'occurrences',occurrences
  );
end;
$$;

revoke all on function public.create_monthly_package_entitlement(
  uuid,uuid,uuid,uuid,text,text,date,smallint,time[],smallint[],smallint,jsonb
) from public,anon,authenticated,service_role;
grant execute on function public.create_monthly_package_entitlement(
  uuid,uuid,uuid,uuid,text,text,date,smallint,time[],smallint[],smallint,jsonb
) to service_role;

commit;
