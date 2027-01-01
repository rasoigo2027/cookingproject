begin;

create table public.monthly_package_entitlements (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users(id) on delete restrict,
  address_id uuid not null references public.customer_addresses(id) on delete restrict,
  cook_id uuid not null references public.cook_profiles(id) on delete restrict,
  booking_id uuid references public.customer_bookings(id) on delete restrict,
  frequency text not null check (frequency in ('monthly_once','monthly_twice')),
  start_date date not null check (isfinite(start_date)),
  expiry_date date not null check (isfinite(expiry_date)),
  weekly_off smallint not null check (weekly_off between 1 and 7),
  start_times time[] not null,
  durations smallint[] not null,
  selected_items jsonb not null check (jsonb_typeof(selected_items)='array'),
  party_size smallint not null check (party_size between 1 and 8),
  assignment_mode text not null check (assignment_mode in ('choose','auto')),
  amount_paise bigint not null check (amount_paise between 100 and 9007199254740991),
  currency text not null default 'INR' check (currency='INR'),
  pricing_version integer not null check (pricing_version>0),
  quote_snapshot jsonb not null,
  request_id uuid not null unique,
  total_visits integer not null check (total_visits in (26,52)),
  used_visits integer not null default 0 check (used_visits>=0),
  remaining_visits integer generated always as (total_visits-used_visits) stored,
  status text not null default 'pending_payment'
    check (status in ('pending_payment','active','exhausted','expired','cancelled','review_required')),
  payment_status text not null default 'pending'
    check (payment_status in ('pending','verified','failed','review_required')),
  payment_reference text,
  activated_at timestamptz,
  expired_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (expiry_date>=start_date),
  check (used_visits<=total_visits)
);

create table public.monthly_package_entitlement_visits (
  id uuid primary key default gen_random_uuid(),
  entitlement_id uuid not null references public.monthly_package_entitlements(id) on delete restrict,
  booking_id uuid references public.customer_bookings(id) on delete restrict,
  occurrence_id uuid references public.booking_occurrences(id) on delete restrict,
  service_date date not null,
  visit_slot integer not null check (visit_slot in (1,2)),
  start_time time not null,
  end_time time not null,
  duration_minutes integer not null check (duration_minutes>0),
  status text not null default 'scheduled'
    check (status in ('scheduled','completed','cancelled','restored','expired','review_required')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (entitlement_id,service_date,visit_slot)
);

create table public.monthly_package_entitlement_audit (
  id bigint generated always as identity primary key,
  entitlement_id uuid not null references public.monthly_package_entitlements(id) on delete restrict,
  visit_id uuid references public.monthly_package_entitlement_visits(id) on delete restrict,
  actor_id uuid references auth.users(id) on delete restrict,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create table public.monthly_package_test_orders (
  entitlement_id uuid primary key references public.monthly_package_entitlements(id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  amount_paise bigint not null,
  currency text not null check (currency='INR'),
  key_id text not null,
  receipt text not null unique,
  claim_id uuid not null unique default gen_random_uuid(),
  status text not null default 'creating' check (status in ('creating','created','unknown')),
  provider_order_id text unique,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create table public.monthly_package_test_verified_payments (
  provider_payment_id text primary key,
  entitlement_id uuid not null references public.monthly_package_entitlements(id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  provider_order_id text not null,
  amount_paise bigint not null,
  currency text not null,
  verified_at timestamptz not null default clock_timestamp(),
  unique (entitlement_id,provider_order_id,provider_payment_id)
);

alter table public.monthly_package_entitlements enable row level security;
alter table public.monthly_package_entitlement_visits enable row level security;
alter table public.monthly_package_entitlement_audit enable row level security;
alter table public.monthly_package_test_orders enable row level security;
alter table public.monthly_package_test_verified_payments enable row level security;

revoke all on public.monthly_package_entitlements,
  public.monthly_package_entitlement_visits,
  public.monthly_package_entitlement_audit,
  public.monthly_package_test_orders,
  public.monthly_package_test_verified_payments
  from public,anon,authenticated,service_role;

grant select on public.monthly_package_entitlements,
  public.monthly_package_entitlement_visits
  to authenticated,service_role;

create policy "Customers can view their package entitlements"
on public.monthly_package_entitlements for select to authenticated
using (customer_id=(select auth.uid()));

create policy "Customers can view their package visits"
on public.monthly_package_entitlement_visits for select to authenticated
using (exists(select 1 from public.monthly_package_entitlements entitlement
  where entitlement.id=entitlement_id and entitlement.customer_id=(select auth.uid())));

create function public.create_monthly_package_entitlement(
  p_request_id uuid,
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
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  customer uuid := auth.uid();
  address public.customer_addresses%rowtype;
  cook public.cook_profiles%rowtype;
  setting public.monthly_package_pricing%rowtype;
  preview record;
  occurrences jsonb;
  entitlement public.monthly_package_entitlements%rowtype;
  visit record;
begin
  if customer is null then raise exception 'Authentication required'; end if;
  if p_request_id is null or p_address_id is null or p_cook_id is null
    or p_assignment_mode not in ('choose','auto') or p_frequency not in ('monthly_once','monthly_twice')
    or p_party_size not between 1 and 8 or jsonb_typeof(p_selected_items) is distinct from 'array'
  then raise exception 'Invalid monthly package request'; end if;
  select * into address from public.customer_addresses
    where id=p_address_id and user_id=customer;
  if not found then raise exception 'Address not found'; end if;
  select * into cook from public.cook_profiles where id=p_cook_id and is_active;
  if not found then raise exception 'Selected cook is unavailable'; end if;
  select * into setting from public.monthly_package_pricing
    where frequency=p_frequency and enabled;
  if not found then raise exception 'Package is unavailable'; end if;
  select * into strict preview from public.preview_monthly_package(
    p_start_date,p_frequency,p_weekly_off);
  if not preview.schedule_supported then raise exception 'Package schedule is not supported'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'service_date',visit.service_date,'visit_slot',visit.visit_slot,
      'start_time',visit.start_time,'end_time',visit.end_time,
      'duration_minutes',visit.duration_minutes) order by visit.service_date,visit.visit_slot),'[]')
  into occurrences
  from public.preview_monthly_package_occurrences(
    p_start_date,p_frequency,p_weekly_off,p_start_times,p_durations) visit;

  insert into public.monthly_package_entitlements(
    customer_id,address_id,cook_id,frequency,start_date,expiry_date,weekly_off,
    start_times,durations,selected_items,party_size,assignment_mode,
    amount_paise,currency,pricing_version,quote_snapshot,request_id,
    total_visits
  ) values (
    customer,p_address_id,p_cook_id,p_frequency,p_start_date,preview.expiry_date,p_weekly_off,
    p_start_times,p_durations,p_selected_items,p_party_size,p_assignment_mode,
    setting.price_paise,'INR',setting.version,
    jsonb_build_object(
      'frequency',p_frequency,'price_paise',setting.price_paise,
      'pricing_version',setting.version,'visit_count',setting.visit_count,
      'start_date',p_start_date,'expiry_date',preview.expiry_date,
      'weekly_off',p_weekly_off,'start_times',p_start_times,'durations',p_durations,
      'occurrences',occurrences),
    p_request_id,setting.visit_count
  ) on conflict (request_id) do nothing
  returning * into entitlement;
  if not found then
    select * into entitlement from public.monthly_package_entitlements
      where customer_id=customer and request_id=p_request_id;
  end if;
  for visit in select * from jsonb_to_recordset(occurrences) as v(
    service_date date,visit_slot integer,start_time time,end_time time,duration_minutes integer)
  loop
    insert into public.monthly_package_entitlement_visits(
      entitlement_id,service_date,visit_slot,start_time,end_time,duration_minutes,status
    ) values(entitlement.id,visit.service_date,visit.visit_slot,visit.start_time,visit.end_time,
      visit.duration_minutes,'scheduled')
    on conflict (entitlement_id,service_date,visit_slot) do nothing;
  end loop;
  insert into public.monthly_package_entitlement_audit(
    entitlement_id,actor_id,action,details
  ) values(entitlement.id,customer,'pending_payment',
    jsonb_build_object('amount_paise',entitlement.amount_paise,
      'total_visits',entitlement.total_visits,'quote',entitlement.quote_snapshot));
  return jsonb_build_object(
    'entitlement_id',entitlement.id,'request_id',entitlement.request_id,
    'amount_paise',entitlement.amount_paise,'currency',entitlement.currency,
    'visit_count',entitlement.total_visits,'start_date',entitlement.start_date,
    'expiry_date',entitlement.expiry_date,'occurrences',occurrences);
end;
$$;

revoke all on function public.create_monthly_package_entitlement(
  uuid,uuid,uuid,text,text,date,smallint,time[],smallint[],smallint,jsonb
) from public,anon,authenticated,service_role;
grant execute on function public.create_monthly_package_entitlement(
  uuid,uuid,uuid,text,text,date,smallint,time[],smallint[],smallint,jsonb
) to service_role;

create function public.reserve_monthly_package_order(
  p_entitlement_id uuid,p_customer_id uuid,p_key_id text
) returns table(outcome text,amount_paise bigint,currency text,receipt text,claim_id uuid,provider_order_id text)
language plpgsql security definer set search_path=''
as $$
declare entitlement public.monthly_package_entitlements%rowtype; existing public.monthly_package_test_orders%rowtype;
begin
  select * into entitlement from public.monthly_package_entitlements
    where id=p_entitlement_id and customer_id=p_customer_id for update;
  if not found or entitlement.status<> 'pending_payment' then
    raise exception 'Package purchase is not available';
  end if;
  if p_key_id !~ '^rzp_test_[A-Za-z0-9]+$' then raise exception 'Invalid Test Mode key'; end if;
  select * into existing from public.monthly_package_test_orders where entitlement_id=p_entitlement_id;
  if found then
    if existing.key_id<>p_key_id then raise exception 'Test order account requires review'; end if;
    return query select existing.status,existing.amount_paise,existing.currency,existing.receipt,
      null::uuid,existing.provider_order_id;
    return;
  end if;
  insert into public.monthly_package_test_orders(
    entitlement_id,customer_id,amount_paise,currency,key_id,receipt
  ) values(entitlement.id,entitlement.customer_id,entitlement.amount_paise,'INR',
    p_key_id,'rg_pkg_'||replace(entitlement.id::text,'-',''))
  returning * into existing;
  return query select 'claimed',existing.amount_paise,existing.currency,existing.receipt,
    existing.claim_id,null::text;
end;
$$;

revoke all on function public.reserve_monthly_package_order(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.reserve_monthly_package_order(uuid,uuid,text)
  to service_role;

create function public.activate_monthly_package_payment(
  p_entitlement_id uuid,p_customer_id uuid,p_order_id text,p_payment_id text,
  p_key_id text,p_amount_paise bigint,p_currency text
) returns text language plpgsql security definer set search_path=''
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
  per_visit integer;
  base_price integer;
begin
  select * into entitlement from public.monthly_package_entitlements
    where id=p_entitlement_id and customer_id=p_customer_id for update;
  if not found then raise exception 'Package entitlement not found'; end if;
  select * into order_row from public.monthly_package_test_orders
    where entitlement_id=p_entitlement_id and customer_id=p_customer_id;
  if not found or order_row.status<> 'created' or order_row.provider_order_id<>p_order_id
    or order_row.amount_paise<>p_amount_paise or p_currency<>'INR' or order_row.key_id<>p_key_id
  then raise exception 'Package payment order is not available'; end if;
  if entitlement.status in ('active','exhausted','expired','cancelled') then
    return entitlement.status;
  end if;
  select * into cook from public.cook_profiles where id=entitlement.cook_id;
  cook_name:=coalesce(cook.display_name,'Package cook');
  first_start:=entitlement.start_times[1];
  first_duration:=entitlement.durations[1];
  per_visit:=entitlement.amount_paise/entitlement.total_visits;
  base_price:=round(per_visit::numeric*60/first_duration)::integer;
  per_visit:=entitlement.amount_paise/entitlement.total_visits;
  base_price:=round(per_visit::numeric*60/first_duration)::integer;

  insert into public.customer_bookings(
    customer_id,address_id,cook_id,cook_name,cuisine,party_size,
    schedule_type,recurrence_frequency,subscription_start_date,weekdays,
    start_time,end_time,assignment_mode,selected_items,status
  ) values(
    entitlement.customer_id,entitlement.address_id,entitlement.cook_id,cook_name,'Other',
    entitlement.party_size,'recurring','monthly',entitlement.start_date,
    array[1,2,3,4,5,6,7]::smallint[],first_start,
    (first_start+make_interval(mins=>first_duration))::time,
    entitlement.assignment_mode,entitlement.selected_items,'confirmed'
  ) returning id into booking_id;

  insert into public.booking_quotes(
    booking_id,customer_id,request_id,request_details,currency,frequency,
    selected_items,service_duration_minutes,pricing_key,pricing_updated_at,
    base_price,per_visit_price,visit_count,total
  ) values(
    booking_id,entitlement.customer_id,entitlement.request_id,entitlement.quote_snapshot,'INR',
    case entitlement.frequency when 'monthly_once' then 'monthly_once' else 'monthly_twice' end,
    entitlement.selected_items,first_duration,'monthly_package',clock_timestamp(),
    base_price,
    per_visit,entitlement.total_visits,
    per_visit*entitlement.total_visits
  );

  for visit in select * from public.monthly_package_entitlement_visits
    where entitlement_id=entitlement.id order by service_date,visit_slot
  loop
    insert into public.booking_occurrences(
      booking_id,service_date,start_time,end_time,status,assigned_cook_id
    ) values(
      booking_id,visit.service_date,visit.start_time,visit.end_time,'scheduled',entitlement.cook_id
    ) returning id into occurrence_id;
    update public.monthly_package_entitlement_visits
      set booking_id=booking_id,occurrence_id=occurrence_id,status='scheduled',updated_at=clock_timestamp()
      where id=visit.id;
  end loop;

  insert into public.monthly_package_test_verified_payments(
    provider_payment_id,entitlement_id,customer_id,provider_order_id,amount_paise,currency
  ) values(p_payment_id,entitlement.id,entitlement.customer_id,p_order_id,p_amount_paise,p_currency)
  on conflict do nothing;
  update public.monthly_package_entitlements
    set booking_id=booking_id,status='active',payment_status='verified',
      payment_reference=p_payment_id,activated_at=clock_timestamp(),updated_at=clock_timestamp()
    where id=entitlement.id;
  insert into public.monthly_package_entitlement_audit(
    entitlement_id,actor_id,action,details
  ) values(entitlement.id,entitlement.customer_id,'payment_verified_and_activated',
    jsonb_build_object('provider_order_id',p_order_id,'provider_payment_id',p_payment_id,
      'amount_paise',p_amount_paise,'booking_id',booking_id));
  return 'active';
end;
$$;

revoke all on function public.activate_monthly_package_payment(
  uuid,uuid,text,text,text,bigint,text
) from public,anon,authenticated,service_role;
grant execute on function public.activate_monthly_package_payment(
  uuid,uuid,text,text,text,bigint,text
) to service_role;

create function public.complete_monthly_package_order(
  p_entitlement_id uuid,p_customer_id uuid,p_claim_id uuid,p_provider_order_id text,
  p_amount_paise bigint,p_currency text,p_receipt text
) returns void language plpgsql security definer set search_path=''
as $$
declare existing public.monthly_package_test_orders%rowtype;
begin
  select * into existing from public.monthly_package_test_orders
    where entitlement_id=p_entitlement_id and customer_id=p_customer_id and claim_id=p_claim_id for update;
  if not found or p_provider_order_id is null
    or p_provider_order_id !~ '^order_[A-Za-z0-9]+$'
    or p_amount_paise is distinct from existing.amount_paise
    or p_currency is distinct from existing.currency
    or p_receipt is distinct from existing.receipt
  then raise exception 'Invalid monthly package test order response'; end if;
  if existing.status='created' and existing.provider_order_id=p_provider_order_id then return; end if;
  if existing.status<> 'creating' then raise exception 'Monthly package test order requires review'; end if;
  update public.monthly_package_test_orders set status='created',provider_order_id=p_provider_order_id,
    updated_at=clock_timestamp() where entitlement_id=existing.entitlement_id;
end;
$$;
revoke all on function public.complete_monthly_package_order(uuid,uuid,uuid,text,bigint,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.complete_monthly_package_order(uuid,uuid,uuid,text,bigint,text,text)
  to service_role;

create function public.consume_monthly_package_visit(p_occurrence_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare visit public.monthly_package_entitlement_visits%rowtype; entitlement public.monthly_package_entitlements%rowtype;
begin
  select * into visit from public.monthly_package_entitlement_visits where occurrence_id=p_occurrence_id for update;
  if not found or visit.status='completed' then return false; end if;
  select * into entitlement from public.monthly_package_entitlements where id=visit.entitlement_id for update;
  if not found or entitlement.status not in ('active','exhausted') then return false; end if;
  update public.monthly_package_entitlement_visits set status='completed',updated_at=clock_timestamp()
    where id=visit.id;
  update public.monthly_package_entitlements
    set used_visits=used_visits+1,status=case
      when used_visits+1>=total_visits then 'exhausted' else 'active' end,
      updated_at=clock_timestamp() where id=entitlement.id;
  insert into public.monthly_package_entitlement_audit(entitlement_id,visit_id,action,details)
    values(entitlement.id,visit.id,'visit_consumed',
      jsonb_build_object('occurrence_id',p_occurrence_id));
  return true;
end;
$$;

revoke all on function public.consume_monthly_package_visit(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.consume_monthly_package_visit(uuid)
  to service_role;

create function public.restore_monthly_package_visit(p_occurrence_id uuid,p_actor uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare visit public.monthly_package_entitlement_visits%rowtype; entitlement public.monthly_package_entitlements%rowtype;
begin
  select * into visit from public.monthly_package_entitlement_visits where occurrence_id=p_occurrence_id for update;
  if not found or visit.status='restored' then return false; end if;
  select * into entitlement from public.monthly_package_entitlements where id=visit.entitlement_id for update;
  if not found then return false; end if;
  update public.monthly_package_entitlement_visits set status='restored',updated_at=clock_timestamp()
    where id=visit.id;
  if visit.status='completed' then
    update public.monthly_package_entitlements
      set used_visits=greatest(0,used_visits-1),status='active',updated_at=clock_timestamp()
      where id=entitlement.id;
  end if;
  insert into public.monthly_package_entitlement_audit(entitlement_id,visit_id,actor_id,action,details)
    values(entitlement.id,visit.id,p_actor,'visit_restored',
      jsonb_build_object('occurrence_id',p_occurrence_id));
  return true;
end;
$$;

revoke all on function public.restore_monthly_package_visit(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.restore_monthly_package_visit(uuid,uuid)
  to service_role;

create function public.expire_monthly_package_entitlements()
returns integer language plpgsql security definer set search_path=''
as $$
declare affected integer:=0; item record;
begin
  for item in select * from public.monthly_package_entitlements
    where status in ('active','exhausted') and expiry_date< (statement_timestamp() at time zone 'Asia/Kolkata')::date
  loop
    update public.monthly_package_entitlements set status='expired',expired_at=clock_timestamp(),updated_at=clock_timestamp()
      where id=item.id;
    update public.monthly_package_entitlement_visits set status='expired',updated_at=clock_timestamp()
      where entitlement_id=item.id and status='scheduled';
    insert into public.monthly_package_entitlement_audit(entitlement_id,action,details)
      values(item.id,'expired',jsonb_build_object('expiry_date',item.expiry_date));
    affected:=affected+1;
  end loop;
  return affected;
end;
$$;
revoke all on function public.expire_monthly_package_entitlements() from public,anon,authenticated,service_role;
grant execute on function public.expire_monthly_package_entitlements() to service_role;

create or replace function public.consume_completed_monthly_package_visit()
returns trigger language plpgsql security definer set search_path=''
as $$
declare visit public.monthly_package_entitlement_visits%rowtype;
begin
  if new.completed_at is null then return new; end if;
  select * into visit from public.monthly_package_entitlement_visits
    where occurrence_id=new.occurrence_id for update;
  if not found or visit.status='completed' then return new; end if;
  perform public.consume_monthly_package_visit(new.occurrence_id);
  return new;
end;
$$;
revoke all on function public.consume_completed_monthly_package_visit()
  from public,anon,authenticated,service_role;
create trigger consume_completed_monthly_package_visit
after insert or update of completed_at on public.booking_visits
for each row execute function public.consume_completed_monthly_package_visit();

create function public.consume_cancelled_monthly_package_visit(p_booking_id uuid)
returns integer language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); visit record; entitlement public.monthly_package_entitlements%rowtype; consumed integer:=0;
begin
  if actor is null then raise exception 'Authentication required'; end if;
  for visit in
    select pv.* from public.monthly_package_entitlement_visits pv
    join public.monthly_package_entitlements entitlement on entitlement.id=pv.entitlement_id
    where pv.booking_id=p_booking_id and entitlement.customer_id=actor
      and pv.status='scheduled' for update
  loop
    select * into entitlement from public.monthly_package_entitlements where id=visit.entitlement_id for update;
    update public.monthly_package_entitlement_visits set status='cancelled',updated_at=clock_timestamp()
      where id=visit.id;
    update public.monthly_package_entitlements
      set used_visits=used_visits+1,status=case
        when used_visits+1>=total_visits then 'exhausted' else 'active' end,
        updated_at=clock_timestamp() where id=entitlement.id;
    insert into public.monthly_package_entitlement_audit(entitlement_id,visit_id,actor_id,action,details)
      values(entitlement.id,visit.id,actor,'customer_visit_cancelled',
        jsonb_build_object('booking_id',p_booking_id));
    consumed:=consumed+1;
  end loop;
  return consumed;
end;
$$;
revoke all on function public.consume_cancelled_monthly_package_visit(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.consume_cancelled_monthly_package_visit(uuid)
  to authenticated,service_role;

create or replace function public.restore_monthly_package_visit(p_occurrence_id uuid,p_actor uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare visit public.monthly_package_entitlement_visits%rowtype; entitlement public.monthly_package_entitlements%rowtype;
begin
  select * into visit from public.monthly_package_entitlement_visits where occurrence_id=p_occurrence_id for update;
  if not found or visit.status='restored' then return false; end if;
  select * into entitlement from public.monthly_package_entitlements where id=visit.entitlement_id for update;
  if not found then return false; end if;
  update public.monthly_package_entitlement_visits set status='restored',updated_at=clock_timestamp()
    where id=visit.id;
  if visit.status='completed' or visit.status='cancelled' then
    update public.monthly_package_entitlements
      set used_visits=greatest(0,used_visits-1),status='active',updated_at=clock_timestamp()
      where id=entitlement.id;
  end if;
  insert into public.monthly_package_entitlement_audit(entitlement_id,visit_id,actor_id,action,details)
    values(entitlement.id,visit.id,p_actor,'visit_restored',
      jsonb_build_object('occurrence_id',p_occurrence_id));
  return true;
end;
$$;

commit;
