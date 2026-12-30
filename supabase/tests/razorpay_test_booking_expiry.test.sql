begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

select is((select enabled from public.razorpay_test_hold_policy), false, 'migration defaults to disabled');
select ok(not has_table_privilege('authenticated', 'public.razorpay_test_booking_holds', 'update'),
  'customers cannot extend holds or claim payment');
select ok(not has_table_privilege('service_role', 'public.razorpay_test_hold_policy', 'update'),
  'application cannot enable payment holds');
select ok(not has_function_privilege('authenticated',
  'public.get_razorpay_test_payment_hold(uuid,uuid)', 'execute'), 'hold identity is server scoped');
select ok(not has_function_privilege('service_role',
  'public.reserve_razorpay_test_order_before_holds(uuid,uuid,text)', 'execute'), 'old reservation cannot bypass expiry');
select ok(not has_function_privilege('service_role',
  'public.record_razorpay_test_verified_payment_before_holds(uuid,uuid,text,text,text,bigint,text)', 'execute'),
  'old verification cannot bypass expiry');

insert into auth.users (id, email, raw_user_meta_data) values
 ('d18f0000-0000-4000-8000-000000000001', 'expiry-customer@example.test', '{"account_type":"customer","full_name":"Fixture"}'),
 ('d18f0000-0000-4000-8000-000000000002', 'expiry-cook@example.test', '{}');
insert into public.cook_profiles
 (id, display_name, supported_cuisines, service_postal_codes, available_weekdays, available_from, available_to, is_active)
values ('d18f0000-0000-4000-8000-000000000002', 'Fixture Cook', array['North Indian'],
 array['411001'], array[1,2,3,4,5,6,7]::smallint[], '00:00', '23:59', true);
insert into public.customer_addresses (id, user_id, label, address_line_1, city, state, postal_code)
values ('d18f0000-0000-4000-8000-000000000003', 'd18f0000-0000-4000-8000-000000000001',
 'Home', 'Fixture street', 'Pune', 'Maharashtra', '411001');
create temporary table expiry_ids as
select n, format('d18f0000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid as id
from generate_series(10, 18) n;
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type,
  service_date, start_time, end_time, assignment_mode)
select id, 'd18f0000-0000-4000-8000-000000000001', 'd18f0000-0000-4000-8000-000000000003',
 'd18f0000-0000-4000-8000-000000000002', 'Fixture Cook', 2, 'one_time',
 current_date + 1, '09:00', '10:00', 'choose'
from expiry_ids where n <> 16;
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type,
  subscription_start_date, weekdays, start_time, end_time, assignment_mode)
select id, 'd18f0000-0000-4000-8000-000000000001', 'd18f0000-0000-4000-8000-000000000003',
 'd18f0000-0000-4000-8000-000000000002', 'Fixture Cook', 2, 'recurring',
 current_date + 1, array[1,2,3,4,5,6,7]::smallint[], '09:00', '10:00', 'choose'
from expiry_ids where n = 16;
insert into public.booking_quotes
 (booking_id, customer_id, request_id, request_details, currency, frequency, selected_items,
  service_duration_minutes, pricing_key, pricing_updated_at, base_price, per_visit_price, visit_count, total)
select id, 'd18f0000-0000-4000-8000-000000000001', gen_random_uuid(), '{}', 'INR', 'one_time',
 '[{"kind":"dish","quantity":1}]', 60, 'fixture', clock_timestamp(), 200, 200, 1, 200
from expiry_ids where n not in (16, 17);
select is((select count(*)::int from public.razorpay_test_booking_holds
 where booking_id in (select id from expiry_ids)), 0,
  'disabled policy does not attach holds to historical quotes');

insert into public.booking_visits (booking_id, service_date, arrived_at)
values ('d18f0000-0000-4000-8000-000000000018', current_date + 1, clock_timestamp());
insert into public.razorpay_test_booking_holds (booking_id, customer_id, created_at, expires_at)
select id, 'd18f0000-0000-4000-8000-000000000001',
 t.fixture_now - case when n in (11, 12, 14, 18) then interval '121 seconds' else interval '0 seconds' end,
 t.fixture_now - case when n in (11, 12, 14, 18) then interval '121 seconds' else interval '0 seconds' end
   + interval '2 minutes'
from expiry_ids cross join lateral (select clock_timestamp() as fixture_now) t
where n between 11 and 15 or n = 18;

update public.razorpay_test_hold_policy set enabled = true;
insert into public.booking_quotes
 (booking_id, customer_id, request_id, request_details, currency, frequency, selected_items,
  service_duration_minutes, pricing_key, pricing_updated_at, base_price, per_visit_price, visit_count, total)
select id, 'd18f0000-0000-4000-8000-000000000001', gen_random_uuid(), '{}', 'INR',
 case when n = 16 then 'monthly_once' else 'one_time' end,
 '[{"kind":"dish","quantity":1}]', 60, 'fixture', clock_timestamp(),
 200, 200, case when n = 16 then 26 else 1 end, case when n = 16 then 5200 else 200 end
from expiry_ids where n in (16, 17);
set constraints one_time_booking_requires_quote immediate;
select is((select extract(epoch from (expires_at - created_at))::integer
 from public.razorpay_test_booking_holds where booking_id = (select id from expiry_ids where n = 17)),
 120, 'new one-time quotes receive exactly 120 seconds');
select is((select count(*)::int from public.razorpay_test_booking_holds
 where booking_id in (select id from expiry_ids where n in (10,16))), 0,
 'enabling holds neither backfills historical quotes nor includes recurring bookings');

select set_config('request.jwt.claim.sub', 'd18f0000-0000-4000-8000-000000000001', true);
select set_config('rasoigo.occurrence_event_reason', 'Synthetic expiry fixture', true);
insert into public.booking_visits (booking_id, service_date)
values ('d18f0000-0000-4000-8000-000000000012', current_date + 1);
insert into public.booking_occurrences (id, booking_id, service_date, start_time, end_time, status, assigned_cook_id)
values ('d18f0000-0000-4000-8000-000000000020', 'd18f0000-0000-4000-8000-000000000012',
 current_date + 1, '09:00', '10:00', 'scheduled', 'd18f0000-0000-4000-8000-000000000002');
select set_config('request.jwt.claim.sub', '', true);
insert into public.razorpay_test_orders
 (booking_id, customer_id, amount_paise, currency, key_id, receipt, status, provider_order_id)
select id, 'd18f0000-0000-4000-8000-000000000001', 20000, 'INR', 'rzp_test_Fixture',
 'expiry_' || n, 'created', 'order_Expiry' || n
from expiry_ids where n in (13, 14);

set local role service_role;
select is((select status from public.get_razorpay_test_payment_hold(
 'd18f0000-0000-4000-8000-000000000015', 'd18f0000-0000-4000-8000-000000000001')),
 'pending', 'an unexpired hold survives status recovery');
select throws_ok($$ select * from public.get_razorpay_test_payment_hold(
 'd18f0000-0000-4000-8000-000000000015', 'd18f0000-0000-4000-8000-000000000002') $$,
 'P0001', 'Booking not found', 'recovery cannot substitute another customer');
select is(public.record_razorpay_test_verified_payment(
 'd18f0000-0000-4000-8000-000000000013', 'd18f0000-0000-4000-8000-000000000001',
 'order_Expiry13', 'pay_OnTime', 'rzp_test_Fixture', 20000, 'INR'),
 'verified', 'on-time trusted capture pays the hold');
select is(public.record_razorpay_test_verified_payment(
 'd18f0000-0000-4000-8000-000000000013', 'd18f0000-0000-4000-8000-000000000001',
 'order_Expiry13', 'pay_OnTime', 'rzp_test_Fixture', 20000, 'INR'),
 'verified', 'capture retries do not reset or reopen a paid hold');
select is(public.record_razorpay_test_verified_payment(
 'd18f0000-0000-4000-8000-000000000014', 'd18f0000-0000-4000-8000-000000000001',
 'order_Expiry14', 'pay_LateExpiry', 'rzp_test_Fixture', 20000, 'INR'),
 'review_required', 'late capture is retained for review, not booking success');
select is(public.run_razorpay_test_booking_expiry(), 3, 'scheduler processes due holds without browser activity');
select is(public.run_razorpay_test_booking_expiry(), 0, 'duplicate scheduler execution is idempotent');
select is((select count(*)::int from public.reserve_razorpay_test_order(
 'd18f0000-0000-4000-8000-000000000011', 'd18f0000-0000-4000-8000-000000000001', 'rzp_test_Fixture')),
 0, 'expired bookings cannot create a new order');
reset role;

select is((select count(*)::int from public.customer_bookings
 where id in (select id from expiry_ids where n in (11,12,14)) and status = 'cancelled'),
 3, 'all expired parent reservations are cancelled');
select is((select status from public.customer_bookings where id = (select id from expiry_ids where n = 13)),
 'confirmed', 'paid booking retains its reservation');
select is((select count(*)::int from public.booking_visits
 where booking_id = (select id from expiry_ids where n = 12)), 1,
 'expiry retains existing legacy visit history without blocking occurrence release');
select is((select status from public.razorpay_test_booking_holds where booking_id = (select id from expiry_ids where n = 18)),
 'review_required', 'unexpected service execution requires review instead of destructive cancellation');
select is((select status from public.customer_bookings where id = (select id from expiry_ids where n = 18)),
 'confirmed', 'unexpected execution retains the reservation for support');
select is((select count(*)::int from public.booking_occurrences
 where booking_id = (select id from expiry_ids where n = 12)
   and status = 'cancelled' and assigned_cook_id is null),
 1, 'expiry releases the occurrence cook assignment');
select is((select count(*)::int from public.booking_parent_change_events
 where booking_id in (select id from expiry_ids) and actor_id is null and actor_kind = 'system_payment_expiry'),
 3, 'expiry has a system audit actor instead of impersonating a customer');
select is((select actor_kind from public.booking_occurrence_assignment_events
 where occurrence_id = 'd18f0000-0000-4000-8000-000000000020' order by id desc limit 1),
 'system_payment_expiry', 'occurrence release is explicitly system audited');
select is((select reason from public.razorpay_test_payment_reviews where provider_payment_id = 'pay_LateExpiry'),
 'cancelled_booking', 'late payment cannot silently clear cancellation review');
select throws_ok($$ update public.razorpay_test_booking_holds set
 created_at = created_at + interval '1 minute', expires_at = expires_at + interval '1 minute'
 where booking_id = 'd18f0000-0000-4000-8000-000000000015' $$,
 'P0001', 'Payment holds cannot be extended or reopened', 'refresh cannot extend the two-minute window');
select throws_ok($$ insert into public.booking_visits
 (booking_id, service_date, arrived_at) values
 ('d18f0000-0000-4000-8000-000000000015', current_date + 1, clock_timestamp()) $$,
 'P0001', 'Test payment must be verified before starting this visit', 'a held unpaid booking cannot begin service');
select is((select status from public.financial_approval_control), 'NOT_APPROVED', 'financial gate remains blocked');
select ok(exists (select 1 from pg_constraint where conrelid = 'public.occurrence_earnings_ledger'::regclass
 and pg_get_constraintdef(oid) like '%payable_paise = 0%'), 'zero-payable restriction is unchanged');
select is((select count(*)::int from public.occurrence_earnings_ledger l
 join public.booking_occurrences o on o.id = l.occurrence_id where o.booking_id in (select id from expiry_ids)),
 0, 'expiry creates no earnings or payables');
select * from finish();
rollback;
