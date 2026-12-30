begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();
insert into auth.users (id,email,raw_user_meta_data) values
 ('d18a0000-0000-4000-8000-000000000001','webhook-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
 ('d18a0000-0000-4000-8000-000000000002','webhook-cook@example.test','{}');
insert into public.cook_profiles
 (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
values ('d18a0000-0000-4000-8000-000000000002','Fixture',array['North Indian'],
 array['411001'],array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
values ('d18a0000-0000-4000-8000-000000000003','d18a0000-0000-4000-8000-000000000001',
 'Home','Fixture street','Pune','Maharashtra','411001');
insert into public.customer_bookings
 (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,service_date,start_time,end_time,assignment_mode)
select booking,'d18a0000-0000-4000-8000-000000000001','d18a0000-0000-4000-8000-000000000003',
 'd18a0000-0000-4000-8000-000000000002','Fixture',2,'one_time',current_date+1,'09:00','10:00','choose'
from unnest(array['d18a0000-0000-4000-8000-000000000010','d18a0000-0000-4000-8000-000000000011']::uuid[]) booking;
insert into public.booking_quotes
 (booking_id,customer_id,request_id,request_details,currency,frequency,selected_items,service_duration_minutes,
  pricing_key,pricing_updated_at,base_price,per_visit_price,visit_count,total)
select booking,'d18a0000-0000-4000-8000-000000000001',gen_random_uuid(),'{}','INR','one_time',
 '[{"kind":"dish","quantity":1}]',60,'fixture',clock_timestamp(),200,200,1,200
from unnest(array['d18a0000-0000-4000-8000-000000000010','d18a0000-0000-4000-8000-000000000011']::uuid[]) booking;
set constraints one_time_booking_requires_quote immediate;

select ok(not has_table_privilege('authenticated','public.razorpay_test_webhook_events','select'),
 'customers cannot read webhook events');
select ok(not has_function_privilege('authenticated',
 'public.process_razorpay_test_webhook(text,text,text,text,text,bigint,text,text,boolean,bigint)','execute'),
 'customers cannot submit trusted webhook events directly');
select ok(not has_function_privilege('authenticated','public.admin_razorpay_test_webhook_reviews(integer)','execute'),
 'customers cannot read admin webhook reviews');
set local role service_role;
create temporary table webhook_orders as
select booking, r.claim_id, r.receipt,
 case when booking='d18a0000-0000-4000-8000-000000000010'::uuid
 then 'order_WebhookOne' else 'order_WebhookTwo' end as order_id
from unnest(array['d18a0000-0000-4000-8000-000000000010','d18a0000-0000-4000-8000-000000000011']::uuid[]) booking
cross join lateral public.reserve_razorpay_test_order(booking,'d18a0000-0000-4000-8000-000000000001','rzp_test_Fixture') r;
select public.complete_razorpay_test_order(booking,'d18a0000-0000-4000-8000-000000000001',
 claim_id,order_id,20000,'INR',receipt) from webhook_orders;
select public.record_razorpay_test_verified_payment(
 'd18a0000-0000-4000-8000-000000000010','d18a0000-0000-4000-8000-000000000001',
 'order_WebhookOne','pay_WebhookOne','rzp_test_Fixture',20000,'INR');

select is(public.process_razorpay_test_webhook('evt_1',repeat('1',64),'payment.captured',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','captured',true,null),'matched',
 'captured event matches an independently verified payment');
select is(public.process_razorpay_test_webhook('evt_1',repeat('1',64),'payment.captured',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','captured',true,null),'duplicate',
 'duplicate delivery is idempotent');
select is(public.process_razorpay_test_webhook('evt_1_copy',repeat('1',64),'payment.captured',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','captured',true,null),'duplicate',
 'the same signed body with another event id cannot be reprocessed');
select is(public.process_razorpay_test_webhook('evt_2',repeat('2',64),'order.paid',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','paid',true,20000),'matched',
 'a paid order matches the independently verified payment');
select is(public.process_razorpay_test_webhook('evt_3',repeat('3',64),'payment.authorized',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','authorized',false,null),'observed',
 'out-of-order authorization does not overwrite verification');
select is(public.process_razorpay_test_webhook('evt_failed_first',repeat('b',64),'payment.failed',
 'order_WebhookTwo','pay_LateCapture',20000,'INR','failed',false,null),'observed',
 'a failure before capture is retained as an observation');
select is(public.record_razorpay_test_verified_payment(
 'd18a0000-0000-4000-8000-000000000011','d18a0000-0000-4000-8000-000000000001',
 'order_WebhookTwo','pay_LateCapture','rzp_test_Fixture',20000,'INR'),'review_required',
 'a later captured payment cannot silently clear the earlier failed event');
select is(public.process_razorpay_test_webhook('evt_4',repeat('4',64),'payment.captured',
 'order_WebhookTwo','pay_Unverified',20000,'INR','captured',true,null),'review_required',
 'an unverified captured payment requires review');
select is(public.process_razorpay_test_webhook('evt_5',repeat('5',64),'payment.captured',
 'order_Unknown','pay_Unknown',20000,'INR','captured',true,null),'review_required',
 'unknown orders require review');
select is(public.process_razorpay_test_webhook('evt_6',repeat('6',64),'payment.captured',
 'order_WebhookOne','pay_WebhookOne',19999,'INR','captured',true,null),'review_required',
 'amount mismatch requires review');
select is(public.process_razorpay_test_webhook('evt_7',repeat('7',64),'payment.failed',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','failed',false,null),'review_required',
 'a failure after verification requires review');
select is(public.process_razorpay_test_webhook('evt_8',repeat('8',64),'unrecognized.event',
 null,null,null,null,null,null,null),'ignored','unknown event types are retained and ignored');
select is(public.process_razorpay_test_webhook('evt_9',repeat('9',64),'invalid.payload',
 null,null,null,null,null,null,null),'review_required','signed malformed payloads require review');
select is(public.process_razorpay_test_webhook('evt_1',repeat('a',64),'payment.captured',
 'order_WebhookOne','pay_WebhookOne',20000,'INR','captured',true,null),'conflict',
 'a reused event id with different content is recorded as a conflict');
select is((select count(*)::int from public.razorpay_test_webhook_conflicts where event_id='evt_1'),1,
 'conflicting delivery is retained');
select is((select count(*)::int from public.razorpay_test_verified_payments where provider_payment_id='pay_WebhookOne'),1,
 'webhooks never overwrite the existing verified payment');
select ok((select count(*) >= 3 from public.admin_razorpay_test_webhook_reviews()),
 'review-required and conflicting events appear in the admin review RPC');
reset role;
select throws_ok($$ delete from public.razorpay_test_webhook_events $$,'P0001',
 'Occurrence assignment events are immutable','webhook events cannot be deleted');
select is((select status from public.financial_approval_control),'NOT_APPROVED','financial gate remains unapproved');
select ok(exists (select 1 from pg_constraint where conrelid='public.occurrence_earnings_ledger'::regclass
 and pg_get_constraintdef(oid) like '%payable_paise = 0%'),'zero-payable constraint remains active');
select * from finish();
rollback;
