begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, raw_user_meta_data) values
 ('a8000000-0000-4000-8000-000000000001', 'matcher-customer@example.test', '{"account_type":"customer","full_name":"Matcher Customer"}'),
 ('a8000000-0000-4000-8000-000000000002', 'matcher-admin@example.test', '{}');
insert into public.service_areas (id, name, city, state, postal_codes, is_active) values
 ('a8000000-0000-4000-8000-000000000003', 'Matcher A', 'Pune', 'Maharashtra', array['454534'], true),
 ('a8000000-0000-4000-8000-000000000004', 'Matcher B', 'Pune', 'Maharashtra', array['454534'], true);
insert into public.customer_addresses (id, user_id, label, address_line_1, city, state, postal_code, service_area_id) values
 ('a8000000-0000-4000-8000-000000000005', 'a8000000-0000-4000-8000-000000000001', 'Home', '1 Test Street', 'Pune', 'Maharashtra', '454534', 'a8000000-0000-4000-8000-000000000003'),
 ('a8000000-0000-4000-8000-000000000006', 'a8000000-0000-4000-8000-000000000001', 'Work', '2 Test Street', 'Pune', 'Maharashtra', '454534', 'a8000000-0000-4000-8000-000000000004');
insert into public.cook_profiles
 (id, display_name, supported_cuisines, can_cook_non_veg, service_postal_codes, available_weekdays,
  available_from, available_to, evening_available_from, evening_available_to, is_active)
values
 ('a8000000-0000-4000-8000-000000000007', 'Matcher Cook A', array['North Indian'], true, array['454534'], array[1,2,3,4,5,6,7]::smallint[], '08:00', '14:00', '16:00', '18:00', true),
 ('a8000000-0000-4000-8000-000000000008', 'Matcher Cook B', array['North Indian'], true, array['454534'], array[1,2,3,4,5,6,7]::smallint[], '08:00', '14:00', '16:00', '18:00', true);
insert into public.cook_profiles
 (display_name, supported_cuisines, can_cook_non_veg, service_postal_codes, available_weekdays, available_from, available_to, is_active)
select 'Matcher Helper ' || n, array['North Indian'], n <= 2, array['454534'],
 array[1,2,3,4,5,6,7]::smallint[], '08:00', '18:00', true from generate_series(1,10) n;
insert into public.cook_service_areas (cook_id, service_area_id) values
 ('a8000000-0000-4000-8000-000000000007', 'a8000000-0000-4000-8000-000000000003'),
 ('a8000000-0000-4000-8000-000000000008', 'a8000000-0000-4000-8000-000000000003'),
 ('a8000000-0000-4000-8000-000000000008', 'a8000000-0000-4000-8000-000000000004');
update public.cook_profiles set primary_service_area_id =
 case id when 'a8000000-0000-4000-8000-000000000007'::uuid then 'a8000000-0000-4000-8000-000000000003'::uuid
 else 'a8000000-0000-4000-8000-000000000004'::uuid end
where id in ('a8000000-0000-4000-8000-000000000007', 'a8000000-0000-4000-8000-000000000008');
insert into public.cook_documents (cook_id, kind, object_path, status)
select cook, kind, cook::text || '/matcher/' || kind, 'approved'
from unnest(array['a8000000-0000-4000-8000-000000000007','a8000000-0000-4000-8000-000000000008']::uuid[]) as cook,
 unnest(array['identity','address','police','photo']) as kind;
create temporary table matcher_date as
select (now() at time zone 'Asia/Kolkata')::date + 10 as day;
grant select on matcher_date to authenticated, service_role;
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type, service_date, start_time, end_time, assignment_mode)
values
 ('a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000001','a8000000-0000-4000-8000-000000000005','a8000000-0000-4000-8000-000000000007','Matcher Cook A',2,'one_time',(select day - 1 from matcher_date),'09:00','10:00','choose'),
 ('a8000000-0000-4000-8000-000000000010','a8000000-0000-4000-8000-000000000001','a8000000-0000-4000-8000-000000000006','a8000000-0000-4000-8000-000000000008','Matcher Cook B',2,'one_time',(select day - 1 from matcher_date),'09:00','10:00','choose');
select set_config('request.jwt.claim.sub', 'a8000000-0000-4000-8000-000000000002', true);
select set_config('rasoigo.occurrence_event_reason', 'Matcher fixture', true);
insert into public.booking_occurrences (id, booking_id, service_date, start_time, end_time, status, assigned_cook_id) values
 ('a8000000-0000-4000-8000-000000000011','a8000000-0000-4000-8000-000000000009',(select day from matcher_date),'09:00','10:00','scheduled','a8000000-0000-4000-8000-000000000007'),
 ('a8000000-0000-4000-8000-000000000012','a8000000-0000-4000-8000-000000000009',(select day from matcher_date),'10:03','11:33','planned',null),
 ('a8000000-0000-4000-8000-000000000013','a8000000-0000-4000-8000-000000000010',(select day from matcher_date),'10:30','11:30','planned','a8000000-0000-4000-8000-000000000008');

insert into public.catalogue_meals (id, name, sort_order, is_active)
values ('breakfast', 'Breakfast', 1, true) on conflict (id) do nothing;
insert into public.catalogue_subcategories (id, meal_id, name, sort_order, is_active)
values ('a8000000-0000-4000-8000-000000000016', 'breakfast', 'Matcher dishes', 1, true);
insert into public.catalogue_dishes (id, name, dietary_type, is_active)
values ('a8000000-0000-4000-8000-000000000017', 'Matcher dish', 'vegetarian', true);
insert into public.catalogue_meal_dishes (subcategory_id, dish_id, is_active)
values ('a8000000-0000-4000-8000-000000000016', 'a8000000-0000-4000-8000-000000000017', true);

select set_config('request.jwt.claim.sub', 'a8000000-0000-4000-8000-000000000001', true);
set local role authenticated;
select is((select count(*)::integer from public.find_available_cooks(
 'a8000000-0000-4000-8000-000000000005', null, 'one_time',
 (select day from matcher_date), null, null, '09:30', '10:30')
 where id = 'a8000000-0000-4000-8000-000000000007'), 0,
 'legacy one-time matching detects a scheduled occurrence');
select is((select count(*)::integer from public.find_available_cooks(
 'a8000000-0000-4000-8000-000000000005', null, 'recurring',
 null, (select day from matcher_date), null, '09:30', '10:30')
 where id = 'a8000000-0000-4000-8000-000000000007'), 0,
 'legacy recurring matching detects a scheduled occurrence');
select is((select count(*)::integer from public.find_available_cooks(
 'a8000000-0000-4000-8000-000000000005', null, 'one_time',
 (select day from matcher_date), null, null, '10:30', '11:30')
 where id = 'a8000000-0000-4000-8000-000000000008'), 1,
 'planned occurrences do not block legacy matching');
select throws_ok($$ select public.create_one_time_booking_with_quote(
 'a8000000-0000-4000-8000-000000000018', 'a8000000-0000-4000-8000-000000000005',
 (select day from matcher_date), '09:30', 'choose', 'a8000000-0000-4000-8000-000000000007',
 array['a8000000-0000-4000-8000-000000000017']::uuid[], array[]::uuid[], 2::smallint,
 null, 119, 119) $$, 'P0001', 'The selected cook is no longer available',
 'the real legacy booking transaction rejects a conflicting occurrence');
reset role;
select set_config('request.jwt.claim.sub', 'a8000000-0000-4000-8000-000000000002', true);

select ok(not has_function_privilege('authenticated',
 'public.find_available_cooks_for_occurrence(uuid,uuid)', 'execute'), 'ordinary users cannot invoke the privileged matcher');
select ok(has_function_privilege('service_role',
 'public.find_available_cooks_for_occurrence(uuid,uuid)', 'execute'), 'the trusted application role can invoke the matcher');
set local role service_role;
select throws_ok($$ select * from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', null) $$,
 'P0001', 'Occurrence not found or booking unavailable', 'missing occurrence is rejected');
select throws_ok($$ select * from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000099') $$,
 'P0001', 'Occurrence not found or booking unavailable', 'unknown occurrence is rejected');
select throws_ok($$ select * from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000010', 'a8000000-0000-4000-8000-000000000012') $$,
 'P0001', 'Occurrence not found or booking unavailable', 'another booking cannot supply the occurrence');
select is((select duration_minutes from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 90, 'the saved occurrence duration is returned');
select is((select start_time from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), '10:03'::time, 'the saved occurrence time is returned');
select is((select occurrence_id from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'),
 'a8000000-0000-4000-8000-000000000012'::uuid, 'each result identifies the requested occurrence');
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000011')
 where id = 'a8000000-0000-4000-8000-000000000007'), 1, 'an occurrence does not conflict with itself');
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000007'), 0, 'a same-booking sibling requires the travel buffer');
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 1, 'a planned preview-like occurrence does not reserve a cook');
select is(current_setting('request.jwt.claim.sub', true),
 'a8000000-0000-4000-8000-000000000002', 'the original authentication subject is restored');
reset role;

select throws_ok($$ insert into public.booking_occurrences (booking_id, service_date, start_time, end_time)
 values ('a8000000-0000-4000-8000-000000000009',(select day from matcher_date),'09:30','10:30') $$,
 '23P01', null, 'overlapping occurrences for the same booking are rejected');
update public.booking_occurrences set start_time = '10:06', end_time = '11:36'
where id = 'a8000000-0000-4000-8000-000000000012';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000007'), 1, 'a sibling is independently matchable when the buffer fits');
reset role;
update public.booking_occurrences set status = 'scheduled'
where id = 'a8000000-0000-4000-8000-000000000013';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'a scheduled occurrence on another booking blocks an overlap');
reset role;
update public.booking_occurrences set status = 'planned', start_time = '08:55', end_time = '09:55'
where id = 'a8000000-0000-4000-8000-000000000013';
update public.booking_occurrences set status = 'scheduled'
where id = 'a8000000-0000-4000-8000-000000000013';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'unknown travel from another occurrence fails closed');
reset role;
insert into public.locality_travel_times (from_service_area_id, to_service_area_id, travel_minutes, updated_by)
values ('a8000000-0000-4000-8000-000000000004', 'a8000000-0000-4000-8000-000000000003', 5,
 'a8000000-0000-4000-8000-000000000002');
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 1, 'the correct directional route and buffer allow the occurrence');
reset role;
update public.booking_occurrences set status = 'planned'
where id = 'a8000000-0000-4000-8000-000000000013';

insert into public.cook_leave_requests (cook_id, leave_date, start_time, end_time, full_day, reason, status, reviewed_at, reviewed_by)
values ('a8000000-0000-4000-8000-000000000008', (select day from matcher_date), '10:00', '12:00', false,
 'Test leave', 'approved', now(), 'a8000000-0000-4000-8000-000000000002');
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'approved leave remains enforced');
reset role;
delete from public.cook_leave_requests where cook_id = 'a8000000-0000-4000-8000-000000000008';
update public.cook_documents set expires_on = (select day - 1 from matcher_date)
where cook_id = 'a8000000-0000-4000-8000-000000000008' and kind = 'identity';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'documents must be valid on the occurrence date');
reset role;
update public.cook_documents set expires_on = null
where cook_id = 'a8000000-0000-4000-8000-000000000008' and kind = 'identity';
delete from public.cook_service_areas
where cook_id = 'a8000000-0000-4000-8000-000000000008'
 and service_area_id = 'a8000000-0000-4000-8000-000000000003';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'locality coverage remains enforced');
reset role;
insert into public.cook_service_areas (cook_id, service_area_id)
values ('a8000000-0000-4000-8000-000000000008', 'a8000000-0000-4000-8000-000000000003');
update public.cook_profiles set is_active = false where id = 'a8000000-0000-4000-8000-000000000008';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'inactive cooks remain ineligible');
reset role;
update public.cook_profiles set is_active = true, available_to = '11:00'
where id = 'a8000000-0000-4000-8000-000000000008';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'the entire occurrence duration must fit cook availability');
reset role;
update public.cook_profiles set available_to = '14:00', can_cook_non_veg = false
where id = 'a8000000-0000-4000-8000-000000000008';
insert into public.customer_bookings
(id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type, service_date,
 start_time, end_time, assignment_mode, selected_items)
values ('a8000000-0000-4000-8000-000000000021','a8000000-0000-4000-8000-000000000001',
'a8000000-0000-4000-8000-000000000005','a8000000-0000-4000-8000-000000000007',
'Matcher Cook A',2,'one_time',(select day - 1 from matcher_date),'09:00','10:00','choose',
'[{"dietaryType":"non_vegetarian"}]'::jsonb);
insert into public.booking_occurrences (id,booking_id,service_date,start_time,end_time)
values ('a8000000-0000-4000-8000-000000000022','a8000000-0000-4000-8000-000000000021',
(select day from matcher_date),'10:03','11:33');
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000021', 'a8000000-0000-4000-8000-000000000022')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'non-vegetarian eligibility remains enforced');
reset role;
update public.cook_profiles set can_cook_non_veg = true where id = 'a8000000-0000-4000-8000-000000000008';
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type, service_date, start_time, end_time, assignment_mode)
values ('a8000000-0000-4000-8000-000000000014','a8000000-0000-4000-8000-000000000001',
 'a8000000-0000-4000-8000-000000000005','a8000000-0000-4000-8000-000000000008',
 'Matcher Cook B',2,'one_time',(select day from matcher_date),'10:30','11:30','choose');
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0, 'confirmed legacy bookings remain conflict inputs');
reset role;
delete from public.customer_bookings where id = 'a8000000-0000-4000-8000-000000000014';
select set_config('request.jwt.claim.sub', 'a8000000-0000-4000-8000-000000000001', true);
set local role authenticated;
select is((select count(*)::integer from public.find_available_cooks(
 'a8000000-0000-4000-8000-000000000005', null, 'one_time',
 (select day from matcher_date), null, null, '10:06', '11:36')
 where id = 'a8000000-0000-4000-8000-000000000008'), 1, 'legacy matching remains unchanged');
reset role;

update public.booking_occurrences set start_time = '09:00', end_time = '10:00', status = 'scheduled'
where id = 'a8000000-0000-4000-8000-000000000013';
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type, service_date, start_time, end_time, assignment_mode)
values ('a8000000-0000-4000-8000-000000000015','a8000000-0000-4000-8000-000000000001',
 'a8000000-0000-4000-8000-000000000005','a8000000-0000-4000-8000-000000000008',
 'Matcher Cook B',2,'one_time',(select day from matcher_date),'09:00','10:00','choose');
delete from public.locality_travel_times
where from_service_area_id = 'a8000000-0000-4000-8000-000000000004'
  and to_service_area_id = 'a8000000-0000-4000-8000-000000000003';
set local role service_role;
select is((select count(*)::integer from public.find_available_cooks_for_occurrence(
 'a8000000-0000-4000-8000-000000000009', 'a8000000-0000-4000-8000-000000000012')
 where id = 'a8000000-0000-4000-8000-000000000008'), 0,
 'all equally close previous assignments must have feasible travel');
reset role;

-- Exercise the assignment transaction against the same authoritative matcher.
delete from public.customer_bookings where id = 'a8000000-0000-4000-8000-000000000015';
select ok(not has_function_privilege('authenticated',
 'public.assign_booking_occurrence(uuid,uuid,date,uuid,uuid,text)', 'execute'),
 'ordinary users cannot execute occurrence assignment');
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000099',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','Occurrence not found or booking unavailable','unknown occurrence is rejected');
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000010','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','Occurrence not found or booking unavailable','mismatched booking is rejected');
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day + 1 from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','Occurrence not found or booking unavailable','mismatched date is rejected');
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','infeasible occurrence travel is rejected');
reset role;
update public.booking_occurrences set status = 'planned'
where id = 'a8000000-0000-4000-8000-000000000013';
update public.cook_profiles set is_active = false where id = 'a8000000-0000-4000-8000-000000000008';
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','inactive cook is rejected');
reset role;
update public.cook_profiles set is_active = true where id = 'a8000000-0000-4000-8000-000000000008';
update public.cook_documents set status = 'pending'
where cook_id = 'a8000000-0000-4000-8000-000000000008' and kind = 'identity';
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','unapproved documents are rejected');
reset role;
update public.cook_documents set status = 'approved'
where cook_id = 'a8000000-0000-4000-8000-000000000008' and kind = 'identity';
delete from public.cook_service_areas where cook_id = 'a8000000-0000-4000-8000-000000000008'
 and service_area_id = 'a8000000-0000-4000-8000-000000000003';
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','missing locality is rejected');
reset role;
insert into public.cook_service_areas (cook_id, service_area_id)
values ('a8000000-0000-4000-8000-000000000008','a8000000-0000-4000-8000-000000000003');
insert into public.cook_leave_requests (cook_id,leave_date,start_time,end_time,full_day,reason,status,reviewed_at,reviewed_by)
values ('a8000000-0000-4000-8000-000000000008',(select day from matcher_date),'10:00','12:00',false,
 'Test leave','approved',now(),'a8000000-0000-4000-8000-000000000002');
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','approved leave is rejected');
reset role;
delete from public.cook_leave_requests where cook_id = 'a8000000-0000-4000-8000-000000000008';
insert into public.customer_bookings
 (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,service_date,start_time,end_time,assignment_mode)
values ('a8000000-0000-4000-8000-000000000014','a8000000-0000-4000-8000-000000000001',
 'a8000000-0000-4000-8000-000000000005','a8000000-0000-4000-8000-000000000008',
 'Matcher Cook B',2,'one_time',(select day from matcher_date),'10:30','11:30','choose');
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','legacy overlap is rejected');
reset role;
delete from public.customer_bookings where id = 'a8000000-0000-4000-8000-000000000014';
update public.booking_occurrences set start_time = '10:30', end_time = '11:30', status = 'scheduled'
where id = 'a8000000-0000-4000-8000-000000000013';
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The selected cook is not eligible or available','occurrence overlap is rejected');
reset role;
update public.booking_occurrences set start_time = '09:00', end_time = '10:00', status = 'planned'
where id = 'a8000000-0000-4000-8000-000000000013';
set local role service_role;
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test'); select 1/0 $$,
 '22012',null,'a later error rolls back assignment');
select is((select count(*)::integer from public.booking_occurrence_assignment_events
 where occurrence_id = 'a8000000-0000-4000-8000-000000000012'),0,
 'failed assignments leave no audit events');
select is((select status from public.booking_occurrences
 where id = 'a8000000-0000-4000-8000-000000000012'),'planned',
 'failed assignments leave the occurrence planned');
select lives_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Coverage') $$,'assignment succeeds');
select is((select assigned_cook_id from public.booking_occurrences
 where id = 'a8000000-0000-4000-8000-000000000012'),
 'a8000000-0000-4000-8000-000000000008'::uuid,'the correct occurrence is assigned');
select is((select count(*)::integer from public.booking_occurrence_assignment_events
 where occurrence_id = 'a8000000-0000-4000-8000-000000000012'
 and previous_cook_id is null and assigned_cook_id = 'a8000000-0000-4000-8000-000000000008'
 and previous_status = 'planned' and new_status = 'scheduled'
 and actor_id = 'a8000000-0000-4000-8000-000000000002' and reason = 'Coverage'),
 1,'assignment and status are audited together');
select throws_ok($$ select public.assign_booking_occurrence(
 'a8000000-0000-4000-8000-000000000009','a8000000-0000-4000-8000-000000000012',
 (select day from matcher_date),'a8000000-0000-4000-8000-000000000008',
 'a8000000-0000-4000-8000-000000000002','Test') $$,
 'P0001','The occurrence is already assigned or unavailable','duplicate assignment is rejected');
reset role;

select * from finish();
rollback;
