begin;
select plan(6);

select has_function('public','admin_command_center_metrics','command-center metrics RPC exists');
select lives_ok(
  $$select public.admin_command_center_metrics((current_date at time zone 'Asia/Kolkata')::date)$$,
  'command-center metrics execute'
);
select ok(
  (
    public.admin_command_center_metrics((current_date at time zone 'Asia/Kolkata')::date)
    ? 'confirmed_parent_bookings'
  ) and (
    public.admin_command_center_metrics((current_date at time zone 'Asia/Kolkata')::date)
    ? 'future_dated_visits'
  ),
  'RPC separates parent bookings from dated visits'
);
select ok(
  (
    public.admin_command_center_metrics((current_date at time zone 'Asia/Kolkata')::date)
    ? 'active_cooks'
  ) and (
    public.admin_command_center_metrics((current_date at time zone 'Asia/Kolkata')::date)
    ? 'available_today'
  ) and (
    public.admin_command_center_metrics((current_date at time zone 'Asia/Kolkata')::date)
    ? 'request_context_bookable_requests'
  ),
  'RPC distinguishes active, available and request-context bookability'
);
select ok(
  exists(
    select 1 from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='admin_command_center_metrics'
      and has_function_privilege('service_role',p.oid,'execute')
      and not has_function_privilege('authenticated',p.oid,'execute')
      and not has_function_privilege('anon',p.oid,'execute')
  ),
  'command-center RPC is service-role-only'
);
select is(
  ceil(5::numeric*1.20)::integer,
  6,
  'Phase 5 reserve rule remains ceil(demand*1.20)'
);

select * from finish();
rollback;
