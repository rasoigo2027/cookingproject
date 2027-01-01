begin;

delete from public.platform_settings
where key = 'automatic_weekly_off_day';

drop function if exists public.get_automatic_weekly_off_day();

create or replace function public.get_dynamic_weekly_off_day(
  p_address_id uuid,
  p_start_date date
)
returns smallint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  address public.customer_addresses%rowtype;
  candidate record;
begin
  if p_address_id is null or p_start_date is null then
    raise exception 'Choose a valid address and start date';
  end if;
  select * into address
  from public.customer_addresses
  where id = p_address_id;
  if not found then
    raise exception 'Address not found';
  end if;

  select weekday
  into candidate
  from (
    select
      weekday.value::smallint as weekday,
      count(cook.id) filter (
        where cook.available_weekdays @> array[weekday.value::smallint]
      )::integer as available_cooks,
      count(overrides.cook_id)::integer as override_count
    from generate_series(1,7) weekday(value)
    left join public.cook_profiles cook
      on cook.is_active
      and cook.service_postal_codes @> array[address.postal_code]
      and exists (
        select 1
        from public.cook_service_areas coverage
        where coverage.cook_id = cook.id
          and coverage.service_area_id = address.service_area_id
      )
    left join public.cook_availability_overrides overrides
      on overrides.cook_id = cook.id
      and overrides.cancelled_at is null
      and overrides.weekday = weekday.value::smallint
      and overrides.valid_from <= p_start_date
      and overrides.valid_until >= p_start_date
    group by weekday.value
  ) workload
  order by override_count desc, available_cooks asc, weekday asc
  limit 1;

  if candidate is null then
    return null;
  end if;
  return candidate.weekday;
end;
$$;

revoke all on function public.get_dynamic_weekly_off_day(uuid,date)
  from public, anon, authenticated, service_role;
grant execute on function public.get_dynamic_weekly_off_day(uuid,date)
  to authenticated, service_role;

create or replace function public.preview_dynamic_monthly_package(
  p_address_id uuid,
  p_cook_id uuid,
  p_start_date date,
  p_frequency text,
  p_start_times time[],
  p_durations smallint[]
)
returns table (
  activation_date date,
  expiry_date date,
  duration_days integer,
  visit_count integer,
  price_paise integer,
  pricing_version integer,
  weekly_off_dates date[],
  schedule_supported boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  weekly_off smallint;
  activation date;
  expiry date;
  duration integer;
  visit_count integer;
  price integer;
  pricing_version integer;
  off_dates date[];
  supported boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  weekly_off := public.get_dynamic_weekly_off_day(p_address_id,p_start_date);
  if weekly_off is null then
    raise exception 'No dynamic weekly-off policy could be determined';
  end if;
  select activation_date,expiry_date,duration_days,package_visit_count,package_price,
    package_pricing_version,package_off_dates,package_supported
  into activation,expiry,duration,visit_count,price,pricing_version,off_dates,supported
  from (
    select
      preview.activation_date,
      preview.expiry_date,
      preview.duration_days,
      preview.visit_count as package_visit_count,
      preview.price_paise as package_price,
      preview.pricing_version as package_pricing_version,
      preview.weekly_off_dates as package_off_dates,
      preview.schedule_supported as package_supported
    from public.preview_monthly_package(p_start_date,p_frequency,weekly_off) preview
  ) preview_values;
  if not supported then
    return query select activation,expiry,duration,
      visit_count,price,pricing_version,off_dates,false;
    return;
  end if;

  return query
  select activation,expiry,duration,
    visit_count,price,pricing_version,off_dates,true;
end;
$$;

revoke all on function public.preview_dynamic_monthly_package(
  uuid,uuid,date,text,time[],smallint[]
) from public, anon, authenticated, service_role;
grant execute on function public.preview_dynamic_monthly_package(
  uuid,uuid,date,text,time[],smallint[]
) to authenticated;

create table public.booking_assignment_offers (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.customer_bookings(id) on delete restrict,
  occurrence_id uuid not null references public.booking_occurrences(id) on delete restrict,
  offered_cook_id uuid not null references public.cook_profiles(id) on delete restrict,
  offered_by uuid not null references auth.users(id) on delete restrict,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  status text not null default 'offered'
    check (status in ('offered','accepted','expired','declined','superseded')),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_cook_id uuid references public.cook_profiles(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (occurrence_id, offered_cook_id)
);

alter table public.booking_assignment_offers enable row level security;
revoke all on public.booking_assignment_offers
  from public, anon, authenticated, service_role;
grant select on public.booking_assignment_offers to authenticated, service_role;

create policy "Customers view offers for their bookings"
on public.booking_assignment_offers for select to authenticated
using (
  exists (
    select 1
    from public.customer_bookings booking
    where booking.id = booking_assignment_offers.booking_id
      and booking.customer_id = (select auth.uid())
  )
);

create function public.offer_booking_assignment_alternate(
  p_booking_id uuid,
  p_occurrence_id uuid,
  p_offered_cook_id uuid,
  p_admin_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  offer_id uuid;
  occurrence public.booking_occurrences%rowtype;
begin
  if p_admin_id is null
    or p_reason is null
    or char_length(btrim(p_reason)) not between 1 and 500
  then
    raise exception 'An admin actor and reason are required';
  end if;
  select * into occurrence
  from public.booking_occurrences
  where id = p_occurrence_id
    and booking_id = p_booking_id
    and status in ('planned','scheduled');
  if not found then
    raise exception 'Occurrence not found or unavailable';
  end if;
  insert into public.booking_assignment_offers(
    booking_id,occurrence_id,offered_cook_id,offered_by,reason,expires_at
  ) values(
    p_booking_id,p_occurrence_id,p_offered_cook_id,p_admin_id,btrim(p_reason),
    clock_timestamp() + interval '24 hours'
  )
  on conflict (occurrence_id,offered_cook_id)
  do update set
    status='offered',
    reason=excluded.reason,
    offered_by=excluded.offered_by,
    expires_at=excluded.expires_at,
    updated_at=clock_timestamp()
  returning id into offer_id;
  return offer_id;
end;
$$;

revoke all on function public.offer_booking_assignment_alternate(uuid,uuid,uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.offer_booking_assignment_alternate(uuid,uuid,uuid,uuid,text)
  to service_role;

create function public.accept_booking_assignment_alternate(
  p_booking_id uuid,
  p_occurrence_id uuid,
  p_offered_cook_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  offer public.booking_assignment_offers%rowtype;
  booking public.customer_bookings%rowtype;
  occurrence public.booking_occurrences%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  select * into offer
  from public.booking_assignment_offers
  where booking_id = p_booking_id
    and occurrence_id = p_occurrence_id
    and offered_cook_id = p_offered_cook_id
    and status = 'offered'
    and expires_at > clock_timestamp()
  for update;
  if not found then
    return false;
  end if;
  select * into booking
  from public.customer_bookings
  where id = p_booking_id
    and customer_id = auth.uid()
  for update;
  if not found then
    raise exception 'Booking not found';
  end if;
  select * into occurrence
  from public.booking_occurrences
  where id = p_occurrence_id
    and booking_id = p_booking_id
    and status in ('planned','scheduled')
  for update;
  if not found then
    raise exception 'Occurrence not found';
  end if;

  perform 1
  from public.find_available_cooks_for_occurrence(p_booking_id,p_occurrence_id) candidate
  where candidate.id = p_offered_cook_id;
  if not found then
    update public.booking_assignment_offers
    set status='expired',updated_at=clock_timestamp()
    where id=offer.id;
    return false;
  end if;

  perform public.reassign_assigned_booking_occurrence(
    p_booking_id,p_occurrence_id,occurrence.service_date,
    occurrence.assigned_cook_id,p_offered_cook_id,auth.uid(),
    'Customer accepted an offered alternate cook'
  );
  update public.booking_assignment_offers
  set status='accepted',
      accepted_at=clock_timestamp(),
      accepted_cook_id=p_offered_cook_id,
      updated_at=clock_timestamp()
  where id=offer.id;
  return true;
end;
$$;

revoke all on function public.accept_booking_assignment_alternate(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.accept_booking_assignment_alternate(uuid,uuid,uuid)
  to authenticated;

commit;
