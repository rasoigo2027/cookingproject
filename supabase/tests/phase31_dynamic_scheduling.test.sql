begin;
select plan(8);

select has_function(
  'public','get_dynamic_weekly_off_day',
  'dynamic weekly-off RPC exists'
);
select has_table(
  'public','booking_assignment_offers',
  'alternate-cook offer table exists'
);
select has_function(
  'public','accept_booking_assignment_alternate',
  'customer alternate-cook acceptance RPC exists'
);
select has_function(
  'public','workforce_request_dates',
  'dynamic workforce date RPC exists'
);
select has_column(
  'public','customer_bookings','second_start_time',
  'twice-daily second start column exists'
);
select has_column(
  'public','customer_bookings','second_end_time',
  'twice-daily second end column exists'
);
select is(
  (select count(*) from public.platform_settings
   where key='automatic_weekly_off_day'),
  0::bigint,
  'hardcoded Sunday setting is removed'
);
select has_function(
  'public','activate_monthly_package_payment',
  'package activation RPC exists'
);

select * from finish();
rollback;
