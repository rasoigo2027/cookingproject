begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id,email,raw_user_meta_data) values
 ('d17c0000-0000-4000-8000-000000000001','task17b-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
 ('d17c0000-0000-4000-8000-000000000002','task17b-cook@example.test','{}'),
 ('d17c0000-0000-4000-8000-000000000003','task17b-admin@example.test','{}');
select public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000020', 'approve', 0, '2020-01-01 00:00+00',
 'Synthetic approver', 'Rollback-only test evidence', 'Synthetic test approval',
 'd17c0000-0000-4000-8000-000000000003');
insert into public.cook_profiles
 (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
values ('d17c0000-0000-4000-8000-000000000002','Fixture Cook',array['North Indian'],array['411001'],
 array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
values ('d17c0000-0000-4000-8000-000000000004','d17c0000-0000-4000-8000-000000000001',
 'Home','Fixture street','Pune','Maharashtra','411001');
insert into public.customer_bookings
 (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,
  subscription_start_date,weekdays,start_time,end_time,assignment_mode)
select booking,'d17c0000-0000-4000-8000-000000000001','d17c0000-0000-4000-8000-000000000004',
 'd17c0000-0000-4000-8000-000000000002','Fixture Cook',2,'recurring',
 (statement_timestamp() at time zone 'Asia/Kolkata')::date - 1,
 array[1,2,3,4,5,6,7]::smallint[],'00:00','01:00','choose'
from unnest(array['d17c0000-0000-4000-8000-000000000005',
 'd17c0000-0000-4000-8000-000000000006']::uuid[]) booking;
select set_config('request.jwt.claim.sub','d17c0000-0000-4000-8000-000000000003',true);
select set_config('rasoigo.occurrence_event_reason','Fixture',true);
insert into public.booking_occurrences (id,booking_id,service_date,start_time,end_time,status,assigned_cook_id)
values
 ('d17c0000-0000-4000-8000-000000000007','d17c0000-0000-4000-8000-000000000005',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'00:00','01:00','scheduled','d17c0000-0000-4000-8000-000000000002'),
 ('d17c0000-0000-4000-8000-000000000008','d17c0000-0000-4000-8000-000000000005',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'01:00','02:00','scheduled','d17c0000-0000-4000-8000-000000000002');

select ok(not has_table_privilege('authenticated','public.manual_customer_collections','select'),'customers cannot read manual collections');
select ok(not has_table_privilege('service_role','public.manual_customer_collections','insert'),'service role cannot directly create collections');
select ok(not has_table_privilege('service_role','public.manual_customer_collection_events','insert'),'service role cannot bypass review RPC');
select ok(not has_function_privilege('authenticated','public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)','execute'),'customers and cooks cannot verify');
select ok(not has_function_privilege('anon','public.admin_record_manual_customer_collection(uuid,uuid,bigint,text,text,timestamptz,text,uuid)','execute'),'anonymous users cannot record');
select ok(has_function_privilege('service_role','public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)','execute'),'authorized server can review');

set local role service_role;
create temporary table first_collection as
select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000010','d17c0000-0000-4000-8000-000000000005',40000,
 'upi','UTR-ONE','2020-01-01 10:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003') as id;
select is((select collection_status from public.admin_manual_customer_collections() where id=(select id from first_collection)),
 'pending','new receipt remains pending');
select is((select customer_id from public.admin_manual_customer_collections() where id=(select id from first_collection)),
 'd17c0000-0000-4000-8000-000000000001'::uuid,'customer is derived from booking');
select is(public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000010','d17c0000-0000-4000-8000-000000000005',40000,
 'upi','UTR-ONE','2020-01-01 10:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003'),
 (select id from first_collection),'identical collection request is idempotent');
select throws_ok($$ select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000010','d17c0000-0000-4000-8000-000000000005',40001,
 'upi','UTR-ONE','2020-01-01 10:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Request ID already used for different collection details','request key cannot change amount');
select throws_ok($$ select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000011','d17c0000-0000-4000-8000-000000000005',100,
 'bank_transfer',' utr-one ','2020-01-01 10:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003') $$,
 '23505',null,'reference reuse is rejected across methods and case');
select throws_ok($$ select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000011','d17c0000-0000-4000-8000-000000000005',100,
 'upi','UTR-FUTURE',clock_timestamp()+interval '1 hour','Reported by customer','d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Invalid collection details','future receipt times are rejected');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000020',(select id from first_collection),'verified',null,null,
 'Bank statement reviewed',false,false,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Invalid review details','bank review attestation is required');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000019',(select id from first_collection),'refund',100,'PENDING-REFUND',
 'Refund bank entry checked',true,true,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Only verified collections can be refunded or reversed','pending amounts cannot be refunded as received funds');
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000020',(select id from first_collection),'verified',null,null,
 'Bank statement reviewed',true,false,'d17c0000-0000-4000-8000-000000000003'),'verified','admin verifies actual receipt');
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000020',(select id from first_collection),'verified',null,null,
 'Bank statement reviewed',true,false,'d17c0000-0000-4000-8000-000000000003'),'verified','verification retry is idempotent');
select is((select jsonb_array_length(history) from public.admin_manual_customer_collections() where id=(select id from first_collection)),
 1,'verification retry produces one audit event');
select is((select history->0->>'actor_id' from public.admin_manual_customer_collections() where id=(select id from first_collection)),
 'd17c0000-0000-4000-8000-000000000003','verification history retains the admin actor');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000018',(select id from first_collection),'refund',100,'UNREVIEWED-REFUND',
 'Refund bank entry checked',true,false,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','A post-payout review is required','unlinked payout history is reviewed even without a linked payout');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000021',(select id from first_collection),'rejected',null,null,
 'Receipt was not found',false,false,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Collection is no longer pending','verified receipt cannot be silently rejected');

create temporary table rejected_collection as
select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000012','d17c0000-0000-4000-8000-000000000005',10000,
 'upi','UTR-TWO','2020-01-01 11:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003') as id;
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000022',(select id from rejected_collection),'rejected',null,null,
 'No matching bank entry',false,false,'d17c0000-0000-4000-8000-000000000003'),'rejected','admin can reject an unverified claim');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000023',(select id from rejected_collection),'verified',null,null,
 'Bank statement reviewed',true,false,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Collection is no longer pending','rejected receipt cannot be verified');

create temporary table partial_collection as
select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000013','d17c0000-0000-4000-8000-000000000005',20000,
 'bank_transfer','BANK-THREE','2020-01-01 12:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003') as id;
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000024',(select id from partial_collection),'verified',null,null,
 'Bank statement reviewed',true,false,'d17c0000-0000-4000-8000-000000000003'),'verified','a second partial receipt can be verified');
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000025',(select id from partial_collection),'refund',5000,'REFUND-ONE',
 'Refund bank entry checked',true,true,'d17c0000-0000-4000-8000-000000000003'),'refund','verified partial refund is recorded');
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000025',(select id from partial_collection),'refund',5000,'REFUND-ONE',
 'Refund bank entry checked',true,true,'d17c0000-0000-4000-8000-000000000003'),'refund','refund retry does not duplicate');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000026',(select id from partial_collection),'refund',16000,'REFUND-TWO',
 'Refund bank entry checked',true,true,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','Amount exceeds the remaining collection','refunds cannot exceed remaining receipt');
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000027',(select id from partial_collection),'reversed',null,null,
 'Incorrect receipt recorded',false,true,'d17c0000-0000-4000-8000-000000000003'),'reversed','correction reverses only the remaining amount');
select is((select refunded_paise from public.admin_manual_customer_collections() where id=(select id from partial_collection)),
 5000::bigint,'refund is shown separately');
select is((select reversed_paise from public.admin_manual_customer_collections() where id=(select id from partial_collection)),
 15000::bigint,'reversal preserves previous refund');
reset role;
select throws_ok($$ update public.manual_customer_collections set amount_paise=1 where id=(select id from first_collection) $$,
 'P0001','Occurrence assignment events are immutable','recorded collection cannot be edited');
select throws_ok($$ delete from public.manual_customer_collection_events where collection_id=(select id from first_collection) $$,
 'P0001','Occurrence assignment events are immutable','audit events cannot be deleted');

select set_config('request.jwt.claim.sub','d17c0000-0000-4000-8000-000000000002',true);
set local role authenticated;
select public.accept_occurrence_assignment('d17c0000-0000-4000-8000-000000000007','1.0');
select public.accept_occurrence_assignment('d17c0000-0000-4000-8000-000000000008','1.0');
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000007','arrive');
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000008','arrive');
select set_config('request.jwt.claim.sub','d17c0000-0000-4000-8000-000000000001',true);
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000007','verify');
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000008','verify');
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000008','cancel','Fixture cancellation');
select set_config('request.jwt.claim.sub','d17c0000-0000-4000-8000-000000000002',true);
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000007','start');
select public.transition_occurrence_visit('d17c0000-0000-4000-8000-000000000007','complete');
reset role;
select is((select count(*)::int from public.occurrence_earnings_ledger
 where occurrence_id in ('d17c0000-0000-4000-8000-000000000007','d17c0000-0000-4000-8000-000000000008')
 and accrued_paise=0 and payable_paise=0 and financial_source_reference is null),2,
 'verified receipts do not bypass missing tax, subsidy and allocation data');
set local role service_role;
select is((select count(*)::int from public.admin_occurrence_financial_blockers()
 where occurrence_id='d17c0000-0000-4000-8000-000000000007' and blocker='verified_collection_missing'),0,
 'verified receipt is distinguished from a missing receipt');
select is((select count(*)::int from public.admin_occurrence_financial_blockers()
 where occurrence_id='d17c0000-0000-4000-8000-000000000007'
 and blocker='verified_service_value_and_collection_allocation_unavailable'),1,
 'the remaining allocation and service value blocker is explicit');
select is((select count(*)::int from public.admin_occurrence_financial_blockers()
 where occurrence_id='d17c0000-0000-4000-8000-000000000008' and blocker='advance_collection_not_allocated'),1,
 'confirmed-arrival cancellation remains blocked until its advance is allocated');
reset role;

insert into public.booking_visits (id,booking_id,service_date,started_at,completed_at,completed_by_cook_id)
values ('d17c0000-0000-4000-8000-000000000040','d17c0000-0000-4000-8000-000000000006',
 (statement_timestamp() at time zone 'Asia/Kolkata')::date,clock_timestamp()-interval '2 seconds',
 clock_timestamp()-interval '1 second','d17c0000-0000-4000-8000-000000000002');
insert into public.cook_payouts (id,cook_id,amount,period_label,recorded_by)
values ('d17c0000-0000-4000-8000-000000000041','d17c0000-0000-4000-8000-000000000002',
 1,'Fixture','d17c0000-0000-4000-8000-000000000003');
insert into public.cook_payout_visits (payout_id,visit_id)
values ('d17c0000-0000-4000-8000-000000000041','d17c0000-0000-4000-8000-000000000040');
set local role service_role;
create temporary table paid_collection as
select public.admin_record_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000042','d17c0000-0000-4000-8000-000000000006',10000,
 'upi','UTR-PAID','2020-01-01 10:00+05:30','Reported by customer','d17c0000-0000-4000-8000-000000000003') as id;
select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000043',(select id from paid_collection),'verified',null,null,
 'Bank statement reviewed',true,false,'d17c0000-0000-4000-8000-000000000003');
select throws_ok($$ select public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000044',(select id from paid_collection),'refund',5000,'REFUND-PAID',
 'Refund bank entry checked',true,false,'d17c0000-0000-4000-8000-000000000003') $$,
 'P0001','A post-payout review is required','refund after payout requires explicit review');
select is(public.admin_review_manual_customer_collection(
 'd17c0000-0000-4000-8000-000000000044',(select id from paid_collection),'refund',5000,'REFUND-PAID',
 'Refund bank entry checked',true,true,'d17c0000-0000-4000-8000-000000000003'),'refund',
 'reviewed refund is recorded without modifying the payout');
reset role;
select is((select amount from public.cook_payouts where id='d17c0000-0000-4000-8000-000000000041'),
 1::numeric,'post-payout review never rewrites the payout');

select * from finish();
rollback;
