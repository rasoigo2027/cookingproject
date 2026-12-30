begin;
set local search_path = public, extensions;
select no_plan();
create temporary table workforce_test_day as
select (statement_timestamp() at time zone 'Asia/Kolkata')::date + 14 as day;

insert into auth.users (id, email, raw_user_meta_data) values
 ('ee000000-0000-4000-8000-000000000001', 'workforce-customer@example.test', '{"account_type":"customer","full_name":"Workforce fixture"}'),
 ('ee000000-0000-4000-8000-000000000002', 'workforce-cook@example.test', '{}'),
 ('ee000000-0000-4000-8000-000000000003', 'workforce-other-cook@example.test', '{}'),
 ('ee000000-0000-4000-8000-000000000004', 'workforce-admin@example.test', '{}');
insert into service_areas (id, name, city, state, postal_codes, is_active) values
 ('ee000000-0000-4000-8000-000000000005', 'Workforce A', 'Pune', 'Maharashtra', array['454549'], true),
 ('ee000000-0000-4000-8000-000000000006', 'Workforce B', 'Pune', 'Maharashtra', array['454550'], true);
insert into customer_addresses (id, user_id, label, address_line_1, city, state, postal_code, service_area_id) values
 ('ee000000-0000-4000-8000-000000000007', 'ee000000-0000-4000-8000-000000000001', 'A', 'Fixture A', 'Pune', 'Maharashtra', '454549', 'ee000000-0000-4000-8000-000000000005'),
 ('ee000000-0000-4000-8000-000000000008', 'ee000000-0000-4000-8000-000000000001', 'B', 'Fixture B', 'Pune', 'Maharashtra', '454550', 'ee000000-0000-4000-8000-000000000006');
insert into cook_profiles (id, display_name, supported_cuisines, service_postal_codes, available_weekdays,
 available_from, available_to, evening_available_from, evening_available_to, is_active)
select id, 'Workforce cook', array['North Indian'], array['454549','454550'], array[1,2,3,4,5,6,7]::smallint[],
 '08:00', '12:00', '16:00', '20:00', true from auth.users
where id in ('ee000000-0000-4000-8000-000000000002', 'ee000000-0000-4000-8000-000000000003');
insert into cook_applications (user_id,full_name,email,phone,supported_cuisines,service_postal_codes,
 available_weekdays,available_from,available_to,status,reviewed_at,reviewed_by)
select profile.id,profile.display_name,users.email,
 case when profile.id='ee000000-0000-4000-8000-000000000002' then '+919000000001' else '+919000000002' end,
 profile.supported_cuisines,profile.service_postal_codes,profile.available_weekdays,
 profile.available_from,profile.available_to,'approved',clock_timestamp(),'ee000000-0000-4000-8000-000000000004'
from cook_profiles profile join auth.users users on users.id=profile.id
where profile.id in ('ee000000-0000-4000-8000-000000000002','ee000000-0000-4000-8000-000000000003');
insert into cook_profiles (display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,
 available_weekdays,available_from,available_to,is_active)
select 'Workforce readiness fixture ' || number,array['North Indian'],number<=3,array['454549','454550'],
 array[1,2,3,4,5,6,7]::smallint[],'08:00','12:00',true from generate_series(1,10) number;
insert into cook_service_areas (cook_id, service_area_id)
select cook.id, area.id from cook_profiles cook cross join service_areas area
where cook.id in ('ee000000-0000-4000-8000-000000000002','ee000000-0000-4000-8000-000000000003')
 and area.id in ('ee000000-0000-4000-8000-000000000005','ee000000-0000-4000-8000-000000000006');
update cook_profiles set primary_service_area_id = 'ee000000-0000-4000-8000-000000000005'
where id in ('ee000000-0000-4000-8000-000000000002','ee000000-0000-4000-8000-000000000003');
insert into cook_documents (cook_id, kind, object_path, status)
select cook.id, kind, 'workforce-test/' || cook.id || '/' || kind, 'approved'
from cook_profiles cook cross join unnest(array['identity','address','police','photo']) kind
where cook.id in ('ee000000-0000-4000-8000-000000000002','ee000000-0000-4000-8000-000000000003');
insert into locality_travel_times (from_service_area_id, to_service_area_id, travel_minutes, updated_by) values
 ('ee000000-0000-4000-8000-000000000005','ee000000-0000-4000-8000-000000000006',20,'ee000000-0000-4000-8000-000000000004'),
 ('ee000000-0000-4000-8000-000000000006','ee000000-0000-4000-8000-000000000005',30,'ee000000-0000-4000-8000-000000000004');
update platform_settings set numeric_value = 10 where key = 'rise_visit_buffer_minutes';

select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'capacity_minutes')::numeric,480::numeric,'weekly split windows provide at most 480 minutes') from workforce_test_day;
select ok(cook_workforce_eligible('ee000000-0000-4000-8000-000000000002',day),'shared eligibility checks active primary locality and documents') from workforce_test_day;
create temporary table workforce_day_off as
select jsonb_build_object('valid_from',day+6,'valid_until',day+6,'weekday',extract(isodow from day+6),
 'is_day_off',true) as proposal from workforce_test_day;
select ok((save_cook_availability_override('ee000000-0000-4000-8000-000000000002',
 'ee000000-0000-4000-8000-000000000004',null,proposal)->>'saved')::boolean,'dated day off saves without changing a booking') from workforce_day_off;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day+6)->>'capacity_minutes')::numeric,0::numeric,'dated day off removes capacity on that date') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day+13)->>'capacity_minutes')::numeric,480::numeric,'same weekday falls back to the weekly schedule outside the range') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day+5)->>'source'),'weekly','another weekday is not affected') from workforce_test_day;
select ok((save_cook_availability_override('ee000000-0000-4000-8000-000000000002',
 'ee000000-0000-4000-8000-000000000004',null,jsonb_build_object(
 'valid_from',day+2,'valid_until',day+9,'weekday',extract(isodow from day+2),'is_day_off',false,
 'morning_from','09:00','morning_to','12:00','evening_from','16:00','evening_to','19:00'))->>'saved')::boolean,
 'weekday-specific dated working windows save without replacing the weekly base') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day+2)->>'capacity_minutes')::numeric,360::numeric,'first matching weekday uses the dated split windows') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day+9)->>'capacity_minutes')::numeric,360::numeric,'the inclusive end date uses the dated split windows') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day+3)->>'capacity_minutes')::numeric,480::numeric,'other weekdays within the same range retain weekly capacity') from workforce_test_day;
select throws_ok($$ select validate_availability_override('ee000000-0000-4000-8000-000000000002',null,
 jsonb_build_object('valid_from',day+7,'valid_until',day+7,'weekday',extract(isodow from day+7),
 'is_day_off',false,'morning_from','06:00','morning_to','16:00','evening_from','16:00','evening_to','21:00'))
 from workforce_test_day $$,'P0001','Choose morning and evening windows totaling at most 8 hours','dated windows retain the eight-hour limit');
select throws_ok($$ select validate_availability_override('ee000000-0000-4000-8000-000000000002',null,
 jsonb_build_object('valid_from',day+7,'valid_until',day+7,'weekday',extract(isodow from day+8),'is_day_off',true))
 from workforce_test_day $$,'P0001','The selected weekday does not occur in this date range','a no-op weekday/date mismatch is rejected');

insert into customer_bookings (id, customer_id, address_id, cook_id, cook_name, cuisine, schedule_type, service_date,
 start_time, end_time, assignment_mode)
select 'ee000000-0000-4000-8000-000000000009'::uuid,'ee000000-0000-4000-8000-000000000001'::uuid,
 'ee000000-0000-4000-8000-000000000007'::uuid,'ee000000-0000-4000-8000-000000000002'::uuid,'Workforce cook',null,'one_time',day,
 time '09:00',time '10:00','choose' from workforce_test_day
union all select 'ee000000-0000-4000-8000-000000000010','ee000000-0000-4000-8000-000000000001',
 'ee000000-0000-4000-8000-000000000008','ee000000-0000-4000-8000-000000000002','Workforce cook',null,'one_time',day,
 '10:40','11:40','choose' from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'cooking_minutes')::numeric,120::numeric,'cooking uses allocated visit durations') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'travel_minutes')::numeric,20::numeric,'one directed travel leg is counted once') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'buffer_minutes')::numeric,20::numeric,'buffer is counted once for each visit') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'total_minutes')::numeric,160::numeric,'operational workload contains no staffing-reserve minutes') from workforce_test_day;
select is((select capacity from admin_workforce_capacity(day) where cook_id='ee000000-0000-4000-8000-000000000002'),
 cook_day_capacity('ee000000-0000-4000-8000-000000000002',day),'reporting reads the exact canonical SQL capacity') from workforce_test_day;
select set_config('request.jwt.claim.sub','ee000000-0000-4000-8000-000000000001',true);
select is((select count(*)::integer from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',
 null,'one_time',day,null,null,'16:00','17:00',null) where id='ee000000-0000-4000-8000-000000000002'),1,'allocation allows an eligible request with sufficient travel and workload capacity') from workforce_test_day;
select results_eq($$ select cook_id from admin_workforce_bookability('ee000000-0000-4000-8000-000000000009',(select day from workforce_test_day),null) order by cook_id $$,
 $$ select id from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',null,'one_time',
 (select day from workforce_test_day),null,null,'09:00','10:00','ee000000-0000-4000-8000-000000000009') order by id $$,
 'admin request bookability uses the existing allocation authority');
select is((select count(*)::integer from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',
 null,'one_time',day+2,null,null,'08:00','09:00',null) where id='ee000000-0000-4000-8000-000000000002'),0,
 'allocation consumes the same dated working windows as reporting') from workforce_test_day;
delete from locality_travel_times where from_service_area_id='ee000000-0000-4000-8000-000000000005'
 and to_service_area_id='ee000000-0000-4000-8000-000000000006';
select ok(not (cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'workload_known')::boolean,'missing saved travel is unknown, not zero') from workforce_test_day;
select is((select count(*)::integer from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',
 null,'one_time',day,null,null,'16:00','17:00',null) where id='ee000000-0000-4000-8000-000000000002'),0,'unknown existing workload fails closed in allocation') from workforce_test_day;
insert into locality_travel_times (from_service_area_id,to_service_area_id,travel_minutes,updated_at,updated_by) values ('ee000000-0000-4000-8000-000000000005','ee000000-0000-4000-8000-000000000006',20,
 clock_timestamp(),'ee000000-0000-4000-8000-000000000004');

insert into cook_leave_requests (id,cook_id,leave_date,start_time,end_time,full_day,reason)
select 'ee000000-0000-4000-8000-000000000011','ee000000-0000-4000-8000-000000000002',day,'16:00','17:00',false,'Pending fixture' from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'capacity_minutes')::numeric,480::numeric,'pending leave does not reduce capacity') from workforce_test_day;
update cook_leave_requests set status='approved',reviewed_at=clock_timestamp(),reviewed_by='ee000000-0000-4000-8000-000000000004'
where id='ee000000-0000-4000-8000-000000000011';
insert into cook_leave_requests (cook_id,leave_date,start_time,end_time,full_day,reason,status,reviewed_at,reviewed_by)
select 'ee000000-0000-4000-8000-000000000002',day,'16:30','17:30',false,'Overlapping fixture','approved',
 clock_timestamp(),'ee000000-0000-4000-8000-000000000004' from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'capacity_minutes')::numeric,390::numeric,'overlapping approved leave is subtracted as a union, not double counted') from workforce_test_day;
select is((select count(*)::integer from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',
 null,'one_time',day,null,null,'16:00','17:00',null) where id='ee000000-0000-4000-8000-000000000002'),0,'approved leave blocks request-specific allocation') from workforce_test_day;
update cook_leave_requests set status='rejected' where cook_id='ee000000-0000-4000-8000-000000000002';

create temporary table workforce_conflicting_change as
select jsonb_build_object('valid_from',day,'valid_until',day,'weekday',extract(isodow from day),'is_day_off',true) proposal from workforce_test_day;
select is(jsonb_array_length(preview_cook_availability_override('ee000000-0000-4000-8000-000000000002',null,proposal)),2,'preview lists all confirmed legacy visits') from workforce_conflicting_change;
select ok(not (save_cook_availability_override('ee000000-0000-4000-8000-000000000002',
 'ee000000-0000-4000-8000-000000000004',null,proposal)->>'saved')::boolean,'admin cannot override a confirmed-visit conflict') from workforce_conflicting_change;
select is((select count(*)::integer from cook_availability_change_events where cook_id='ee000000-0000-4000-8000-000000000002' and outcome='rejected'),1,'rejected dated attempt is durably audited');
select is((select count(*)::integer from customer_bookings where id in ('ee000000-0000-4000-8000-000000000009','ee000000-0000-4000-8000-000000000010') and status='confirmed'),2,'rejection does not cancel, reassign or alter booking status');
select set_config('request.jwt.claim.sub','ee000000-0000-4000-8000-000000000002',true);
set local role authenticated;
select ok(not (update_cook_workforce_availability(array['454549','454550'],array[1,2,3,4,5,6,7]::smallint[],
 '10:00','14:00','16:00','20:00')->>'saved')::boolean,'cook weekly edits cannot invalidate confirmed visits');
reset role;
select is((select available_from::text from cook_profiles where id='ee000000-0000-4000-8000-000000000002'),'08:00:00','rejected weekly edit retains the original windows');
select is((select count(*)::integer from cook_availability_change_events where cook_id='ee000000-0000-4000-8000-000000000002' and outcome='rejected'),2,'weekly rejection audit survives the rolled-back profile update');

select set_config('request.jwt.claim.sub','ee000000-0000-4000-8000-000000000004',true);
select set_config('rasoigo.occurrence_event_reason','Workforce SQL fixture',true);
insert into booking_occurrences (id,booking_id,service_date,start_time,end_time,status,assigned_cook_id)
select 'ee000000-0000-4000-8000-000000000012'::uuid,'ee000000-0000-4000-8000-000000000009'::uuid,day,time '09:00',time '10:00','scheduled','ee000000-0000-4000-8000-000000000002'::uuid from workforce_test_day
union all select 'ee000000-0000-4000-8000-000000000013','ee000000-0000-4000-8000-000000000009',day,'16:00','17:00','scheduled','ee000000-0000-4000-8000-000000000002' from workforce_test_day;
select is((select count(*)::integer from workforce_day_visits(day,'ee000000-0000-4000-8000-000000000002')),3,'normalized visits replace represented parents without losing the other legacy booking') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'total_minutes')::numeric,260::numeric,'mixed-model capacity does not duplicate represented parent cooking, travel or buffers') from workforce_test_day;
select is(jsonb_array_length(preview_cook_availability_override('ee000000-0000-4000-8000-000000000002',null,proposal)),3,'preview retains both same-booking same-date individual visits') from workforce_conflicting_change;
select is((select count(*)::integer from admin_workforce_requests(day) where booking_id='ee000000-0000-4000-8000-000000000009'),2,'each same-date individual visit has an explicit request context') from workforce_test_day;
select throws_ok($$ select * from admin_workforce_bookability('ee000000-0000-4000-8000-000000000009',(select day from workforce_test_day),null) $$,
 'P0001','Choose a retained legacy visit on this date','bookability never silently picks the first individual visit');
select results_eq($$ select cook_id from admin_workforce_bookability('ee000000-0000-4000-8000-000000000009',
 (select day from workforce_test_day),'ee000000-0000-4000-8000-000000000013') order by cook_id $$,
 $$ select id from find_available_cooks_for_occurrence('ee000000-0000-4000-8000-000000000009','ee000000-0000-4000-8000-000000000013') order by id $$,
 'explicit individual-visit context uses the existing normalized allocation authority');
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day,
 'ee000000-0000-4000-8000-000000000009','ee000000-0000-4000-8000-000000000013',
 'ee000000-0000-4000-8000-000000000007','16:00','17:00')->>'total_minutes')::numeric,260::numeric,'candidate simulation excludes only its own individual visit') from workforce_test_day;

insert into booking_occurrence_assignments (booking_id,service_date,original_cook_id,assigned_cook_id,status)
select 'ee000000-0000-4000-8000-000000000010',day,'ee000000-0000-4000-8000-000000000002','ee000000-0000-4000-8000-000000000003','reassigned' from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day)->>'total_minutes')::numeric,140::numeric,'date reassignment removes the original cook workload') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000003',day)->>'total_minutes')::numeric,70::numeric,'date reassignment consumes the assigned cook capacity exactly once') from workforce_test_day;

insert into customer_bookings (id,customer_id,address_id,cook_id,cook_name,cuisine,schedule_type,service_date,start_time,end_time,assignment_mode)
select 'ee000000-0000-4000-8000-000000000014','ee000000-0000-4000-8000-000000000001','ee000000-0000-4000-8000-000000000007',
 'ee000000-0000-4000-8000-000000000003','Workforce cook',null,'one_time',day+1,'08:00','09:50','choose' from workforce_test_day;
insert into booking_occurrences (booking_id,service_date,start_time,end_time,status,assigned_cook_id)
select 'ee000000-0000-4000-8000-000000000014',day+1,hours.starts,hours.ends,'scheduled','ee000000-0000-4000-8000-000000000003'
from workforce_test_day cross join (values (time '08:00',time '09:50'),(time '10:00',time '11:50'),(time '16:00',time '17:50')) hours(starts,ends);
select ok((cook_day_capacity('ee000000-0000-4000-8000-000000000003',day+1,null,null,
 'ee000000-0000-4000-8000-000000000007','18:00','19:50')->>'within_capacity')::boolean,'440 cooking plus 40 buffer minutes is allowed at exactly 480') from workforce_test_day;
select ok(not (cook_day_capacity('ee000000-0000-4000-8000-000000000003',day+1,null,null,
 'ee000000-0000-4000-8000-000000000007','18:00','19:51')->>'within_capacity')::boolean,'481 operational minutes is rejected') from workforce_test_day;
select set_config('request.jwt.claim.sub','ee000000-0000-4000-8000-000000000001',true);
select is((select count(*)::integer from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',
 null,'one_time',day+1,null,null,'18:00','19:50',null) where id='ee000000-0000-4000-8000-000000000003'),1,
 'the composed allocator accepts exactly 480 operational minutes') from workforce_test_day;
select is((select count(*)::integer from find_available_cooks_internal('ee000000-0000-4000-8000-000000000007',
 null,'one_time',day+1,null,null,'18:00','19:51',null) where id='ee000000-0000-4000-8000-000000000003'),0,
 'the composed allocator rejects 481 operational minutes') from workforce_test_day;
select set_config('request.jwt.claim.sub','ee000000-0000-4000-8000-000000000003',true);
select ok((update_cook_workforce_availability(array['454549','454550'],
 array(select n::smallint from generate_series(1,7)n where n<>extract(isodow from day+2)),
 '08:00','12:00','16:00','20:00')->>'saved')::boolean,'a non-conflicting weekly off saves through the existing cook path') from workforce_test_day;
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000003',day+2)->>'capacity_minutes')::numeric,0::numeric,
 'weekly offs remove operational capacity') from workforce_test_day;

insert into cook_availability_overrides(id,cook_id,valid_from,valid_until,weekday,is_day_off,created_by)
select 'ee000000-0000-4000-8000-000000000015','ee000000-0000-4000-8000-000000000002',
 day-42,day+14,extract(isodow from day+3),true,'ee000000-0000-4000-8000-000000000004' from workforce_test_day;
select ok((save_cook_availability_override('ee000000-0000-4000-8000-000000000002','ee000000-0000-4000-8000-000000000004',
 'ee000000-0000-4000-8000-000000000015',null)->>'saved')::boolean,'future override cancellation is conflict-checked');
select is((select valid_until from cook_availability_overrides where id='ee000000-0000-4000-8000-000000000015'),
 (statement_timestamp() at time zone 'Asia/Kolkata')::date-1,'cancellation retains the historical portion instead of deleting it');
select is((cook_day_capacity('ee000000-0000-4000-8000-000000000002',day-18)->>'source'),'dated_override',
 'historical dated availability remains readable after cancellation') from workforce_test_day;

select is((select count(*)::integer from workforce_request_dates('ee000000-0000-4000-8000-000000000002',
 'recurring',null,'2098-01-01',array[1,2,3,4,5]::smallint[])),5,'ordinary weekly workloads require five witnesses, not a short fixed scheduling horizon');
insert into customer_bookings (customer_id,address_id,cook_id,cook_name,schedule_type,recurrence_frequency,
 subscription_start_date,weekdays,start_time,end_time,assignment_mode)
select 'ee000000-0000-4000-8000-000000000001','ee000000-0000-4000-8000-000000000007',
 'ee000000-0000-4000-8000-000000000003','Monthly workforce fixture','recurring','monthly',
 anchor,null,'09:00','10:00','choose' from (values (date '2027-01-30'),(date '2027-01-31')) starts(anchor);
select set_eq(
 $$ select concat(extract(isodow from day),':',
   public.leave_matches_schedule(day,'recurring',null,date '2027-01-30',null)::integer,':',
   public.leave_matches_schedule(day,'recurring',null,date '2027-01-31',null)::integer)
   from public.workforce_request_dates('ee000000-0000-4000-8000-000000000003','recurring',null,
     '2098-01-01',array[1,2,3,4,5,6,7]::smallint[]) witness(day) $$,
 $$ select concat(extract(isodow from day),':',
   (extract(day from day)=least(30,extract(day from date_trunc('month',day)+interval '1 month - 1 day')))::integer,':',
   (extract(day from day)=extract(day from date_trunc('month',day)+interval '1 month - 1 day'))::integer)
   from generate_series(timestamp '2098-01-01',timestamp '2497-12-31',interval '1 day') calendar(day) $$,
 'monthly workload witnesses cover every weekday and clamped-month pattern across a full century-changing Gregorian cycle');
select ok(not has_function_privilege('authenticated','public.save_cook_availability_override(uuid,uuid,uuid,jsonb)','execute'),'cooks cannot call the administrator mutation RPC');
select throws_ok($$ update cook_availability_change_events set outcome='saved'
 where cook_id='ee000000-0000-4000-8000-000000000002' and outcome='rejected' $$,
 'P0001','Availability change history is immutable','rejected change audit is immutable');
select * from finish();
rollback;
