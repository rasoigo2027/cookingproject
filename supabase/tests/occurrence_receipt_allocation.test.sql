begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id,email,raw_user_meta_data) values
 ('d17e0000-0000-4000-8000-000000000001','task17c-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
 ('d17e0000-0000-4000-8000-000000000002','task17c-cook@example.test','{}'),
 ('d17e0000-0000-4000-8000-000000000003','task17c-admin@example.test','{}'),
 ('d17e0000-0000-4000-8000-000000000004','task17c-other@example.test','{}');
select public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000020', 'approve', 0, '2020-01-01 00:00+00',
 'Synthetic approver', 'Rollback-only test evidence', 'Synthetic test approval',
 'd17e0000-0000-4000-8000-000000000003');
insert into public.cook_profiles
 (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
values ('d17e0000-0000-4000-8000-000000000002','Fixture Cook',array['North Indian'],array['411001'],
 array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
values ('d17e0000-0000-4000-8000-000000000005','d17e0000-0000-4000-8000-000000000001',
 'Home','Fixture street','Pune','Maharashtra','411001');
insert into public.customer_bookings
 (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,service_date,start_time,end_time,assignment_mode)
select booking,'d17e0000-0000-4000-8000-000000000001','d17e0000-0000-4000-8000-000000000005',
 'd17e0000-0000-4000-8000-000000000002','Fixture Cook',2,'one_time',
 (statement_timestamp() at time zone 'Asia/Kolkata')::date,'00:00','01:00','choose'
from unnest(array['d17e0000-0000-4000-8000-000000000006','d17e0000-0000-4000-8000-000000000007']::uuid[]) booking;
insert into public.customer_bookings
 (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,subscription_start_date,weekdays,start_time,end_time,assignment_mode)
values ('d17e0000-0000-4000-8000-000000000008','d17e0000-0000-4000-8000-000000000001',
 'd17e0000-0000-4000-8000-000000000005','d17e0000-0000-4000-8000-000000000002','Fixture Cook',2,'recurring',
 (statement_timestamp() at time zone 'Asia/Kolkata')::date - 1,array[1,2,3,4,5,6,7]::smallint[],'00:00','01:00','choose');
insert into public.booking_quotes
 (booking_id,customer_id,request_id,request_details,currency,frequency,selected_items,service_duration_minutes,
  pricing_key,pricing_updated_at,base_price,per_visit_price,visit_count,total,confirmed_at)
values
 ('d17e0000-0000-4000-8000-000000000006','d17e0000-0000-4000-8000-000000000001',
  'd17e0000-0000-4000-8000-000000000020','{}','INR','one_time','[{"kind":"dish","quantity":1}]',60,'fixture',clock_timestamp(),1000,1000,1,1000,clock_timestamp()),
 ('d17e0000-0000-4000-8000-000000000007','d17e0000-0000-4000-8000-000000000001',
  'd17e0000-0000-4000-8000-000000000021','{}','INR','one_time','[{"kind":"dish","quantity":1}]',60,'fixture',clock_timestamp(),1000,1000,1,1000,'2020-01-01'),
 ('d17e0000-0000-4000-8000-000000000008','d17e0000-0000-4000-8000-000000000001',
  'd17e0000-0000-4000-8000-000000000022','{}','INR','monthly_once','[]',60,'fixture',clock_timestamp(),1000,1000,26,26000,clock_timestamp());
set constraints one_time_booking_requires_quote immediate;
select set_config('request.jwt.claim.sub','d17e0000-0000-4000-8000-000000000003',true);
select set_config('rasoigo.occurrence_event_reason','Fixture',true);
insert into public.booking_occurrences (id,booking_id,service_date,start_time,end_time,status,assigned_cook_id) values
 ('d17e0000-0000-4000-8000-000000000010','d17e0000-0000-4000-8000-000000000006',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'00:00','01:00','scheduled','d17e0000-0000-4000-8000-000000000002'),
 ('d17e0000-0000-4000-8000-000000000011','d17e0000-0000-4000-8000-000000000006',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'01:00','02:00','scheduled','d17e0000-0000-4000-8000-000000000002'),
 ('d17e0000-0000-4000-8000-000000000012','d17e0000-0000-4000-8000-000000000008',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'02:00','03:00','scheduled','d17e0000-0000-4000-8000-000000000002');

select ok(not has_table_privilege('authenticated','public.occurrence_receipt_allocation_events','select'),'customers cannot read allocation events');
select ok(not has_table_privilege('service_role','public.occurrence_receipt_allocation_events','insert'),'service role cannot bypass allocation RPC');
select ok(not has_function_privilege('authenticated','public.admin_allocate_occurrence_receipt(uuid,uuid,uuid,bigint,text,uuid)','execute'),'customers and cooks cannot allocate');
select ok(not has_function_privilege('authenticated','public.admin_record_quote_breakdown_observation(uuid,uuid,bigint,bigint,bigint,text,uuid)','execute'),'customers and cooks cannot report breakdowns');
select ok((select tax_amount_paise is null and customer_discount_paise is null
 and rasoigo_subsidy_paise is null and not financial_breakdown_verified
 from public.booking_quotes where booking_id='d17e0000-0000-4000-8000-000000000006'),
 'new quote tax, discount and funding remain unknown');
select throws_ok($$ update public.booking_quotes set tax_amount_paise=0 where booking_id='d17e0000-0000-4000-8000-000000000006' $$,
 'P0001','Confirmed booking quotes are immutable','quote cannot be rewritten');

set local role service_role;
create temporary table breakdown as
select public.admin_record_quote_breakdown_observation(
 'd17e0000-0000-4000-8000-000000000030','d17e0000-0000-4000-8000-000000000006',
 1000,2000,2000,'Fixture invoice reported','d17e0000-0000-4000-8000-000000000003') as id;
select is(public.admin_record_quote_breakdown_observation(
 'd17e0000-0000-4000-8000-000000000030','d17e0000-0000-4000-8000-000000000006',
 1000,2000,2000,'Fixture invoice reported','d17e0000-0000-4000-8000-000000000003'),
 (select id from breakdown),'breakdown observation is idempotent');
select throws_ok($$ select public.admin_record_quote_breakdown_observation(
 'd17e0000-0000-4000-8000-000000000031','d17e0000-0000-4000-8000-000000000007',
 0,0,0,'Fixture invoice reported','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','A future one-time quote is required','historical quotes cannot be backfilled');
select throws_ok($$ select public.admin_record_quote_breakdown_observation(
 'd17e0000-0000-4000-8000-000000000032','d17e0000-0000-4000-8000-000000000008',
 0,0,0,'Fixture invoice reported','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','A future one-time quote is required','monthly breakdowns remain disabled');
select throws_ok($$ select public.admin_record_quote_breakdown_observation(
 'd17e0000-0000-4000-8000-000000000033','d17e0000-0000-4000-8000-000000000006',
 null,0,0,'Fixture invoice reported','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','Invalid breakdown observation','unknown tax is not treated as zero');
reset role;
select is((select verification_status from public.quote_breakdown_observations where id=(select id from breakdown)),
 'unverified','reported tax and subsidy are not trusted evidence');
select throws_ok($$ update public.quote_breakdown_observations set verification_status='verified' where id=(select id from breakdown) $$,
 'P0001','Occurrence assignment events are immutable','reported breakdown cannot be promoted in place');

set local role service_role;
create temporary table receipt_one as select public.admin_record_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000040','d17e0000-0000-4000-8000-000000000006',70000,'upi',
 'TASK17C-ONE','2020-01-01 10:00+05:30','Fixture request','d17e0000-0000-4000-8000-000000000003') as id;
create temporary table receipt_two as select public.admin_record_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000041','d17e0000-0000-4000-8000-000000000006',50000,'upi',
 'TASK17C-TWO','2020-01-01 10:00+05:30','Fixture request','d17e0000-0000-4000-8000-000000000003') as id;
create temporary table monthly_receipt as select public.admin_record_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000044','d17e0000-0000-4000-8000-000000000008',50000,'upi',
 'TASK17C-MONTHLY','2020-01-01 10:00+05:30','Fixture request','d17e0000-0000-4000-8000-000000000003') as id;
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000050',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000010',10000,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','A verified collection is required','pending collection cannot be allocated');
select public.admin_review_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000042',(select id from receipt_one),'verified',null,null,
 'Fixture bank review',true,false,'d17e0000-0000-4000-8000-000000000003');
select public.admin_review_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000043',(select id from receipt_two),'verified',null,null,
 'Fixture bank review',true,false,'d17e0000-0000-4000-8000-000000000003');
select public.admin_review_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000045',(select id from monthly_receipt),'verified',null,null,
 'Fixture bank review',true,false,'d17e0000-0000-4000-8000-000000000003');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000046',(select id from monthly_receipt),
 'd17e0000-0000-4000-8000-000000000012',1,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','A matching one-time quote is required','monthly package allocations remain blocked');
create temporary table allocation_one as select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000050',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000010',40000,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') as id;
select is((select recognition_status from public.occurrence_receipt_allocation_events where id=(select id from allocation_one)),
 'provisional','gross reference is never recognized as eligible funding');
select is(public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000050',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000010',40000,'Fixture allocation','d17e0000-0000-4000-8000-000000000003'),
 (select id from allocation_one),'allocation retry is idempotent');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000050',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000010',1,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','Request ID already used for a different allocation','request key cannot change amount');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000051',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000010',1,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','An active allocation already exists for this receipt and visit','duplicate active allocation is rejected');
select lives_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000052',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000011',20000,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'one verified collection can fund separate occurrences explicitly');
select lives_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000053',(select id from receipt_two),
 'd17e0000-0000-4000-8000-000000000010',40000,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'multiple collections can be attributed to one occurrence');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000054',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000011',10001,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','Allocation exceeds the verified collection balance','receipt cannot be over-allocated');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000055',(select id from receipt_two),
 'd17e0000-0000-4000-8000-000000000011',1,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','Allocation exceeds the quoted booking total','booking gross cannot exceed quoted total');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000056',(select id from receipt_two),
 'd17e0000-0000-4000-8000-000000000012',1,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','Collection and occurrence do not match','cross-booking allocation is rejected');

select public.admin_review_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000060',(select id from receipt_one),'refund',15000,'TASK17C-REFUND',
 'Fixture bank review',true,true,'d17e0000-0000-4000-8000-000000000003');
select is((select bool_and(source_disputed) from public.admin_occurrence_receipt_allocations()
 where collection_id=(select id from receipt_one)),true,'refund marks over-allocated receipt for review');
select throws_ok($$ select public.admin_release_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000061',(select id from allocation_one),40001,
 'Fixture correction','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','Adjustment exceeds the allocated amount','release cannot exceed its allocation');
create temporary table adjustment as select public.admin_release_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000061',(select id from allocation_one),5000,
 'Fixture correction','d17e0000-0000-4000-8000-000000000003') as id;
select is(public.admin_release_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000061',(select id from allocation_one),5000,
 'Fixture correction','d17e0000-0000-4000-8000-000000000003'),(select id from adjustment),
 'adjustment retry is idempotent');
select is((select source_disputed from public.admin_occurrence_receipt_allocations()
 where allocation_id=(select id from allocation_one)),false,'audited release resolves gross discrepancy');
select is((select jsonb_array_length(release_history) from public.admin_occurrence_receipt_allocations()
 where allocation_id=(select id from allocation_one)),1,'release and reason remain in history');
select lives_ok($$ select public.admin_release_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000062',(select id from allocation_one),35000,
 'Fixture correction','d17e0000-0000-4000-8000-000000000003') $$,
 'remaining reference can be released without changing its history');
select lives_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000063',(select id from receipt_one),
 'd17e0000-0000-4000-8000-000000000010',30000,'Fixture reallocation','d17e0000-0000-4000-8000-000000000003') $$,
 'a fully released reference can be replaced with a new audited reference');
select public.admin_review_manual_customer_collection(
 'd17e0000-0000-4000-8000-000000000064',(select id from receipt_two),'reversed',null,null,
 'Incorrect fixture receipt',false,true,'d17e0000-0000-4000-8000-000000000003');
select is((select bool_and(source_disputed) from public.admin_occurrence_receipt_allocations()
 where collection_id=(select id from receipt_two)),true,'reversed receipt flags its unchanged reference');
select throws_ok($$ select public.admin_allocate_occurrence_receipt(
 'd17e0000-0000-4000-8000-000000000065',(select id from receipt_two),
 'd17e0000-0000-4000-8000-000000000011',1,'Fixture allocation','d17e0000-0000-4000-8000-000000000003') $$,
 'P0001','A verified collection is required','reversed receipts cannot fund new references');
reset role;
select throws_ok($$ update public.occurrence_receipt_allocation_events set amount_paise=1 where id=(select id from allocation_one) $$,
 'P0001','Occurrence assignment events are immutable','allocation history cannot be rewritten');

select set_config('request.jwt.claim.sub','d17e0000-0000-4000-8000-000000000002',true);
set local role authenticated;
select public.accept_occurrence_assignment('d17e0000-0000-4000-8000-000000000010','1.0');
select public.accept_occurrence_assignment('d17e0000-0000-4000-8000-000000000011','1.0');
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000010','arrive');
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000011','arrive');
select set_config('request.jwt.claim.sub','d17e0000-0000-4000-8000-000000000001',true);
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000010','verify');
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000011','verify');
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000011','cancel','Fixture cancellation');
select set_config('request.jwt.claim.sub','d17e0000-0000-4000-8000-000000000002',true);
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000010','start');
select public.transition_occurrence_visit('d17e0000-0000-4000-8000-000000000010','complete');
select is((select count(*)::int from public.my_occurrence_cancellation_earnings_review()
 where occurrence_id='d17e0000-0000-4000-8000-000000000011'),1,'performing cook sees blocked cancellation separately');
select set_config('request.jwt.claim.sub','d17e0000-0000-4000-8000-000000000004',true);
select is((select count(*)::int from public.my_occurrence_cancellation_earnings_review()),0,'other users cannot see cancellation earnings');
reset role;
select is((select count(*)::int from public.occurrence_earnings_ledger
 where occurrence_id in ('d17e0000-0000-4000-8000-000000000010','d17e0000-0000-4000-8000-000000000011')
 and accrued_paise=0 and payable_paise=0 and financial_source_reference is null),2,
 'gross allocation and unverified breakdown cannot create earnings');
select * from finish();
rollback;
