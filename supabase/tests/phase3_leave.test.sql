begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
insert into auth.users(id,email,raw_user_meta_data) values
 ('ed300000-0000-4000-8000-000000000001','phase3-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
 ('ed300000-0000-4000-8000-000000000002','phase3-cook@example.test','{}'),
 ('ed300000-0000-4000-8000-000000000003','phase3-admin@example.test','{}'),
 ('ed300000-0000-4000-8000-000000000004','phase3-other@example.test','{}');
insert into cook_profiles(id,display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,
 available_weekdays,available_from,available_to,evening_available_from,evening_available_to,is_active)
select id,'Leave fixture',array['North Indian'],true,array['534534'],array[1,2,3,4,5,6,7]::smallint[],
 '08:00','12:00','16:00','20:00',true from auth.users where id in
 ('ed300000-0000-4000-8000-000000000002','ed300000-0000-4000-8000-000000000004');
insert into service_areas(id,name,city,state,postal_codes,is_active)
 values('ed300000-0000-4000-8000-000000000005','Leave locality','Pune','Maharashtra',array['534534'],true);
insert into cook_service_areas(cook_id,service_area_id)
select id,'ed300000-0000-4000-8000-000000000005' from cook_profiles
 where id in ('ed300000-0000-4000-8000-000000000002','ed300000-0000-4000-8000-000000000004');
update cook_profiles set primary_service_area_id='ed300000-0000-4000-8000-000000000005'
 where id in ('ed300000-0000-4000-8000-000000000002','ed300000-0000-4000-8000-000000000004');
insert into cook_documents(cook_id,kind,object_path,status)
select cook.id,kind,'phase3/'||cook.id||'/'||kind,'approved' from cook_profiles cook
 cross join unnest(array['identity','address','police','photo'])kind
 where cook.id in ('ed300000-0000-4000-8000-000000000002','ed300000-0000-4000-8000-000000000004');
create temporary table dates as select (date_trunc('month',(now() at time zone 'Asia/Kolkata')::date)+interval '2 months')::date first;
create temporary table requests(label text,id uuid);
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000002',true);
insert into requests select 'pending',submit_cook_leave_range(first,first,null,null,true,null) from dates;
select is((select reason from cook_leave_requests where id=(select id from requests where label='pending')),null::text,'reason is optional');
select is((cook_day_capacity('ed300000-0000-4000-8000-000000000002',(select first from dates))->>'capacity_minutes')::numeric,480::numeric,'pending leave does not reduce capacity');
select throws_ok($$select submit_cook_leave_range(first,first,null,null,true,null) from dates$$,'P0001','Leave overlaps an existing pending or approved request','duplicate pending request rejected');
select throws_ok($$select submit_cook_leave_range(first,first+31,null,null,true,null) from dates$$,'P0001','Choose valid leave dates (at most 31 days) and times','32-day request rejected');
select throws_ok($$select submit_cook_leave_range(first+1,first,null,null,true,null) from dates$$,'P0001','Choose valid leave dates (at most 31 days) and times','reversed range rejected');
select throws_ok($$select submit_cook_leave_range(first,first+1,'08:00','09:00',false,null) from dates$$,'P0001','Choose valid leave dates (at most 31 days) and times','partial ranges rejected');
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000004',true);
select throws_ok($$select cancel_cook_leave((select id from requests where label='pending'),null)$$,'P0001','Leave request cannot be cancelled','other cook cannot cancel');
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000002',true);
select cancel_cook_leave((select id from requests where label='pending'),null);
select is((select status from cook_leave_requests where id=(select id from requests where label='pending')),'cancelled','cook can cancel pending leave');
select is((select count(*)::int from cook_leave_audit where action='cancelled' and leave_id=(select id from requests where label='pending')),1,'cancellation audit preserved');
insert into requests select 'two-days',submit_cook_leave_range(first,first+1,null,null,true,'') from dates;
select is((select count(*)::int from cook_leave_requests where request_group_id=(select id from requests where label='two-days')),2,'range expands into compatible per-day records');
select ok((decide_cook_leave((select id from requests where label='two-days'),'ed300000-0000-4000-8000-000000000003','approved',null)->>'saved')::boolean,'range approval succeeds atomically');
select is((select sum(paid_days) from cook_leave_requests where status='approved' and cook_id='ed300000-0000-4000-8000-000000000002'),2::numeric,'two paid days allocated');
insert into requests select 'third',submit_cook_leave_range(first+2,first+2,null,null,true,null) from dates;
select decide_cook_leave((select id from requests where label='third'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select unpaid_days from cook_leave_requests where id=(select id from requests where label='third')),1::numeric,'exhausted monthly entitlement becomes unpaid');
select is((cook_day_capacity('ed300000-0000-4000-8000-000000000002',(select first from dates))->>'capacity_minutes')::numeric,0::numeric,'approved leave reduces shared capacity to zero');
select throws_ok($$select cancel_cook_leave((select id from requests where label='two-days'),null)$$,'P0001','Only admins can cancel approved leave, before the entire period starts','cook cannot cancel approved leave');
select throws_ok($$select cancel_cook_leave((select id from requests where label='two-days'),'ed300000-0000-4000-8000-000000000003')$$,'P0001','Admin authorization required','forged admin actor rejected');
select set_config('request.jwt.claim.role','service_role',true);
select cancel_cook_leave((select id from requests where label='two-days'),'ed300000-0000-4000-8000-000000000003');
select is((select sum(paid_days) from cook_leave_requests where status='approved' and cook_id='ed300000-0000-4000-8000-000000000002'),0::numeric,'approved cancellation releases paid balance');
select is((select sum(paid_days) from cook_leave_requests where request_group_id=(select id from requests where label='two-days')),2::numeric,'original allocation retained in cancelled records');
select is((cook_day_capacity('ed300000-0000-4000-8000-000000000002',(select first from dates))->>'capacity_minutes')::numeric,480::numeric,'approved cancellation restores capacity');
insert into requests select 'boundary',submit_cook_leave_range((first+interval '1 month')::date-1,(first+interval '1 month')::date,null,null,true,null) from dates;
select decide_cook_leave((select id from requests where label='boundary'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select sum(paid_days) from cook_leave_requests where request_group_id=(select id from requests where label='boundary')),2::numeric,'cross-month request uses separate monthly allowances');
insert into requests select 'rejected',submit_cook_leave_range(first+4,first+4,null,null,true,null) from dates;
select decide_cook_leave((select id from requests where label='rejected'),'ed300000-0000-4000-8000-000000000003','rejected',null);
select is((select paid_days from cook_leave_requests where id=(select id from requests where label='rejected')),0::numeric,'rejected leave consumes no paid entitlement');
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000004',true);
insert into requests select 'partial',submit_cook_leave_range(first,first,'08:00','10:00',false,null) from dates;
select decide_cook_leave((select id from requests where label='partial'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select leave_days from cook_leave_requests where id=(select id from requests where label='partial')),0.25::numeric,'two hours in eight-hour day consumes quarter day');
insert into requests select 'split',submit_cook_leave_range(first+1,first+1,'10:00','18:00',false,null) from dates;
select decide_cook_leave((select id from requests where label='split'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select leave_days from cook_leave_requests where id=(select id from requests where label='split')),0.5::numeric,'split-window gap consumes no entitlement');
select save_cook_availability_override('ed300000-0000-4000-8000-000000000004','ed300000-0000-4000-8000-000000000003',null,
 jsonb_build_object('valid_from',first+2,'valid_until',first+2,'weekday',extract(isodow from first+2),'is_day_off',false,
 'morning_from','08:00','morning_to','10:00','evening_from','16:00','evening_to','18:00')) from dates;
insert into requests select 'dated',submit_cook_leave_range(first+2,first+2,'08:00','09:00',false,null) from dates;
select decide_cook_leave((select id from requests where label='dated'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select leave_days from cook_leave_requests where id=(select id from requests where label='dated')),0.25::numeric,'partial denominator follows dated four-hour window');
insert into cook_leave_requests(cook_id,leave_date,start_time,end_time,full_day,reason,status,reviewed_by,reviewed_at,entitlement_status)
select 'ed300000-0000-4000-8000-000000000004',first+3,'00:00','24:00',true,'Legacy','approved','ed300000-0000-4000-8000-000000000003',now(),'unclassified' from dates;
insert into requests select 'legacy-balance',submit_cook_leave_range(first+4,first+4,null,null,true,null) from dates;
select decide_cook_leave((select id from requests where label='legacy-balance'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select paid_days from cook_leave_requests where id=(select id from requests where label='legacy-balance')),0::numeric,'unclassified historical days conservatively consume balance');
select is((select entitlement_status from cook_leave_requests where reason='Legacy'),'unclassified','historical classification preserved');
update cook_leave_requests set full_day=false,start_time='14:00',end_time='15:00' where reason='Legacy';
select throws_like($$select preview_cook_leave((select id from requests where label='legacy-balance'))$$,'%Historical leave entitlement cannot be reconstructed%','unknown historical partial entitlement blocks allocation rather than assuming zero paid usage');
update cook_leave_requests set full_day=true,start_time='00:00',end_time='24:00' where reason='Legacy';
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000002',true);
insert into customer_addresses(id,user_id,label,address_line_1,city,state,postal_code,service_area_id)
values('ed300000-0000-4000-8000-000000000006','ed300000-0000-4000-8000-000000000001','Fixture','Fixture','Pune','Maharashtra','534534','ed300000-0000-4000-8000-000000000005');
insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,subscription_start_date,weekdays,start_time,end_time,assignment_mode)
select 'ed300000-0000-4000-8000-000000000007','ed300000-0000-4000-8000-000000000001','ed300000-0000-4000-8000-000000000006','ed300000-0000-4000-8000-000000000002','Fixture','recurring',first+10,array[1,2,3,4,5,6,7]::smallint[],'09:00','10:00','choose' from dates;
insert into requests select 'conflict',submit_cook_leave_range(first+10,first+10,null,null,true,null) from dates;
select ok(jsonb_array_length(preview_cook_leave((select id from requests where label='conflict'))->'conflicts')>0,'preapproval exposes confirmed visits');
select ok(not (decide_cook_leave((select id from requests where label='conflict'),'ed300000-0000-4000-8000-000000000003','approved',null)->>'saved')::boolean,'conflicting approval rejected');
select is((select status from cook_leave_requests where id=(select id from requests where label='conflict')),'pending','blocked approval retains pending state');
select is((select count(*)::int from cook_leave_audit where action='approval_blocked' and leave_id=(select id from requests where label='conflict')),1,'blocked approval audited');
select is((select status from customer_bookings where id='ed300000-0000-4000-8000-000000000007'),'confirmed','confirmed booking never modified');
select ok(jsonb_array_length(preview_cook_leave((select id from requests where label='conflict'))->'impact')>0,'preapproval provides locality/hour staffing impact');
select ok(not exists(select 1 from jsonb_array_elements(preview_cook_leave((select id from requests where label='conflict'))->'impact') row where (row->>'required')::numeric<>ceil((row->>'demand')::numeric*1.20)),'staffing reserve uses multiplication');
update cook_leave_requests set leave_date=(now() at time zone 'Asia/Kolkata')::date-1
 where id=(select id from requests where label='boundary');
select throws_ok($$select cancel_cook_leave((select id from requests where label='boundary'),'ed300000-0000-4000-8000-000000000003')$$,'P0001','Only admins can cancel approved leave, before the entire period starts','started range cannot be partially cancelled');
update cook_leave_requests set leave_date=(select (first+interval '1 month')::date-1 from dates)
 where id=(select id from requests where label='boundary');
select ok(not has_function_privilege('authenticated','public.decide_cook_leave(uuid,uuid,text,text)','EXECUTE'),'cook cannot approve through new RPC');
select ok(not has_table_privilege('service_role','public.cook_leave_requests','UPDATE'),'direct service-role leave mutation denied');
select throws_ok($$update cook_leave_audit set note='changed'$$,'P0001','Availability change history is immutable','leave audit immutable');
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000004',true);
select throws_ok($$select submit_cook_leave_range(first,first,'08:30','09:00',false,null) from dates$$,
 'P0001','Leave overlaps an existing pending or approved request','overlap with approved partial leave rejected');
insert into requests select 'adjacent',submit_cook_leave_range(first,first,'10:00','11:00',false,null) from dates;
select is((select status from cook_leave_requests where id=(select id from requests where label='adjacent')),'pending','adjacent intervals are allowed');
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000002',true);
insert into requests select '31-days',submit_cook_leave_range((first+interval '4 months')::date,(first+interval '4 months')::date+30,null,null,true,null) from dates;
select is((select count(*)::int from cook_leave_requests where request_group_id=(select id from requests where label='31-days')),31,'inclusive 31-day request allowed');
insert into requests select 'no-carry',submit_cook_leave_range((first+interval '1 month')::date+1,(first+interval '1 month')::date+3,null,null,true,null) from dates;
-- Isolate entitlement from the separately tested booking conflicts.
update customer_bookings set status='cancelled' where id='ed300000-0000-4000-8000-000000000007';
select decide_cook_leave((select id from requests where label='no-carry'),'ed300000-0000-4000-8000-000000000003','approved',null);
select is((select sum(paid_days) from cook_leave_requests where request_group_id=(select id from requests where label='no-carry')),1::numeric,'unused prior-month entitlement is not carried forward');
select is((select sum(unpaid_days) from cook_leave_requests where request_group_id=(select id from requests where label='no-carry')),2::numeric,'unpaid leave is not new paid entitlement');
update customer_bookings set status='confirmed' where id='ed300000-0000-4000-8000-000000000007';
insert into requests select 'buffer',submit_cook_leave_range(first+11,first+11,'10:00','10:06',false,null) from dates;
select ok(jsonb_array_length(preview_cook_leave((select id from requests where label='buffer'))->'conflicts')>0,'leave overlapping only a visit buffer is rejected');
insert into customer_addresses(id,user_id,label,address_line_1,city,state,postal_code,service_area_id)
values('ed300000-0000-4000-8000-000000000008','ed300000-0000-4000-8000-000000000001','Second','Other address','Pune','Maharashtra','534534','ed300000-0000-4000-8000-000000000005');
insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,subscription_start_date,weekdays,start_time,end_time,assignment_mode)
select 'ed300000-0000-4000-8000-000000000009','ed300000-0000-4000-8000-000000000001','ed300000-0000-4000-8000-000000000008','ed300000-0000-4000-8000-000000000002','Fixture','recurring',first+11,array[1,2,3,4,5,6,7]::smallint[],'16:00','17:00','choose' from dates;
select update_locality_travel_time('ed300000-0000-4000-8000-000000000005','ed300000-0000-4000-8000-000000000005',30,'ed300000-0000-4000-8000-000000000003');
insert into requests select 'travel',submit_cook_leave_range(first+12,first+12,'10:15','10:30',false,null) from dates;
select ok(jsonb_array_length(preview_cook_leave((select id from requests where label='travel'))->'conflicts')>0,'saved directed travel consumption is protected');
update customer_bookings set start_time='08:00',end_time='12:00' where id='ed300000-0000-4000-8000-000000000007';
update customer_bookings set end_time='19:00' where id='ed300000-0000-4000-8000-000000000009';
insert into requests select 'workload',submit_cook_leave_range(first+13,first+13,'19:30','20:00',false,null) from dates;
select ok(jsonb_array_length(preview_cook_leave((select id from requests where label='workload'))->'conflicts')>0,'leave cannot reduce capacity below cooking plus travel and buffers');
update customer_bookings set start_time='09:00',end_time='10:00' where id='ed300000-0000-4000-8000-000000000007';
update customer_bookings set end_time='17:00' where id='ed300000-0000-4000-8000-000000000009';
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000003',true);
select set_config('rasoigo.occurrence_event_reason','Phase 3 planned demand fixture',true);
insert into booking_occurrences(id,booking_id,service_date,start_time,end_time,status)
select 'ed300000-0000-4000-8000-000000000010','ed300000-0000-4000-8000-000000000007',first+14,'09:00','10:00','planned' from dates;
select set_config('request.jwt.claim.sub','ed300000-0000-4000-8000-000000000002',true);
insert into requests select 'planned-demand',submit_cook_leave_range(first+14,first+14,null,null,true,null) from dates;
select is((select (row->>'demand')::numeric from jsonb_array_elements(preview_cook_leave((select id from requests where label='planned-demand'))->'impact') row where (row->>'hour')::int=9),1::numeric,'known planned occurrence demand is counted without its suppressed legacy parent');
select * from finish();
rollback;
