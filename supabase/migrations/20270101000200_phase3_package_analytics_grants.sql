begin;

grant select on
  public.monthly_package_entitlements,
  public.monthly_package_entitlement_visits,
  public.monthly_package_entitlement_audit,
  public.monthly_package_test_orders,
  public.monthly_package_test_verified_payments
to service_role;

commit;
