begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, raw_user_meta_data) values
 ('d18a0000-0000-4000-8000-000000000001', 'gate-customer@example.test', '{"account_type":"customer","full_name":"Fixture"}'),
 ('d18a0000-0000-4000-8000-000000000002', 'gate-cook@example.test', '{}'),
 ('d18a0000-0000-4000-8000-000000000003', 'gate-admin@example.test', '{}');
insert into public.cook_profiles
 (id, display_name, supported_cuisines, service_postal_codes, available_weekdays, available_from, available_to, is_active)
values ('d18a0000-0000-4000-8000-000000000002', 'Fixture Cook', array['North Indian'],
 array['411001'], array[1,2,3,4,5,6,7]::smallint[], '00:00', '23:59', true);
insert into public.customer_addresses (id, user_id, label, address_line_1, city, state, postal_code)
values ('d18a0000-0000-4000-8000-000000000004', 'd18a0000-0000-4000-8000-000000000001',
 'Home', 'Fixture street', 'Pune', 'Maharashtra', '411001');
insert into public.customer_bookings
 (id, customer_id, address_id, cook_id, cook_name, party_size, schedule_type,
  subscription_start_date, weekdays, start_time, end_time, assignment_mode)
values ('d18a0000-0000-4000-8000-000000000005', 'd18a0000-0000-4000-8000-000000000001',
 'd18a0000-0000-4000-8000-000000000004', 'd18a0000-0000-4000-8000-000000000002',
 'Fixture Cook', 2, 'recurring', current_date - 14,
 array[1,2,3,4,5,6,7]::smallint[], '09:00', '10:00', 'choose');
update public.cook_payout_visit_policy set linked_visits_from = statement_timestamp() - interval '1 day';
insert into public.booking_visits (id, booking_id, service_date, started_at, completed_at, completed_by_cook_id)
values ('d18a0000-0000-4000-8000-000000000006', 'd18a0000-0000-4000-8000-000000000005',
 current_date - 1, now() - interval '2 hours', now() - interval '1 hour', 'd18a0000-0000-4000-8000-000000000002');

select is((select status from public.financial_approval_control), 'NOT_APPROVED', 'gate starts not approved');
select is((select numeric_value from public.platform_settings where key = 'cook_payout_percentage'),
 65::numeric, 'legacy percentage is unchanged');
select ok(not has_table_privilege('service_role', 'public.financial_approval_control', 'update'),
 'service role cannot update control directly');
select ok(not has_table_privilege('service_role', 'public.financial_approval_events', 'insert'),
 'service role cannot forge audit events directly');
select ok(not has_function_privilege('authenticated',
 'public.admin_change_financial_approval(uuid,text,integer,timestamptz,text,text,text,uuid)', 'execute'),
 'customers and cooks cannot change approval');
select ok(not has_function_privilege('service_role',
 'public.admin_review_manual_customer_collection_without_approval(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)', 'execute'),
 'server role cannot bypass collection gate');
select ok(not has_function_privilege('service_role',
 'public.record_confirmed_cook_payout_without_approval(uuid,numeric,text,text,uuid,uuid[],boolean)', 'execute'),
 'server role cannot bypass payout gate');
select ok(not has_function_privilege('service_role',
 'public.record_cook_payout_for_visits(uuid,numeric,text,text,uuid,uuid[])', 'execute'),
 'server role cannot use the older payout RPC');

set local role service_role;
create temporary table gate_collection as select public.admin_record_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000010', 'd18a0000-0000-4000-8000-000000000005',
 10000, 'upi', 'GATE-FIXTURE-ONE', '2020-01-01 10:00+05:30', 'Synthetic receipt',
 'd18a0000-0000-4000-8000-000000000003') as id;
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000011', (select id from gate_collection), 'verified', null, null,
 'Synthetic bank review', true, false, 'd18a0000-0000-4000-8000-000000000003'),
 'approval_required', 'verification is explicitly blocked without approval');
select is((select count(*)::int from public.manual_customer_collection_events
 where collection_id = (select id from gate_collection)), 0, 'blocked verification creates no receipt event');
select is(public.record_confirmed_cook_payout_for_visits(
 'd18a0000-0000-4000-8000-000000000002', 100, 'Fixture', 'Synthetic reference',
 'd18a0000-0000-4000-8000-000000000003', array['d18a0000-0000-4000-8000-000000000006']::uuid[], true),
 null::uuid, 'payout is blocked without approval');
select is((select count(*)::int from public.financial_approval_events
 where event_type in ('collection_verification_blocked','payout_blocked')), 2,
 'blocked operations are audited with the actor');
select ok((select bool_and(actor_id = 'd18a0000-0000-4000-8000-000000000003'::uuid)
 from public.financial_approval_events where event_type in ('collection_verification_blocked','payout_blocked')),
 'blocked operation history retains the session actor');
select is(public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000020', 'approve', 0,
 '2020-01-01 00:00+00', 'Synthetic approver', 'Synthetic evidence',
 'Synthetic approval for rollback-only test', 'd18a0000-0000-4000-8000-000000000003'),
 'recorded', 'documented test approval can be recorded');
select is(public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000020', 'approve', 0,
 '2020-01-01 00:00+00', 'Synthetic approver', 'Synthetic evidence',
 'Synthetic approval for rollback-only test', 'd18a0000-0000-4000-8000-000000000003'),
 'recorded', 'approval retry is idempotent');
select throws_ok($$ select public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000021', 'revoke', 0, null, null, null,
 'Synthetic revocation reason', 'd18a0000-0000-4000-8000-000000000003') $$,
 'P0001', 'Financial approval changed; refresh and try again', 'stale approval revision is rejected');
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000011', (select id from gate_collection), 'verified', null, null,
 'Synthetic bank review', true, false, 'd18a0000-0000-4000-8000-000000000003'),
 'verified', 'verified receipt is allowed under active approval');
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000011', (select id from gate_collection), 'verified', null, null,
 'Synthetic bank review', true, false, 'd18a0000-0000-4000-8000-000000000003'),
 'verified', 'verification retry remains idempotent');
select is((select count(*)::int from public.financial_approval_events
 where event_type = 'collection_verification_permitted'), 1, 'successful verification is audited once');
select ok(public.record_confirmed_cook_payout_for_visits(
 'd18a0000-0000-4000-8000-000000000002', 100, 'Fixture', 'Synthetic reference',
 'd18a0000-0000-4000-8000-000000000003', array['d18a0000-0000-4000-8000-000000000006']::uuid[], true)
 is not null, 'legacy payout can be recorded with active approval');
select is((select count(*)::int from public.financial_approval_events where event_type = 'payout_permitted'), 1,
 'permitted payout is audited');
select is(public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000022', 'revoke', 1, null, null, null,
 'Synthetic revocation reason', 'd18a0000-0000-4000-8000-000000000003'),
 'recorded', 'approval can be revoked');
select is((select status from public.admin_financial_approval_status()), 'REVOKED', 'revoked status is visible');
create temporary table revoked_collection as select public.admin_record_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000025', 'd18a0000-0000-4000-8000-000000000005',
 10000, 'upi', 'GATE-FIXTURE-TWO', '2020-01-01 10:00+05:30', 'Synthetic receipt',
 'd18a0000-0000-4000-8000-000000000003') as id;
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000026', (select id from revoked_collection), 'verified', null, null,
 'Synthetic bank review', true, false, 'd18a0000-0000-4000-8000-000000000003'),
 'approval_required', 'new verification is blocked after revocation');
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000027', (select id from revoked_collection), 'rejected', null, null,
 'Synthetic rejection review', false, false, 'd18a0000-0000-4000-8000-000000000003'),
 'rejected', 'rejection remains available after revocation');
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000011', (select id from gate_collection), 'verified', null, null,
 'Synthetic bank review', true, false, 'd18a0000-0000-4000-8000-000000000003'),
 'verified', 'an already completed verification retry remains idempotent after revocation');
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000023', (select id from gate_collection), 'refund', 1000, 'SYNTHETIC-REFUND',
 'Synthetic refund reviewed', true, true, 'd18a0000-0000-4000-8000-000000000003'),
 'refund', 'reviewed refund remains available after revocation');
select is(public.admin_review_manual_customer_collection(
 'd18a0000-0000-4000-8000-000000000028', (select id from gate_collection), 'reversed', null, null,
 'Synthetic reversal reviewed', false, true, 'd18a0000-0000-4000-8000-000000000003'),
 'reversed', 'reviewed reversal remains available after revocation');
select is(public.update_cook_payout_percentage(65, 'd18a0000-0000-4000-8000-000000000003'),
 65::numeric, 'the existing legacy percentage can remain unchanged');
select is((select count(*)::int from public.financial_approval_events where event_type = 'payout_percentage_changed'),
 1, 'legacy percentage changes are audited');
select is(public.record_confirmed_cook_payout_for_visits(
 'd18a0000-0000-4000-8000-000000000002', 100, 'Fixture', 'Synthetic reference',
 'd18a0000-0000-4000-8000-000000000003', array['d18a0000-0000-4000-8000-000000000006']::uuid[], true),
 null::uuid, 'payout is blocked after revocation');
select is(public.admin_change_financial_approval(
 'd18a0000-0000-4000-8000-000000000024', 'approve', 2,
 '2100-01-01 00:00+00', 'Synthetic approver', 'Synthetic future evidence',
 'Synthetic future effective date', 'd18a0000-0000-4000-8000-000000000003'),
 'recorded', 'future approval can be recorded');
select is((select active from public.admin_financial_approval_status()), false,
 'future approval is not active');
select is(public.record_confirmed_cook_payout_for_visits(
 'd18a0000-0000-4000-8000-000000000002', 100, 'Fixture', 'Synthetic reference',
 'd18a0000-0000-4000-8000-000000000003', array['d18a0000-0000-4000-8000-000000000006']::uuid[], true),
 null::uuid, 'future approval does not permit payouts');
reset role;
select throws_ok($$ delete from public.financial_approval_events $$,
 'P0001', 'Occurrence assignment events are immutable', 'financial audit history is immutable');
select ok(exists (select 1 from pg_constraint where conrelid = 'public.occurrence_earnings_ledger'::regclass
 and pg_get_constraintdef(oid) like '%payable_paise = 0%'), 'occurrence payouts remain blocked');

select * from finish();
rollback;
