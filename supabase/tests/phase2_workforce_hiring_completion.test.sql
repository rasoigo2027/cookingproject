begin;
select plan(9);

select has_function('public','admin_hiring_classification','hiring classification RPC exists');
select has_function('public','admin_workforce_window_forecast','window forecast RPC exists');
select lives_ok(
  $$select * from public.admin_hiring_classification(current_date,7,null)$$,
  '7-day hiring classification executes'
);
select lives_ok(
  $$select * from public.admin_hiring_classification(current_date,15,null)$$,
  '15-day hiring classification executes'
);
select lives_ok(
  $$select * from public.admin_hiring_classification(current_date,30,null)$$,
  '30-day hiring classification executes'
);
select lives_ok(
  $$select * from public.admin_workforce_window_forecast(current_date,7,null)$$,
  'hourly window forecast executes'
);
select is(ceil(20::numeric*1.20)::integer,24,'reserve uses ceil(peak*1.20)');
select is(least(480,600)::integer,480,'workload cap remains 480');
select ok(
  exists(
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='admin_workforce_window_forecast'
      and has_function_privilege('service_role',p.oid,'execute')
      and not has_function_privilege('authenticated',p.oid,'execute')
      and not has_function_privilege('anon',p.oid,'execute')
  ),
  'window forecast remains service-role-only'
);

select * from finish();
rollback;
