begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id,email,raw_user_meta_data) values
 ('d17a0000-0000-4000-8000-000000000001','task17a-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
 ('d17a0000-0000-4000-8000-000000000002','task17a-other@example.test','{"account_type":"customer","full_name":"Other"}'),
 ('d17a0000-0000-4000-8000-000000000003','task17a-cook@example.test','{}'),
 ('d17a0000-0000-4000-8000-000000000004','task17a-admin@example.test','{}');
insert into public.cook_profiles
 (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
values ('d17a0000-0000-4000-8000-000000000003','Fixture Cook',array['North Indian'],array['411001'],
 array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
values ('d17a0000-0000-4000-8000-000000000005','d17a0000-0000-4000-8000-000000000001',
 'Home','Fixture street','Pune','Maharashtra','411001');
insert into public.customer_bookings
 (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,
  subscription_start_date,weekdays,start_time,end_time,assignment_mode)
values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'd17a0000-0000-4000-8000-000000000005','d17a0000-0000-4000-8000-000000000003','Fixture Cook',2,'recurring',
 (statement_timestamp() at time zone 'Asia/Kolkata')::date - 1,
 array[1,2,3,4,5,6,7]::smallint[],'00:00','01:00','choose');
select set_config('request.jwt.claim.sub','d17a0000-0000-4000-8000-000000000004',true);
select set_config('rasoigo.occurrence_event_reason','Fixture',true);
insert into public.booking_occurrences (id,booking_id,service_date,start_time,end_time,status,assigned_cook_id) values
 ('d17a0000-0000-4000-8000-000000000010','d17a0000-0000-4000-8000-000000000006',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'00:00','01:00','scheduled','d17a0000-0000-4000-8000-000000000003'),
 ('d17a0000-0000-4000-8000-000000000011','d17a0000-0000-4000-8000-000000000006',
  (statement_timestamp() at time zone 'Asia/Kolkata')::date,'01:00','02:00','scheduled','d17a0000-0000-4000-8000-000000000003');

select ok(not has_table_privilege('authenticated','public.customer_financial_event_claims','select'),'customers cannot read raw financial claims');
select ok(not has_table_privilege('authenticated','public.customer_financial_event_claims','insert'),'customers cannot submit financial claims');
select ok(not has_table_privilege('service_role','public.customer_financial_event_claims','insert'),'no service-role provider writer is enabled');
select ok(not has_table_privilege('service_role','public.booking_discount_claims','insert'),'no service-role funding writer is enabled');
select ok(not has_function_privilege('authenticated','public.admin_occurrence_financial_blockers()','execute'),'blocker details are not public');
select ok(has_function_privilege('service_role','public.admin_occurrence_financial_blockers()','execute'),'admin server can inspect blockers');

insert into public.customer_financial_event_claims
 (id,booking_id,customer_id,provider,provider_account_reference,provider_event_id,provider_transaction_id,
  event_type,claimed_status,amount_paise,currency)
values
 ('d17a0000-0000-4000-8000-000000000020','d17a0000-0000-4000-8000-000000000006',
  'd17a0000-0000-4000-8000-000000000001','fixture-provider','fixture-account','event-1','transaction-1',
  'collection','succeeded',40000,'INR'),
 ('d17a0000-0000-4000-8000-000000000021','d17a0000-0000-4000-8000-000000000006',
  'd17a0000-0000-4000-8000-000000000001','fixture-provider','fixture-account','event-2','transaction-2',
  'collection','pending',20000,'INR'),
 ('d17a0000-0000-4000-8000-000000000022','d17a0000-0000-4000-8000-000000000006',
  'd17a0000-0000-4000-8000-000000000001','fixture-provider','fixture-account','event-3','transaction-3',
  'collection','failed',20000,'INR');
select is((select count(*)::int from public.customer_financial_event_claims
 where booking_id='d17a0000-0000-4000-8000-000000000006' and verification_status='unverified'),3,
 'successful, pending and failed fixture claims are all unverified');
select throws_ok($$ insert into public.customer_financial_event_claims
 (booking_id,customer_id,provider,provider_account_reference,provider_event_id,provider_transaction_id,event_type,claimed_status,amount_paise,currency)
 values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'fixture-provider','fixture-account','event-1','different','collection','succeeded',1,'INR') $$,
 '23505',null,'provider event id cannot be replayed with different data');
select throws_ok($$ insert into public.customer_financial_event_claims
 (booking_id,customer_id,provider,provider_account_reference,provider_event_id,provider_transaction_id,event_type,claimed_status,amount_paise,currency,verification_status)
 values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'fixture-provider','fixture-account','event-verified','transaction','collection','succeeded',1,'INR','verified') $$,
 '23514',null,'a claimed provider response cannot be marked verified');
select throws_ok($$ insert into public.customer_financial_event_claims
 (booking_id,customer_id,provider,provider_account_reference,provider_event_id,provider_transaction_id,event_type,claimed_status,amount_paise,currency)
 values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000002',
 'fixture-provider','fixture-account','wrong-owner','transaction','collection','succeeded',1,'INR') $$,
 'P0001','Claim customer does not own the booking','financial claims are bound to the booking customer');
insert into public.customer_financial_event_claims
 (booking_id,customer_id,provider,provider_account_reference,provider_event_id,provider_transaction_id,
  event_type,claimed_status,amount_paise,currency,related_event_id)
select 'd17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'fixture-provider','fixture-account',kind,kind,kind,'succeeded',10000,'INR',
 'd17a0000-0000-4000-8000-000000000020'
from unnest(array['refund','reversal','chargeback']) kind;
select is((select count(distinct event_type)::int from public.customer_financial_event_claims where related_event_id is not null),3,
 'refund, reversal and chargeback claims retain the original claim reference');
select throws_ok($$ insert into public.customer_financial_event_claims
 (booking_id,customer_id,provider,provider_account_reference,provider_event_id,provider_transaction_id,event_type,claimed_status,amount_paise,currency,related_event_id)
 values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'other-provider','fixture-account','wrong-provider','transaction','refund','succeeded',1,'INR',
 'd17a0000-0000-4000-8000-000000000020') $$,
 'P0001','Financial claim does not match its original collection claim','reversal claim cannot reference a different provider');
select throws_ok($$ update public.customer_financial_event_claims set amount_paise=1
 where id='d17a0000-0000-4000-8000-000000000020' $$,
 'P0001','Occurrence assignment events are immutable','financial claims are append-only');
select throws_ok($$ delete from public.customer_financial_event_claims
 where id='d17a0000-0000-4000-8000-000000000020' $$,
 'P0001','Occurrence assignment events are immutable','financial claims cannot be deleted');

insert into public.booking_discount_claims
 (booking_id,customer_id,occurrence_id,promotion_reference,claimed_service_value_paise,
  claimed_customer_discount_paise,claimed_funder,claimed_rasoigo_subsidy_paise,claimed_funding_reference)
values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'd17a0000-0000-4000-8000-000000000010','fixture-promo',100000,20000,'rasoigo',20000,'unverified-fixture');
select is((select verification_status from public.booking_discount_claims
 where booking_id='d17a0000-0000-4000-8000-000000000006' and promotion_reference='fixture-promo'),
 'unverified','discount funding reference is not proof of funding');
select throws_ok($$ insert into public.booking_discount_claims
 (booking_id,customer_id,occurrence_id,promotion_reference,claimed_service_value_paise,claimed_customer_discount_paise,claimed_funder,claimed_rasoigo_subsidy_paise)
 values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'd17a0000-0000-4000-8000-000000000010','fixture-promo',100000,20000,'rasoigo',20000) $$,
 '23505',null,'duplicate discount claim is rejected');
select throws_ok($$ insert into public.booking_discount_claims
 (booking_id,customer_id,promotion_reference,claimed_service_value_paise,claimed_customer_discount_paise,claimed_funder,claimed_rasoigo_subsidy_paise)
 values ('d17a0000-0000-4000-8000-000000000006','d17a0000-0000-4000-8000-000000000001',
 'invalid-funder',100000,20000,'third_party',10000) $$,
 '23514',null,'third-party funds cannot be labelled RasoiGo subsidy');
select throws_ok($$ update public.booking_discount_claims set verification_status='verified'
 where booking_id='d17a0000-0000-4000-8000-000000000006' and promotion_reference='fixture-promo' $$,
 'P0001','Occurrence assignment events are immutable','discount claims cannot be promoted in place');

select set_config('request.jwt.claim.sub','d17a0000-0000-4000-8000-000000000003',true);
set local role authenticated;
select public.accept_occurrence_assignment('d17a0000-0000-4000-8000-000000000010','1.0');
select public.accept_occurrence_assignment('d17a0000-0000-4000-8000-000000000011','1.0');
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000010','arrive');
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000011','arrive');
select set_config('request.jwt.claim.sub','d17a0000-0000-4000-8000-000000000001',true);
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000010','verify');
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000011','verify');
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000011','cancel','Fixture cancellation');
select set_config('request.jwt.claim.sub','d17a0000-0000-4000-8000-000000000003',true);
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000010','start');
select public.transition_occurrence_visit('d17a0000-0000-4000-8000-000000000010','complete');
reset role;
select is((select count(*)::int from public.occurrence_earnings_ledger where occurrence_id in
 ('d17a0000-0000-4000-8000-000000000010','d17a0000-0000-4000-8000-000000000011')
 and accrued_paise=0 and payable_paise=0 and financial_source_reference is null),2,
 'unverified claims do not accrue or fund completed or cancelled visits');
set local role service_role;
select is((select count(*)::int from public.admin_occurrence_financial_blockers()
 where occurrence_id='d17a0000-0000-4000-8000-000000000010'),4::int,'completed visit reports four missing source dependencies');
select is((select count(*)::int from public.admin_occurrence_financial_blockers()
 where occurrence_id='d17a0000-0000-4000-8000-000000000011' and blocker='advance_collection_not_allocated'),
 1,'confirmed cancellation reports missing advance verification');
reset role;
select * from finish();
rollback;
