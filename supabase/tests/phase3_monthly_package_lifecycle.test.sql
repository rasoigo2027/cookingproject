begin;
select plan(8);

select has_table('public','monthly_package_entitlements','package entitlement table exists');
select has_table('public','monthly_package_entitlement_visits','package visit ledger exists');
select has_table('public','monthly_package_test_orders','package Test Mode orders exist');
select has_table('public','monthly_package_test_verified_payments','package verified payments exist');
select has_function('public','create_monthly_package_entitlement','package entitlement creator exists');
select has_function('public','activate_monthly_package_payment','package payment activation exists');
select has_function('public','consume_cancelled_monthly_package_visit','customer cancellation deduction exists');
select has_function('public','restore_monthly_package_visit','RasoiGo/cook restoration exists');

select * from finish();
rollback;
