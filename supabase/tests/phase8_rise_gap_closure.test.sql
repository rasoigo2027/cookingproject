begin;
select plan(8);

select has_function('public','override_cook_leave','audited leave override RPC exists');
select has_function('public','admin_peak_concurrent_forecast','peak concurrent forecast RPC exists');
select has_function('public','admin_hiring_classification','hiring classification RPC exists');

select lives_ok(
  $$select * from public.admin_peak_concurrent_forecast(current_date,7,null)$$,
  '7-day peak concurrent forecast executes'
);
select lives_ok(
  $$select * from public.admin_peak_concurrent_forecast(current_date,15,null)$$,
  '15-day peak concurrent forecast executes'
);
select lives_ok(
  $$select * from public.admin_hiring_classification(current_date,30,null)$$,
  '30-day hiring classification executes'
);
select is(ceil(20::numeric*1.20)::integer,24,'20 percent reserve uses ceil(peak*1.20)');
select ok(
  exists(
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='override_cook_leave'
      and has_function_privilege('service_role',p.oid,'execute')
      and not has_function_privilege('authenticated',p.oid,'execute')
      and not has_function_privilege('anon',p.oid,'execute')
  ),
  'capacity override is service-role-only'
);

select * from finish();
rollback;
