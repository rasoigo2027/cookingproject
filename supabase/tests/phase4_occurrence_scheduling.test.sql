begin;
set local search_path=public,extensions;
do $$
begin
  if current_setting('rasoigo.disposable_test',true) is distinct from 'phase4-occurrences'
    or current_setting('cron.launch_active_jobs')<>'off'
  then raise exception 'Phase 4 tests require the explicitly authorized isolated fixture with cron off'; end if;
end;
$$;
select no_plan();
create temporary table phase4_day as select (statement_timestamp() at time zone 'Asia/Kolkata')::date as today;
create temporary table phase4_results(label text primary key,result jsonb);
create temporary table phase4_created(label text primary key,booking_id uuid);
grant select on phase4_day to authenticated,service_role;
grant select,insert on phase4_created to authenticated;

insert into auth.users(id,email,raw_user_meta_data) values
 ('f4000000-0000-4000-8000-000000000001','phase4-customer@example.test','{"account_type":"customer","full_name":"Scheduling fixture"}'),
 ('f4000000-0000-4000-8000-000000000002','phase4-admin@example.test','{}'),
 ('f4000000-0000-4000-8000-000000000003','phase4-cook-a@example.test','{}'),
 ('f4000000-0000-4000-8000-000000000004','phase4-cook-b@example.test','{}');
insert into service_areas(id,name,city,state,postal_codes,is_active) values
 ('f4000000-0000-4000-8000-000000000005','Scheduling A','Pune','Maharashtra',array['535353'],true),
 ('f4000000-0000-4000-8000-000000000006','Scheduling B','Pune','Maharashtra',array['535354'],true);
insert into customer_addresses(id,user_id,label,address_line_1,city,state,postal_code,service_area_id) values
 ('f4000000-0000-4000-8000-000000000007','f4000000-0000-4000-8000-000000000001','A','Fixture','Pune','Maharashtra','535353','f4000000-0000-4000-8000-000000000005'),
 ('f4000000-0000-4000-8000-000000000008','f4000000-0000-4000-8000-000000000001','B','Fixture','Pune','Maharashtra','535354','f4000000-0000-4000-8000-000000000006');
insert into cook_profiles(id,display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,available_weekdays,
 available_from,available_to,evening_available_from,evening_available_to,is_active)
select id,'Scheduling cook',array['North Indian'],true,array['535353','535354'],array[1,2,3,4,5,6,7]::smallint[],
 '08:00','12:00','16:00','20:00',true from auth.users
where id in ('f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000004');
insert into cook_profiles(display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,available_weekdays,
 available_from,available_to,is_active)
select 'Scheduling readiness fixture',array['North Indian'],true,array['535353','535354'],
 array[1,2,3,4,5,6,7]::smallint[],'08:00','12:00',true from generate_series(1,10);
insert into cook_service_areas(cook_id,service_area_id)
select cook.id,area.id from cook_profiles cook cross join service_areas area
where cook.id in ('f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000004')
 and area.id in ('f4000000-0000-4000-8000-000000000005','f4000000-0000-4000-8000-000000000006');
update cook_profiles set primary_service_area_id='f4000000-0000-4000-8000-000000000005'
where id in ('f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000004');
insert into cook_documents(cook_id,kind,object_path,status)
select cook,kind,'phase4/'||cook||'/'||kind,'approved'
from unnest(array['f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000004']::uuid[])cook,
 unnest(array['identity','address','police','photo'])kind;
insert into locality_travel_times(from_service_area_id,to_service_area_id,travel_minutes,updated_by) values
 ('f4000000-0000-4000-8000-000000000005','f4000000-0000-4000-8000-000000000006',20,'f4000000-0000-4000-8000-000000000002'),
 ('f4000000-0000-4000-8000-000000000006','f4000000-0000-4000-8000-000000000005',30,'f4000000-0000-4000-8000-000000000002');
update platform_settings set numeric_value=10 where key='rise_visit_buffer_minutes';
insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,subscription_start_date,
 weekdays,start_time,end_time,assignment_mode) values
 ('f4000000-0000-4000-8000-000000000009','f4000000-0000-4000-8000-000000000001','f4000000-0000-4000-8000-000000000007',
 'f4000000-0000-4000-8000-000000000003','Scheduling cook','recurring',(select today+1 from phase4_day),
 array[1,2,3,4,5,6,7]::smallint[],'09:00','10:00','choose'),
 ('f4000000-0000-4000-8000-000000000010','f4000000-0000-4000-8000-000000000001','f4000000-0000-4000-8000-000000000007',
 'f4000000-0000-4000-8000-000000000003','Scheduling cook','recurring',(select today+5 from phase4_day),
 null,'11:00','12:00','choose');
insert into booking_visits(booking_id,service_date)
select 'f4000000-0000-4000-8000-000000000009',today+7 from phase4_day;

select is((select count(*)::integer from booking_occurrences),0,'migration does not bulk-convert legacy reservations');
insert into phase4_results values('preview',preview_booking_occurrences('f4000000-0000-4000-8000-000000000009'));
select is(jsonb_array_length(result->'visits'),27,'existing daily legacy schedule previews exactly the next 27 dates after today') from phase4_results where label='preview';
select is((select max((item->>'date')::date) from phase4_results,jsonb_array_elements(result->'visits')item where label='preview'),
 (select today+27 from phase4_day),'the rolling calendar horizon ends on day 28, not day 29');
select is((select count(*)::integer from phase4_results,jsonb_array_elements(result->'visits')item where label='preview' and item->>'status'='conflict'),
 1,'legacy execution is shown as a protected conflict before confirmation');
select throws_ok($$select materialize_booking_occurrences('f4000000-0000-4000-8000-000000000009',
 'f4000000-0000-4000-8000-000000000002','Confirmation','00000000000000000000000000000000')$$,
 'P0001','Booking or horizon changed; refresh the preview before materializing','stale confirmation cannot write occurrences');
insert into phase4_results select 'saved',materialize_booking_occurrences('f4000000-0000-4000-8000-000000000009',
 'f4000000-0000-4000-8000-000000000002','Guarded confirmation',result->>'signature') from phase4_results where label='preview';
select is((result->>'created')::integer,26,'confirmation materializes only bookable unprotected dates') from phase4_results where label='saved';
select ok(not exists(select 1 from booking_occurrences where booking_id='f4000000-0000-4000-8000-000000000009'
 and service_date=(select today+7 from phase4_day)),'a failed date retains legacy execution without a phantom planned occurrence');
select ok(legacy_parent_reservation_required('f4000000-0000-4000-8000-000000000009',today+7),'protected legacy history remains operational') from phase4_day;
select ok(legacy_parent_reservation_required('f4000000-0000-4000-8000-000000000009',today+40),'out-of-horizon legacy reservations remain operational') from phase4_day;
insert into phase4_results select 'retry',materialize_booking_occurrences('f4000000-0000-4000-8000-000000000009',
 'f4000000-0000-4000-8000-000000000002','Guarded confirmation',result->>'signature') from phase4_results where label='preview';
select is((result->>'created')::integer,0,'partial retries do not duplicate previously materialized dates') from phase4_results where label='retry';
select is((select count(*)::integer from booking_parent_change_events where booking_id='f4000000-0000-4000-8000-000000000009'),2,'both confirmation attempts are audited');
select ok(exists(select 1 from booking_parent_change_events,jsonb_array_elements(details->'visits')item
 where booking_id='f4000000-0000-4000-8000-000000000009' and item->>'status'='conflict'),'audit retains explicit per-date failures');

create temporary table phase4_subject as select id,service_date,start_time,assigned_cook_id
from booking_occurrences where booking_id='f4000000-0000-4000-8000-000000000009' and service_date=(select today+1 from phase4_day);
select ok(exists(select 1 from phase4_subject,phase4_day,jsonb_array_elements(
 preview_occurrence_reschedule('f4000000-0000-4000-8000-000000000009',id,today+2,'10:30')->'cooks')cook
 where cook->>'id'='f4000000-0000-4000-8000-000000000003'),'preview permits a second non-overlapping visit without discarding the target-date visit');
select lives_ok($$select reschedule_booking_occurrence('f4000000-0000-4000-8000-000000000009',id,service_date,start_time,assigned_cook_id,
 today+2,'10:30','f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000002','Move one visit')
 from phase4_subject,phase4_day$$,'admin rescheduling changes only the individual visit');
select is((select source_service_date from booking_occurrences where id=(select id from phase4_subject)),
 (select today+1 from phase4_day),'rescheduling retains its original source date');
select ok(not legacy_parent_reservation_required('f4000000-0000-4000-8000-000000000009',today+1),'moving a visit does not resurrect its original legacy reservation') from phase4_day;
select is((select count(*)::integer from booking_occurrences where booking_id='f4000000-0000-4000-8000-000000000009' and service_date=(select today+2 from phase4_day)),2,'the other visit on the target date remains unchanged');
select is((select start_time from customer_bookings where id='f4000000-0000-4000-8000-000000000009'),time '09:00','parent recurring schedule is unchanged');
select ok(exists(select 1 from booking_occurrence_assignment_events where occurrence_id=(select id from phase4_subject)
 and previous_service_date=(select today+1 from phase4_day) and new_service_date=(select today+2 from phase4_day)
 and previous_start_time='09:00' and new_start_time='10:30' and reason='Move one visit'),'schedule audit identifies the old and new interval and reason');
select lives_ok($$select reschedule_booking_occurrence('f4000000-0000-4000-8000-000000000009',id,service_date,start_time,assigned_cook_id,
 today+2,'10:30','f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000002','Move one visit')
 from phase4_subject,phase4_day$$,'an exact lost-response rescheduling retry is idempotent');
select is((select count(*)::integer from booking_occurrence_assignment_events where occurrence_id=(select id from phase4_subject)),2,'rescheduling retry does not add assignment history');
select throws_ok($$select reschedule_booking_occurrence('f4000000-0000-4000-8000-000000000009',id,service_date,start_time,assigned_cook_id,
 today+3,'10:30','f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000002','Different stale request')
 from phase4_subject,phase4_day$$,'P0001','Visit schedule changed; refresh and preview again','stale snapshots cannot change a visit twice');
select lives_ok($$select reassign_assigned_booking_occurrence('f4000000-0000-4000-8000-000000000009',id,today+2,
 'f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000004','f4000000-0000-4000-8000-000000000002','Replacement')
 from phase4_subject,phase4_day$$,'reassignment reuses the existing allocation authority');
select lives_ok($$select reassign_assigned_booking_occurrence('f4000000-0000-4000-8000-000000000009',id,today+2,
 'f4000000-0000-4000-8000-000000000003','f4000000-0000-4000-8000-000000000004','f4000000-0000-4000-8000-000000000002','Replacement')
 from phase4_subject,phase4_day$$,'exact reassignment retry is idempotent');
select is((select count(*)::integer from booking_occurrence_assignment_events where occurrence_id=(select id from phase4_subject)),3,'replacement retry preserves a single replacement audit event');
select throws_ok($$update booking_occurrences set source_service_date=source_service_date+1 where id=(select id from phase4_subject)$$,
 'P0001','Occurrence identity and booking cannot be changed','source identity is immutable');
select ok(exists(select 1 from phase4_day,jsonb_array_elements(
 preview_legacy_occurrence_reassignment('f4000000-0000-4000-8000-000000000009',today+7)->'cooks')cook
 where cook->>'id'='f4000000-0000-4000-8000-000000000004'),'protected unmaterialized dates retain replacement previews');
select lives_ok($$select reassign_booking_occurrence('f4000000-0000-4000-8000-000000000009',today+7,
 'f4000000-0000-4000-8000-000000000004','f4000000-0000-4000-8000-000000000002','Legacy protected replacement',
 'f4000000-0000-4000-8000-000000000003') from phase4_day$$,'legacy reassignment remains available on retained dates in a hybrid booking');
select lives_ok($$select reassign_booking_occurrence('f4000000-0000-4000-8000-000000000009',today+7,
 'f4000000-0000-4000-8000-000000000004','f4000000-0000-4000-8000-000000000002','Legacy protected replacement',
 'f4000000-0000-4000-8000-000000000003') from phase4_day$$,'guarded legacy reassignment retries are idempotent');
select is((select count(*)::integer from booking_occurrence_assignment_audit where booking_id='f4000000-0000-4000-8000-000000000009'),1,'legacy retry preserves a single replacement audit record');
select throws_ok($$select reassign_booking_occurrence('f4000000-0000-4000-8000-000000000009',today+3,
 'f4000000-0000-4000-8000-000000000004','f4000000-0000-4000-8000-000000000002','Wrong model') from phase4_day$$,
 'P0001','Individual visits exist for this booking; use occurrence assignment','legacy mutations cannot change a materialized source date');

select set_config('request.jwt.claim.sub','f4000000-0000-4000-8000-000000000004',true);
create temporary table phase4_leave as select submit_cook_leave_range(today+8,today+8,null,null,true,null) as id from phase4_day;
select ok(exists(select 1 from phase4_subject,phase4_day,jsonb_array_elements(
 preview_occurrence_reschedule('f4000000-0000-4000-8000-000000000009',id,today+8,'10:30')->'cooks')cook
 where cook->>'id'='f4000000-0000-4000-8000-000000000004'),'pending leave does not block request-specific allocation');
select set_config('request.jwt.claim.sub','f4000000-0000-4000-8000-000000000002',true);
select lives_ok($$select decide_cook_leave(id,'f4000000-0000-4000-8000-000000000002','approved',null) from phase4_leave$$,
 'Phase 3 approval blocks only dates without confirmed conflicts');
select ok(not exists(select 1 from phase4_subject,phase4_day,jsonb_array_elements(
 preview_occurrence_reschedule('f4000000-0000-4000-8000-000000000009',id,today+8,'10:30')->'cooks')cook
 where cook->>'id'='f4000000-0000-4000-8000-000000000004'),'approved leave removes a replacement from bookable options');
select set_config('request.jwt.claim.role','service_role',true);
select lives_ok($$select cancel_cook_leave(id,'f4000000-0000-4000-8000-000000000002') from phase4_leave$$,'approved future cancellation preserves Phase 3 policy');
select ok(exists(select 1 from phase4_subject,phase4_day,jsonb_array_elements(
 preview_occurrence_reschedule('f4000000-0000-4000-8000-000000000009',id,today+8,'10:30')->'cooks')cook
 where cook->>'id'='f4000000-0000-4000-8000-000000000004'),'approved cancellation restores shared bookability');

insert into catalogue_meals(id,name,sort_order,is_active) values('breakfast','Breakfast',1,true);
insert into catalogue_subcategories(id,meal_id,name,sort_order,is_active)
values('f4000000-0000-4000-8000-000000000011','breakfast','Scheduling dishes',1,true);
insert into catalogue_dishes(id,name,dietary_type,is_active)
values('f4000000-0000-4000-8000-000000000012','Scheduling dish','vegetarian',true);
insert into catalogue_meal_dishes(subcategory_id,dish_id,is_active)
values('f4000000-0000-4000-8000-000000000011','f4000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claim.sub','f4000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select lives_ok($$select ensure_customer_booking_visit('f4000000-0000-4000-8000-000000000009',today+7) from phase4_day$$,
 'hybrid conversion preserves code preparation for existing protected legacy history');
select throws_ok($$select ensure_customer_booking_visit('f4000000-0000-4000-8000-000000000009',today+28) from phase4_day$$,
 'P0001','Individual visits exist for this booking; legacy execution is read-only',
 'customers cannot create new shadow legacy history outside materialized coverage');
insert into phase4_created select 'one_time',create_one_time_booking_with_quote(
 'f4000000-0000-4000-8000-000000000013','f4000000-0000-4000-8000-000000000007',today+4,'17:30','choose',
 'f4000000-0000-4000-8000-000000000003',array['f4000000-0000-4000-8000-000000000012']::uuid[],array[]::uuid[],1::smallint,null,119,119) from phase4_day;
insert into phase4_created select 'weekly',create_recurring_booking_with_duration(
 'f4000000-0000-4000-8000-000000000007',null,today+1,array[1,2,3,4,5]::smallint[],'18:45','choose',
 'f4000000-0000-4000-8000-000000000003',array['f4000000-0000-4000-8000-000000000012']::uuid[],array[]::uuid[],1::smallint,null) from phase4_day;
insert into phase4_created select 'monthly',create_recurring_booking_with_duration(
 'f4000000-0000-4000-8000-000000000007',null,today+6,null::smallint[],'16:00','choose',
 'f4000000-0000-4000-8000-000000000003',array['f4000000-0000-4000-8000-000000000012']::uuid[],array[]::uuid[],1::smallint,null) from phase4_day;
reset role;
select is((select count(*)::integer from booking_occurrences where booking_id=(select booking_id from phase4_created where label='one_time')),1,'quoted one-time creation materializes its individual visit atomically');
select is((select count(*)::integer from booking_quotes where booking_id=(select booking_id from phase4_created where label='one_time')),1,'occurrence integration preserves quote enforcement');
select is((select count(*)::integer from booking_occurrences where booking_id=(select booking_id from phase4_created where label='weekly')),
 (select count(*)::integer from phase4_day,generate_series(today+1,today+27,interval '1 day')date where extract(isodow from date)<=5),
 'new weekly creation materializes every weekday within the exact rolling horizon');
select is((select count(*)::integer from booking_occurrences where booking_id=(select booking_id from phase4_created where label='monthly')),1,'new anchored-monthly creation materializes its next scheduled date');
select ok(not exists(select 1 from booking_occurrences where booking_id in(select booking_id from phase4_created)
 and (status<>'scheduled' or assigned_cook_id is null)),'new bookings never commit unscheduled eligible visits');
select is((select recurrence_frequency from customer_bookings where id=(select booking_id from phase4_created where label='monthly')),'monthly','monthly scheduling preserves the existing anchored model');
select ok(not has_function_privilege('authenticated','public.materialize_booking_occurrences(uuid,uuid,text,text)','execute'),'legacy conversion is service-role/admin-only');
select ok(not has_function_privilege('service_role','public.materialize_booking_occurrences(uuid,uuid,text)','execute'),'the unconfirmed internal conversion entry point is not public');
select ok(not has_function_privilege('authenticated','public.reschedule_booking_occurrence(uuid,uuid,date,time,uuid,date,time,uuid,uuid,text)','execute'),'customers cannot individually reschedule through SQL');
select ok(not has_function_privilege('authenticated','public.create_customer_booking_before_materialization(uuid,text,date,date,smallint[],time,text,uuid,uuid[],uuid[],smallint,smallint)','execute'),'customer integration does not reopen the legacy unquoted creator');

update cook_profiles set available_to='14:00',evening_available_to='18:00'
where id='f4000000-0000-4000-8000-000000000004';
create temporary table phase4_capacity_bookings as
select gen_random_uuid() as id,starts::time,ends::time from(values
 ('08:00','09:00'),('09:15','10:15'),('11:45','12:45'),('13:00','14:00'),('16:00','18:00'))intervals(starts,ends);
insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,subscription_start_date,
 weekdays,start_time,end_time,assignment_mode)
select id,'f4000000-0000-4000-8000-000000000001','f4000000-0000-4000-8000-000000000007',
 'f4000000-0000-4000-8000-000000000004','Scheduling cook','recurring',today+2,array[1,2,3,4,5,6,7]::smallint[],starts,ends,'choose'
from phase4_capacity_bookings cross join phase4_day;
select is((cook_day_capacity('f4000000-0000-4000-8000-000000000004',today+2)->>'total_minutes')::numeric,480::numeric,
 'each buffer counts once: 420 cooking plus six ten-minute buffers reaches exactly 480') from phase4_day;
select ok((cook_day_capacity('f4000000-0000-4000-8000-000000000004',today+2)->>'within_capacity')::boolean,
 'the exact 480-minute threshold remains bookable with feasible chronological intervals') from phase4_day;
select ok(exists(select 1 from phase4_subject,phase4_day,
 occurrence_schedule_cooks('f4000000-0000-4000-8000-000000000009',id,today+2,'10:30','11:30')cook
 where cook.id='f4000000-0000-4000-8000-000000000004'),'allocation agrees with shared capacity at the exact cap');
update platform_settings set numeric_value=15 where key='rise_visit_buffer_minutes';
select is((cook_day_capacity('f4000000-0000-4000-8000-000000000004',today+2)->>'total_minutes')::numeric,510::numeric,
 'configured buffers can exceed the cap without duplicating cooking or travel') from phase4_day;
select ok(not (cook_day_capacity('f4000000-0000-4000-8000-000000000004',today+2)->>'schedule_conflict')::boolean,
 'the over-cap fixture has no overlapping or infeasible between-visit legs') from phase4_day;
select ok(not exists(select 1 from phase4_subject,phase4_day,
 occurrence_schedule_cooks('f4000000-0000-4000-8000-000000000009',id,today+2,'10:30','11:30')cook
 where cook.id='f4000000-0000-4000-8000-000000000004'),'allocation rejects workload above 480 independently of interval conflicts');
select ok(run_recurring_revalidation()>0,'authorized private revalidation processes normalized and retained legacy dates');
select is((select status from occurrence_revalidation_results where occurrence_id=(select id from phase4_subject)),
 'exception','a changed buffer produces an actionable exception instead of reassignment');
select ok((select reason like '%510%' and reason like '%480%' from occurrence_revalidation_results where occurrence_id=(select id from phase4_subject)),
 'revalidation explains the observed workload and the daily cap');
select ok(exists(select 1 from recurring_occurrence_revalidations where booking_id='f4000000-0000-4000-8000-000000000009'
 and service_date=(select today+7 from phase4_day)),'hybrid bookings do not lose retained-date revalidation');
select is((select assigned_cook_id from booking_occurrences where id=(select id from phase4_subject)),
 'f4000000-0000-4000-8000-000000000004'::uuid,'exceptions never silently replace the assigned cook');
select is(run_recurring_revalidation(),0,'unchanged private revalidation retries are idempotent');
update platform_settings set numeric_value=10 where key='rise_visit_buffer_minutes';
select ok(run_recurring_revalidation()>0,'buffer recovery invalidates the cache and safely rechecks visits');
select is((select status from occurrence_revalidation_results where occurrence_id=(select id from phase4_subject)),
 'eligible','recovery resolves the normalized exception without changing the booking');
select is((select status from customer_bookings where id='f4000000-0000-4000-8000-000000000009'),'confirmed','revalidation preserves confirmed parent status');
select set_config('request.jwt.claim.sub','f4000000-0000-4000-8000-000000000002',true);
select set_config('rasoigo.occurrence_event_reason','Synthetic cancellation',true);
update customer_bookings set status='cancelled' where id in(select id from phase4_capacity_bookings);
update booking_occurrences set status='cancelled',assigned_cook_id=null where booking_id='f4000000-0000-4000-8000-000000000009'
 and source_service_date=(select today+3 from phase4_day);
select is((materialize_booking_occurrences('f4000000-0000-4000-8000-000000000009','f4000000-0000-4000-8000-000000000002',
 'Cancelled-slot retry',preview_booking_occurrences('f4000000-0000-4000-8000-000000000009')->>'signature')->>'created')::integer,
 0,'materialization never resurrects a cancelled source slot');
select ok(not legacy_parent_reservation_required('f4000000-0000-4000-8000-000000000009',today+3),
 'cancelled occurrences do not resurrect legacy reservations') from phase4_day;
select lives_ok($$select reschedule_booking_occurrence('f4000000-0000-4000-8000-000000000009',id,today+2,'10:30',
 'f4000000-0000-4000-8000-000000000004',today+7,'10:30','f4000000-0000-4000-8000-000000000004',
 'f4000000-0000-4000-8000-000000000002','Separate same-day source identity') from phase4_subject,phase4_day$$,
 'a different source visit can move to a date with retained non-overlapping legacy execution');
select lives_ok($$insert into booking_visits(occurrence_id,service_date,execution_status)
 select id,today+7,'exception' from phase4_subject,phase4_day$$,
 'legacy and normalized execution can share an actual date when their source identities are distinct');
select lives_ok($$update booking_visits set start_code_attempts=start_code_attempts+1
 where booking_id='f4000000-0000-4000-8000-000000000009' and service_date=(select today+7 from phase4_day)$$,
 'retained legacy execution remains writable on its independent source date');
select is((select total from historical_visit_classification_summary() where classification='ambiguous'),2::bigint,
 'independent execution does not relax the existing conservative same-day historical classification');
select throws_ok($$delete from booking_visits where booking_id='f4000000-0000-4000-8000-000000000009'$$,
 'P0001','Individual visits exist for this booking; legacy history must be retained','hybrid execution does not weaken history deletion protection');
select throws_ok($$select preview_occurrence_reschedule('f4000000-0000-4000-8000-000000000009',id,today+3,'10:30')
 from phase4_subject,phase4_day$$,'P0001','Visit execution requires admin review before rescheduling','execution identity remains protected from rescheduling');
select is(current_setting('cron.launch_active_jobs'),'off','fixture validation never enables recurring cron');
select ok(jsonb_array_length(preview_legacy_occurrence_reassignment(
 'f4000000-0000-4000-8000-000000000009',(select today+40 from phase4_day))->'cooks')>0,
 'retained out-of-horizon visits remain previewable through the existing legacy reassignment interface');

insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,subscription_start_date,
 weekdays,start_time,end_time,assignment_mode)
select 'f4000000-0000-4000-8000-000000000014','f4000000-0000-4000-8000-000000000001',
 'f4000000-0000-4000-8000-000000000007','f4000000-0000-4000-8000-000000000003','Scheduling cook','recurring',
 today-4,array[extract(isodow from today-4)::smallint,extract(isodow from today-3)::smallint],'11:00','12:00','choose'
from phase4_day;
insert into booking_occurrences(booking_id,service_date,start_time,end_time,source_service_date,source_start_time,status,assigned_cook_id)
select 'f4000000-0000-4000-8000-000000000014',today-4,'11:00','12:00',today-4,'11:00','scheduled',
 'f4000000-0000-4000-8000-000000000003' from phase4_day;
select is((select missed_visits from admin_booking_schedule_health(array['f4000000-0000-4000-8000-000000000014']::uuid[])),
 1::bigint,'coverage identifies a missed refresh without creating or changing a historical visit');
select is((select count(*)::integer from booking_occurrences where booking_id='f4000000-0000-4000-8000-000000000014'),1,
 'missed-refresh inspection never backfills history');

select * from finish();
rollback;
