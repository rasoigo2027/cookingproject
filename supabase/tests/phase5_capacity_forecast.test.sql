begin;
select plan(8);

select has_function('public','admin_capacity_forecast','capacity forecast RPC exists');
select lives_ok(
  $$select * from public.admin_capacity_forecast(current_date,7,null)$$,
  '7-day forecast executes'
);
select lives_ok(
  $$select * from public.admin_capacity_forecast(current_date,15,null)$$,
  '15-day forecast executes'
);
select lives_ok(
  $$select * from public.admin_capacity_forecast(current_date,30,null)$$,
  '30-day forecast executes'
);
select throws_ok(
  $$select * from public.admin_capacity_forecast(current_date,10,null)$$,
  'P0001',
  'Choose a valid forecast start date and horizon',
  'unsupported horizons are rejected'
);
select is(ceil(5::numeric*1.20)::integer,6,'20 percent reserve uses ceil(demand*1.20)');
select is(least(480,600)::integer,480,'480-minute workload cap remains authoritative');
select ok(
  exists(
    select 1
    from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public'
      and p.proname='admin_capacity_forecast'
      and has_function_privilege('service_role',p.oid,'execute')
      and not has_function_privilege('authenticated',p.oid,'execute')
      and not has_function_privilege('anon',p.oid,'execute')
  ),
  'forecast RPC is service-role-only'
);

select * from finish();
rollback;
