begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, raw_user_meta_data) values
 ('d18c0000-0000-4000-8000-000000000001', 'order-customer@example.test', '{"account_type":"customer","full_name":"Fixture"}'),
 ('d18c0000-0000-4000-8000-000000000002', 'order-other@example.test', '{"account_type":"customer","full_name":"Fixture"}'),
 ('d18c0000-0000-4000-8000-000000000003', 'order-cook@example.test', '{}'),
 ('d18c0000-0000-4000-8000-000000000004', 'order-admin@example.test', '{}');
insert into public.cook_profiles
 (id, display_name, supported_cuisines, service_postal_codes, available_weekdays, available_from, available_to, is_active)
values ('d18c0000-0000-4000-8000-000000000003', 'Fixture Cook', array['North Indian'],
 array['411001'], array[1,2,3,4,5,6,7]::smallint[], '00:00', '23:59', true);
insert into public.customer_addresses (id, user_id, label, address_line_1, city, state, postal_code)
values ('d18c0000-0000-4000-8000-000000000005', 'd18c0000-0000-4000-8000-000000000001',
 'Home', 'Fixture street', 'Pune', 'Maharashtra', '411001');
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type,
  service_date, start_time, end_time, assignment_mode)
select booking, 'd18c0000-0000-4000-8000-000000000001', 'd18c0000-0000-4000-8000-000000000005',
 'd18c0000-0000-4000-8000-000000000003', 'Fixture Cook', 2, 'one_time',
 current_date + 1, '09:00', '10:00', 'choose'
from unnest(array[
 'd18c0000-0000-4000-8000-000000000010',
 'd18c0000-0000-4000-8000-000000000011',
 'd18c0000-0000-4000-8000-000000000012',
 'd18c0000-0000-4000-8000-000000000013'
]::uuid[]) booking;
insert into public.booking_quotes
 (booking_id, customer_id, request_id, request_details, currency, frequency, selected_items,
  service_duration_minutes, pricing_key, pricing_updated_at, base_price, per_visit_price, visit_count, total)
select booking, 'd18c0000-0000-4000-8000-000000000001', gen_random_uuid(), '{}', 'INR', 'one_time',
 '[{"kind":"dish","quantity":1}]', 60, 'fixture', clock_timestamp(), 200, 200, 1, 200
from unnest(array[
 'd18c0000-0000-4000-8000-000000000010',
 'd18c0000-0000-4000-8000-000000000011',
 'd18c0000-0000-4000-8000-000000000012',
 'd18c0000-0000-4000-8000-000000000013'
]::uuid[]) booking;
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type,
  subscription_start_date, weekdays, start_time, end_time, assignment_mode)
values ('d18c0000-0000-4000-8000-000000000014', 'd18c0000-0000-4000-8000-000000000001',
 'd18c0000-0000-4000-8000-000000000005', 'd18c0000-0000-4000-8000-000000000003',
 'Fixture Cook', 2, 'recurring', current_date + 1,
 array[1,2,3,4,5,6,7]::smallint[], '09:00', '10:00', 'choose');
insert into public.booking_quotes
 (booking_id, customer_id, request_id, request_details, currency, frequency, selected_items,
  service_duration_minutes, pricing_key, pricing_updated_at, base_price, per_visit_price, visit_count, total)
values ('d18c0000-0000-4000-8000-000000000014', 'd18c0000-0000-4000-8000-000000000001',
 gen_random_uuid(), '{}', 'INR', 'monthly_once', '[]', 60, 'fixture', clock_timestamp(), 200, 200, 26, 5200);
set constraints one_time_booking_requires_quote immediate;
select set_config('request.jwt.claim.sub', 'd18c0000-0000-4000-8000-000000000004', true);
select set_config('rasoigo.occurrence_event_reason', 'Synthetic order test', true);
insert into public.booking_occurrences (id, booking_id, service_date, start_time, end_time, status, assigned_cook_id)
values ('d18c0000-0000-4000-8000-000000000015', 'd18c0000-0000-4000-8000-000000000010',
 current_date + 1, '09:00', '10:00', 'scheduled', 'd18c0000-0000-4000-8000-000000000003');

select ok(not has_table_privilege('authenticated', 'public.razorpay_test_orders', 'select'),
 'customers cannot read internal order claims');
select ok(not has_table_privilege('service_role', 'public.razorpay_test_orders', 'insert'),
 'server role cannot insert orders outside the guarded RPC');
select ok(not has_function_privilege('authenticated',
 'public.reserve_razorpay_test_order(uuid,uuid,text)', 'execute'),
 'customers cannot supply an actor to the reservation RPC');
select ok(not has_function_privilege('authenticated',
 'public.complete_razorpay_test_order(uuid,uuid,uuid,text,bigint,text,text)', 'execute'),
 'customers cannot attach a provider order');
select ok(not has_function_privilege('authenticated',
 'public.mark_razorpay_test_order_unknown(uuid,uuid,uuid)', 'execute'),
 'customers cannot alter the provider outcome');
select ok(not has_function_privilege('anon',
 'public.reserve_razorpay_test_order(uuid,uuid,text)', 'execute'),
 'anonymous users cannot reserve orders');

set local role service_role;
select throws_ok($$ select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000002', 'rzp_test_Fixture123') $$,
 'P0001', 'Booking is not available for payment', 'another customer cannot reserve an order');
select throws_ok($$ select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001', 'rzp_live_Fixture123') $$,
 'P0001', 'Invalid test order request', 'live keys are rejected');
select throws_ok($$ select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000014', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123') $$,
 'P0001', 'Booking is not available for payment', 'monthly packages cannot create orders');
create temporary table first_reservation as select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123');
select is((select outcome from first_reservation), 'claimed', 'first request claims the quote');
select is((select amount_paise from first_reservation), 20000::bigint, 'amount comes from the immutable quote in paise');
select is((select currency from first_reservation), 'INR', 'currency comes from the quote');
select ok((select length(receipt) <= 40 and receipt like 'rg_%' from first_reservation),
 'provider receipt is stable and within the provider limit');
select is((select outcome from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123')),
 'creating', 'a second request cannot claim an in-flight order');
select is((select claim_id from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123')),
 null::uuid, 'in-flight retries do not expose the creation claim');
select throws_ok($$ select public.complete_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001',
 (select claim_id from first_reservation), 'order_TestFixture001', 19999, 'INR',
 (select receipt from first_reservation)) $$,
 'P0001', 'Invalid test order response', 'provider amount mismatch cannot be persisted');
select throws_ok($$ select public.complete_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000002',
 (select claim_id from first_reservation), 'order_TestFixture001', 20000, 'INR',
 (select receipt from first_reservation)) $$,
 'P0001', 'Invalid test order response', 'another customer cannot finalize an order');
select lives_ok($$ select public.complete_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001',
 (select claim_id from first_reservation), 'order_TestFixture001', 20000, 'INR',
 (select receipt from first_reservation)) $$, 'a matching synthetic provider response is saved');
select lives_ok($$ select public.complete_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001',
 (select claim_id from first_reservation), 'order_TestFixture001', 20000, 'INR',
 (select receipt from first_reservation)) $$, 'matching completion retry is idempotent');
select is((select provider_order_id from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123')),
 'order_TestFixture001', 'later requests reuse the existing order');
select throws_ok($$ select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_OtherAccount') $$,
 'P0001', 'Test order account requires review', 'a different key cannot reuse the order');

create temporary table second_reservation as select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000011', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123');
select throws_ok($$ select public.complete_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000011', 'd18c0000-0000-4000-8000-000000000001',
 (select claim_id from second_reservation), 'order_TestFixture001', 20000, 'INR',
 (select receipt from second_reservation)) $$,
 '23505', null, 'one provider order cannot be linked to two quotes');
select lives_ok($$ select public.mark_razorpay_test_order_unknown(
 'd18c0000-0000-4000-8000-000000000011', 'd18c0000-0000-4000-8000-000000000001',
 (select claim_id from second_reservation)) $$, 'ambiguous outcomes are marked for review');
select is((select outcome from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000011', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123')),
 'unknown', 'ambiguous outcomes cannot automatically create another order');
select throws_ok($$ select public.complete_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000011', 'd18c0000-0000-4000-8000-000000000001',
 (select claim_id from second_reservation), 'order_TestFixture002', 20000, 'INR',
 (select receipt from second_reservation)) $$,
 'P0001', 'Test order requires review', 'unknown outcomes cannot be silently finalized');

select public.admin_record_manual_customer_collection(
 'd18c0000-0000-4000-8000-000000000020', 'd18c0000-0000-4000-8000-000000000012',
 10000, 'upi', 'SYNTHETIC-ORDER-CLAIM', '2020-01-01 10:00+05:30', 'Synthetic receipt',
 'd18c0000-0000-4000-8000-000000000004');
select throws_ok($$ select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000012', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123') $$,
 'P0001', 'Booking is not available for payment', 'an unresolved manual receipt blocks a full-price order');
reset role;
update public.customer_bookings set status = 'cancelled'
 where id = 'd18c0000-0000-4000-8000-000000000013';
set local role service_role;
select throws_ok($$ select * from public.reserve_razorpay_test_order(
 'd18c0000-0000-4000-8000-000000000013', 'd18c0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123') $$,
 'P0001', 'Booking is not available for payment', 'cancelled bookings cannot create orders');
reset role;
select is((select count(*)::int from public.razorpay_test_orders where booking_id in (
 'd18c0000-0000-4000-8000-000000000010', 'd18c0000-0000-4000-8000-000000000011',
 'd18c0000-0000-4000-8000-000000000012', 'd18c0000-0000-4000-8000-000000000013',
 'd18c0000-0000-4000-8000-000000000014')), 2, 'only two synthetic order records exist');
select throws_ok($$ delete from public.razorpay_test_orders $$,
 'P0001', 'Payment order history cannot be deleted', 'order history cannot be silently deleted');
select is((select status from public.financial_approval_control), 'NOT_APPROVED', 'financial approval remains unapproved');
select is((select count(*)::int from public.occurrence_earnings_ledger l
 join public.booking_occurrences o on o.id = l.occurrence_id
 where o.booking_id in ('d18c0000-0000-4000-8000-000000000010',
 'd18c0000-0000-4000-8000-000000000011', 'd18c0000-0000-4000-8000-000000000012')), 0,
 'orders do not create cook earnings');
select is((select status from public.booking_occurrences where id='d18c0000-0000-4000-8000-000000000015'),
 'scheduled', 'order creation does not change occurrence execution');
select ok(exists (select 1 from pg_constraint where conrelid='public.occurrence_earnings_ledger'::regclass
 and pg_get_constraintdef(oid) like '%payable_paise = 0%'), 'zero-payable constraint remains active');

select * from finish();
rollback;
