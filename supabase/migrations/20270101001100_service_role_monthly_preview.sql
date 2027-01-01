begin;

create or replace function public.preview_monthly_package(
  p_start_date date,
  p_frequency text,
  p_weekly_off smallint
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
set search_path=''
as $$
declare
  setting public.monthly_package_pricing%rowtype;
  off_dates date[];
begin
  if current_user not in ('authenticated','service_role','postgres','supabase_admin') then
    raise exception 'Authentication required';
  end if;
  if p_start_date is null
    or p_frequency is null
    or p_frequency not in ('monthly_once','monthly_twice')
    or p_weekly_off is null
    or p_weekly_off not between 1 and 7
  then
    raise exception 'Choose a valid package start, frequency and weekly off';
  end if;

  select * into setting
  from public.monthly_package_pricing
  where frequency=p_frequency and enabled;
  if not found then
    raise exception 'Monthly package is unavailable';
  end if;

  select coalesce(
    array_agg(day_date order by day_date),
    array[]::date[]
  ) into off_dates
  from (
    select p_start_date+day_offset as day_date
    from generate_series(0,setting.duration_days-1) as days(day_offset)
    where extract(isodow from p_start_date+day_offset)=p_weekly_off
    order by day_offset
    limit 4
  ) off_days;

  return query
  select
    p_start_date,
    p_start_date+setting.duration_days-1,
    setting.duration_days,
    setting.visit_count,
    setting.price_paise,
    setting.version,
    off_dates,
    setting.duration_days=30
      and cardinality(off_dates)=4
      and setting.visit_count=case
        when p_frequency='monthly_once' then 26
        else 52
      end;
end;
$$;

revoke all on function public.preview_monthly_package(date,text,smallint)
  from public,anon,authenticated,service_role;
grant execute on function public.preview_monthly_package(date,text,smallint)
  to authenticated,service_role;

commit;
