begin;

insert into public.platform_settings(key, numeric_value, description)
values (
  'automatic_weekly_off_day',
  7,
  'Server-managed weekday for RasoiGo automatic weekly offs; 7 means Sunday'
)
on conflict (key) do update
set description = excluded.description,
    updated_at = clock_timestamp();

alter table public.platform_settings
  drop constraint if exists platform_settings_automatic_weekly_off_range,
  add constraint platform_settings_automatic_weekly_off_range
  check (
    key <> 'automatic_weekly_off_day'
    or (
      numeric_value between 1 and 7
      and numeric_value = trunc(numeric_value)
    )
  );

create or replace function public.get_automatic_weekly_off_day()
returns smallint
language sql
stable
security definer
set search_path = ''
as $$
  select numeric_value::smallint
  from public.platform_settings
  where key = 'automatic_weekly_off_day';
$$;

revoke all on function public.get_automatic_weekly_off_day()
  from public, anon, authenticated, service_role;
grant execute on function public.get_automatic_weekly_off_day()
  to authenticated, service_role;

create or replace function public.maintain_customer_booking_frequency()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'confirmed' and new.status = 'confirmed' then
    if new.schedule_type is distinct from old.schedule_type
      or new.weekdays is distinct from old.weekdays
      or new.recurrence_frequency is distinct from old.recurrence_frequency
    then
      raise exception 'Keep the existing booking frequency and weekly schedule';
    end if;
  end if;

  if new.schedule_type = 'one_time' then
    new.recurrence_frequency := null;
    new.weekdays := null;
  elsif new.schedule_type = 'recurring'
    and new.recurrence_frequency = 'monthly'
  then
    new.weekdays := null;
  elsif new.schedule_type = 'recurring'
    and new.recurrence_frequency = 'weekly'
  then
    new.recurrence_frequency := 'weekly';
    new.weekdays := array[1,2,3,4,5,6]::smallint[];
  elsif new.schedule_type = 'recurring' then
    new.recurrence_frequency := 'weekly';
    new.weekdays := array[1,2,3,4,5,6]::smallint[];
  end if;

  return new;
end;
$$;

revoke all on function public.maintain_customer_booking_frequency()
  from public, anon, authenticated, service_role;
grant execute on function public.maintain_customer_booking_frequency()
  to service_role;

commit;
