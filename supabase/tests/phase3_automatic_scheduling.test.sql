begin;
select plan(9);

select has_column(
  'public','customer_bookings','recurrence_frequency',
  'booking recurrence frequency exists'
);
select has_column(
  'public','customer_bookings','weekdays',
  'legacy weekly schedule field exists'
);
select has_function(
  'public','get_automatic_weekly_off_day',
  'automatic weekly-off policy RPC exists'
);
select has_function(
  'public','maintain_customer_booking_frequency',
  'customer booking frequency normalizer exists'
);
select is(
  (select numeric_value::integer from public.platform_settings
   where key='automatic_weekly_off_day'),
  7,
  'RasoiGo automatically uses Sunday as the weekly off'
);
select is(
  (select public.get_automatic_weekly_off_day()),
  7,
  'automatic weekly-off RPC returns Sunday'
);
select has_table(
  'public','monthly_package_entitlement_visits',
  'monthly package occurrence ledger exists'
);
select has_column(
  'public','customer_bookings','second_start_time',
  'twice-daily weekly second start slot exists'
);
select has_column(
  'public','customer_bookings','second_end_time',
  'twice-daily weekly second end slot exists'
);

select * from finish();
rollback;
