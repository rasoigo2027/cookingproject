begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, raw_user_meta_data) values
 ('d18e0000-0000-4000-8000-000000000001', 'payment-customer@example.test', '{"account_type":"customer","full_name":"Fixture"}'),
 ('d18e0000-0000-4000-8000-000000000002', 'payment-other@example.test', '{"account_type":"customer","full_name":"Fixture"}'),
 ('d18e0000-0000-4000-8000-000000000003', 'payment-cook@example.test', '{}'),
 ('d18e0000-0000-4000-8000-000000000004', 'payment-admin@example.test', '{}');
insert into public.cook_profiles
 (id, display_name, supported_cuisines, service_postal_codes, available_weekdays, available_from, available_to, is_active)
values ('d18e0000-0000-4000-8000-000000000003', 'Fixture Cook', array['North Indian'],
 array['411001'], array[1,2,3,4,5,6,7]::smallint[], '00:00', '23:59', true);
insert into public.customer_addresses (id, user_id, label, address_line_1, city, state, postal_code)
values ('d18e0000-0000-4000-8000-000000000005', 'd18e0000-0000-4000-8000-000000000001',
 'Home', 'Fixture street', 'Pune', 'Maharashtra', '411001');
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type,
  service_date, start_time, end_time, assignment_mode)
select booking, 'd18e0000-0000-4000-8000-000000000001', 'd18e0000-0000-4000-8000-000000000005',
 'd18e0000-0000-4000-8000-000000000003', 'Fixture Cook', 2, 'one_time',
 current_date + 1, '09:00', '10:00', 'choose'
from unnest(array[
 'd18e0000-0000-4000-8000-000000000010',
 'd18e0000-0000-4000-8000-000000000011',
 'd18e0000-0000-4000-8000-000000000012'
]::uuid[]) booking;
insert into public.booking_quotes
 (booking_id, customer_id, request_id, request_details, currency, frequency, selected_items,
  service_duration_minutes, pricing_key, pricing_updated_at, base_price, per_visit_price, visit_count, total)
select booking, 'd18e0000-0000-4000-8000-000000000001', gen_random_uuid(), '{}', 'INR', 'one_time',
 '[{"kind":"dish","quantity":1}]', 60, 'fixture', clock_timestamp(), 200, 200, 1, 200
from unnest(array[
 'd18e0000-0000-4000-8000-000000000010',
 'd18e0000-0000-4000-8000-000000000011',
 'd18e0000-0000-4000-8000-000000000012'
]::uuid[]) booking;
set constraints one_time_booking_requires_quote immediate;
select set_config('request.jwt.claim.sub', 'd18e0000-0000-4000-8000-000000000004', true);
select set_config('rasoigo.occurrence_event_reason', 'Synthetic payment test', true);
insert into public.booking_occurrences (id, booking_id, service_date, start_time, end_time, status, assigned_cook_id)
values ('d18e0000-0000-4000-8000-000000000015', 'd18e0000-0000-4000-8000-000000000010',
 current_date + 1, '09:00', '10:00', 'scheduled', 'd18e0000-0000-4000-8000-000000000003');

select ok(not has_table_privilege('authenticated', 'public.razorpay_test_verified_payments', 'select'),
 'customers cannot access other payment records');
select ok(not has_table_privilege('service_role', 'public.razorpay_test_verified_payments', 'insert'),
 'service role cannot insert verified payments directly');
select ok(not has_function_privilege('authenticated',
 'public.record_razorpay_test_verified_payment(uuid,uuid,text,text,text,bigint,text)', 'execute'),
 'customers cannot claim a payment is verified through the RPC');
select ok(not has_function_privilege('anon',
 'public.record_razorpay_test_payment_review(uuid,uuid,text,text,text,text)', 'execute'),
 'anonymous users cannot write payment reviews');

set local role service_role;
create temporary table payment_orders as
select booking, row.claim_id, row.receipt,
 case booking
  when 'd18e0000-0000-4000-8000-000000000010'::uuid then 'order_PaymentFixture1'
  when 'd18e0000-0000-4000-8000-000000000011'::uuid then 'order_PaymentFixture2'
  else 'order_PaymentFixture3' end as order_id
from unnest(array[
 'd18e0000-0000-4000-8000-000000000010',
 'd18e0000-0000-4000-8000-000000000011',
 'd18e0000-0000-4000-8000-000000000012'
]::uuid[]) booking
cross join lateral public.reserve_razorpay_test_order(
 booking, 'd18e0000-0000-4000-8000-000000000001', 'rzp_test_Fixture123') row;
select public.complete_razorpay_test_order(booking, 'd18e0000-0000-4000-8000-000000000001',
 claim_id, order_id, 20000, 'INR', receipt) from payment_orders;

select is((select count(*)::int from public.get_razorpay_test_payment_context(
 'd18e0000-0000-4000-8000-000000000010', 'd18e0000-0000-4000-8000-000000000002',
 'order_PaymentFixture1', 'rzp_test_Fixture123')), 0, 'another customer cannot retrieve payment context');
select is((select count(*)::int from public.get_razorpay_test_payment_context(
 'd18e0000-0000-4000-8000-000000000010', 'd18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture2', 'rzp_test_Fixture123')), 0, 'another order cannot be substituted');
select is((select count(*)::int from public.get_razorpay_test_payment_context(
 'd18e0000-0000-4000-8000-000000000010', 'd18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1', 'rzp_test_Different')), 0, 'another key cannot verify the order');
select throws_ok($$ select public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_Fixture1','rzp_test_Fixture123',19999,'INR') $$,
 'P0001','Payment order not found','incorrect amounts cannot be recorded');
select throws_ok($$ select public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_Fixture1','rzp_test_Fixture123',20000,'USD') $$,
 'P0001','Payment order not found','incorrect currencies cannot be recorded');
select is(public.record_razorpay_test_payment_review(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_FailedAttempt','rzp_test_Fixture123','provider_failed'),
 'recorded','a failed payment attempt is retained without claiming success');
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_Fixture1','rzp_test_Fixture123',20000,'INR'),
 'verified','matching synthetic captured payment is recorded');
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_Fixture1','rzp_test_Fixture123',20000,'INR'),
 'verified','duplicate verification is idempotent');
select is((select count(*)::int from public.razorpay_test_verified_payments
 where provider_payment_id='pay_Fixture1'),1,'one payment record exists after retries');
select is((select amount_paise from public.razorpay_test_verified_payments
 where provider_payment_id='pay_Fixture1'),20000::bigint,'record retains quote-linked paise');
select is(public.record_razorpay_test_payment_review(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_Fixture1','rzp_test_Fixture123','provider_failed'),
 'review_required','a failed status contradicting an earlier capture requires review');
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000011','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture2','pay_Fixture1','rzp_test_Fixture123',20000,'INR'),
 'review_required','a payment identifier cannot be attached to a different order');
select is((select count(*)::int from public.razorpay_test_payment_reviews
 where booking_id='d18e0000-0000-4000-8000-000000000011' and reason='payment_reference_conflict'),
 1,'payment reference conflicts require reconciliation');
select public.record_razorpay_test_payment_review(
 'd18e0000-0000-4000-8000-000000000011','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture2','pay_Fixture2','rzp_test_Fixture123','provider_unavailable');
select public.record_razorpay_test_payment_review(
 'd18e0000-0000-4000-8000-000000000011','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture2','pay_Fixture2','rzp_test_Fixture123','provider_unavailable');
select is((select count(*)::int from public.razorpay_test_payment_reviews
 where provider_payment_id='pay_Fixture2' and reason='provider_unavailable'),
 1,'uncertain provider outcomes are recorded idempotently');
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000011','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture2','pay_Fixture2','rzp_test_Fixture123',20000,'INR'),
 'review_required','later captured evidence does not silently clear an unresolved review');
select is((select count(*)::int from public.razorpay_test_verified_payments
 where provider_payment_id='pay_Fixture2'),1,'captured evidence is retained during review');
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_SecondCapture','rzp_test_Fixture123',20000,'INR'),
 'review_required','multiple captured payments require review');
select is((select count(*)::int from public.razorpay_test_verified_payments
 where booking_id='d18e0000-0000-4000-8000-000000000010'),2,'distinct captured payments are retained, not conflated');
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000010','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture1','pay_Fixture1','rzp_test_Fixture123',20000,'INR'),
 'review_required','a duplicate-capture flag blocks the earlier payment as well');
select public.admin_record_manual_customer_collection(
 'd18e0000-0000-4000-8000-000000000020', 'd18e0000-0000-4000-8000-000000000012',
 10000, 'upi', 'SYNTHETIC-PAYMENT-CLAIM', '2020-01-01 10:00+05:30', 'Synthetic receipt',
 'd18e0000-0000-4000-8000-000000000004');
reset role;
update public.customer_bookings set status='cancelled', end_time='10:30' where id='d18e0000-0000-4000-8000-000000000012';
set local role service_role;
select is(public.record_razorpay_test_verified_payment(
 'd18e0000-0000-4000-8000-000000000012','d18e0000-0000-4000-8000-000000000001',
 'order_PaymentFixture3','pay_Fixture3','rzp_test_Fixture123',20000,'INR'),
 'review_required','a captured payment after cancellation or manual claim needs review');
select is((select count(*)::int from public.razorpay_test_payment_reviews
 where booking_id='d18e0000-0000-4000-8000-000000000012'
 and reason in ('cancelled_booking','manual_collection_conflict')),2,
 'cancellation and manual collection conflicts are both retained');
select is((select count(*)::int from public.razorpay_test_payment_reviews
 where booking_id='d18e0000-0000-4000-8000-000000000012' and reason='booking_changed'),1,
 'a booking duration changed since its quote requires review');
reset role;
select throws_ok($$ delete from public.razorpay_test_verified_payments $$,
 'P0001','Occurrence assignment events are immutable','verified payments cannot be silently deleted');
select throws_ok($$ update public.razorpay_test_payment_reviews set reason='provider_unavailable' $$,
 'P0001','Occurrence assignment events are immutable','review history cannot be silently rewritten');
select is((select status from public.financial_approval_control),'NOT_APPROVED','financial approval remains unapproved');
select is((select count(*)::int from public.occurrence_earnings_ledger l
 join public.booking_occurrences o on o.id=l.occurrence_id
 where o.booking_id='d18e0000-0000-4000-8000-000000000010'),0,'payment verification creates no cook earnings');
select ok(exists (select 1 from pg_constraint where conrelid='public.occurrence_earnings_ledger'::regclass
 and pg_get_constraintdef(oid) like '%payable_paise = 0%'), 'zero-payable constraint remains active');

select * from finish();
rollback;
