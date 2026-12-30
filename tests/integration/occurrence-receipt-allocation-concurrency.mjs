import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const container = "supabase_db_rasoigo_frontend_disposable_60f7";
const customer = "d17f0000-0000-4000-8000-000000000001";
const cook = "d17f0000-0000-4000-8000-000000000002";
const admin = "d17f0000-0000-4000-8000-000000000003";
const address = "d17f0000-0000-4000-8000-000000000004";
const booking = "d17f0000-0000-4000-8000-000000000005";
const occurrenceOne = "d17f0000-0000-4000-8000-000000000006";
const occurrenceTwo = "d17f0000-0000-4000-8000-000000000007";
const occurrenceThree = "d17f0000-0000-4000-8000-000000000014";

function args(sql, name) {
  return [
    "exec",
    "-i",
    "-e",
    `PGAPPNAME=${name}`,
    container,
    "psql",
    "-X",
    "-U",
    "supabase_admin",
    "-d",
    "postgres",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql,
  ];
}

function query(sql) {
  const result = spawnSync("docker", args(sql, "task17c-query"), {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").at(-1);
}

function concurrent(sql, name) {
  const child = spawn("docker", args(sql, name));
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.resume();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stderr }));
  });
}

async function waitFor(name, condition) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (
      query(
        `select exists(select 1 from pg_stat_activity where application_name='${name}' and ${condition})`,
      ) === "t"
    )
      return;
    await delay(50);
  }
  throw new Error(`Fixture session ${name} did not reach the expected state`);
}

test("concurrent gross allocations cannot overspend and retries remain idempotent", async () => {
  const identity = spawnSync(
    "docker",
    [
      "inspect",
      container,
      "--format",
      '{{index .Config.Labels "com.supabase.cli.project"}}',
    ],
    { encoding: "utf8" },
  );
  assert.equal(identity.status, 0);
  assert.equal(identity.stdout.trim(), "rasoigo_frontend_disposable_60f7");
  assert.equal(query("select status || ':' || revision from public.financial_approval_control"), "NOT_APPROVED:0");
  assert.equal(
    query(
      `select count(*) from auth.users where id in ('${customer}','${cook}','${admin}')`,
    ),
    "0",
  );
  assert.equal(
    query(
      `select count(*) from public.customer_bookings where id='${booking}'`,
    ),
    "0",
  );
  let inserted = false;
  try {
    query(`
      begin;
      insert into auth.users (id,email,raw_user_meta_data) values
        ('${customer}','task17c-race-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
        ('${cook}','task17c-race-cook@example.test','{}'),
        ('${admin}','task17c-race-admin@example.test','{}');
      select public.admin_change_financial_approval(
        'd17f0000-0000-4000-8000-000000000099','approve',0,'2020-01-01 00:00+00',
        'Synthetic approver','Synthetic test evidence','Synthetic test approval','${admin}');
      insert into public.cook_profiles
        (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
      values ('${cook}','Fixture Cook',array['North Indian'],array['411001'],
        array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
      insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
      values ('${address}','${customer}','Home','Fixture street','Pune','Maharashtra','411001');
      insert into public.customer_bookings
        (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,service_date,start_time,end_time,assignment_mode)
      values ('${booking}','${customer}','${address}','${cook}','Fixture Cook',2,'one_time',
        (clock_timestamp() at time zone 'Asia/Kolkata')::date,'00:00','01:00','choose');
      insert into public.booking_quotes
        (booking_id,customer_id,request_id,request_details,currency,frequency,selected_items,service_duration_minutes,
         pricing_key,pricing_updated_at,base_price,per_visit_price,visit_count,total)
      values ('${booking}','${customer}','d17f0000-0000-4000-8000-000000000008',
        '{}','INR','one_time','[{"kind":"dish","quantity":1}]',60,'fixture',clock_timestamp(),1000,1000,1,1000);
      select set_config('request.jwt.claim.sub','${admin}',true);
      select set_config('rasoigo.occurrence_event_reason','Fixture',true);
      insert into public.booking_occurrences (id,booking_id,service_date,start_time,end_time,status,assigned_cook_id) values
        ('${occurrenceOne}','${booking}',(clock_timestamp() at time zone 'Asia/Kolkata')::date,'00:00','01:00','scheduled','${cook}'),
        ('${occurrenceTwo}','${booking}',(clock_timestamp() at time zone 'Asia/Kolkata')::date,'01:00','02:00','scheduled','${cook}'),
        ('${occurrenceThree}','${booking}',(clock_timestamp() at time zone 'Asia/Kolkata')::date,'02:00','03:00','scheduled','${cook}');
      commit;
    `);
    inserted = true;
    const receipt =
      query(`set role service_role; select public.admin_record_manual_customer_collection(
      'd17f0000-0000-4000-8000-000000000009','${booking}',70000,'upi','RACE-17C-ONE',
      '2020-01-01 10:00+05:30','Fixture request','${admin}')`);
    query(`set role service_role; select public.admin_review_manual_customer_collection(
      'd17f0000-0000-4000-8000-000000000010','${receipt}','verified',null,null,
      'Fixture bank review',true,false,'${admin}')`);
    const allocate = (
      request,
      occurrence,
      amount,
    ) => `select public.admin_allocate_occurrence_receipt(
      '${request}','${receipt}','${occurrence}',${amount},'Fixture allocation','${admin}');`;
    const first = concurrent(
      `begin; set local role service_role;
      ${allocate("d17f0000-0000-4000-8000-000000000011", occurrenceOne, 50000)}
      select pg_sleep(2); commit;`,
      "task17c-allocation-first",
    );
    await waitFor("task17c-allocation-first", "wait_event='PgSleep'");
    const second = concurrent(
      `begin; set local role service_role;
      ${allocate("d17f0000-0000-4000-8000-000000000012", occurrenceTwo, 50000)}
      commit;`,
      "task17c-allocation-second",
    );
    await waitFor("task17c-allocation-second", "wait_event_type='Lock'");
    const [winner, loser] = await Promise.all([first, second]);
    assert.equal(winner.status, 0, winner.stderr);
    assert.notEqual(loser.status, 0);
    assert.match(loser.stderr, /exceeds the verified collection balance/);
    assert.equal(
      query(`select count(*) from public.occurrence_receipt_allocation_events
      where collection_id='${receipt}' and event_type='allocated'`),
      "1",
    );

    const retrySql = allocate(
      "d17f0000-0000-4000-8000-000000000013",
      occurrenceTwo,
      20000,
    );
    const retryFirst = concurrent(
      `begin; set local role service_role; ${retrySql}
      select pg_sleep(2); commit;`,
      "task17c-retry-first",
    );
    await waitFor("task17c-retry-first", "wait_event='PgSleep'");
    const retrySecond = concurrent(
      `begin; set local role service_role; ${retrySql}
      commit;`,
      "task17c-retry-second",
    );
    await waitFor("task17c-retry-second", "wait_event_type='Lock'");
    const [original, retried] = await Promise.all([retryFirst, retrySecond]);
    assert.equal(original.status, 0, original.stderr);
    assert.equal(retried.status, 0, retried.stderr);
    assert.equal(
      query(`select count(*) from public.occurrence_receipt_allocation_events
      where request_id='d17f0000-0000-4000-8000-000000000013'`),
      "1",
    );
    const refundSql = `select public.admin_review_manual_customer_collection(
      'd17f0000-0000-4000-8000-000000000015','${receipt}','refund',10000,'RACE-17C-REFUND',
      'Fixture bank review',true,true,'${admin}');`;
    const refund = concurrent(
      `begin; set local role service_role; ${refundSql}
      select pg_sleep(2); commit;`,
      "task17c-refund-first",
    );
    await waitFor("task17c-refund-first", "wait_event='PgSleep'");
    const afterRefund = concurrent(
      `begin; set local role service_role;
      ${allocate("d17f0000-0000-4000-8000-000000000016", occurrenceThree, 1)}
      commit;`,
      "task17c-allocation-after-refund",
    );
    await waitFor("task17c-allocation-after-refund", "wait_event_type='Lock'");
    const [refunded, blocked] = await Promise.all([refund, afterRefund]);
    assert.equal(refunded.status, 0, refunded.stderr);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /exceeds the verified collection balance/);
    assert.equal(
      query(`select bool_and(source_disputed) from public.admin_occurrence_receipt_allocations()
      where collection_id='${receipt}'`),
      "t",
    );
    assert.equal(
      query(`select count(*) from public.occurrence_earnings_ledger
      where occurrence_id in ('${occurrenceOne}','${occurrenceTwo}','${occurrenceThree}')`),
      "0",
    );
  } finally {
    if (inserted)
      query(`
      begin;
      set local session_replication_role = replica;
      do $$ begin
        perform 1 from public.financial_approval_control where id for update;
        if not exists (select 1 from public.financial_approval_control where id and status='APPROVED' and revision=1)
          or not exists (select 1 from public.financial_approval_events where request_id='d17f0000-0000-4000-8000-000000000099' and actor_id='${admin}')
        then raise exception 'Synthetic approval changed; refusing fixture cleanup'; end if;
      end $$;
      update public.financial_approval_control set status='NOT_APPROVED', effective_at=null, revision=0
        where id and status='APPROVED' and revision=1 and exists (
          select 1 from public.financial_approval_events where request_id='d17f0000-0000-4000-8000-000000000099' and actor_id='${admin}');
      delete from public.financial_approval_events where actor_id='${admin}';
      delete from public.occurrence_receipt_allocation_events where booking_id='${booking}';
      delete from public.manual_customer_collection_events
        where collection_id in (select id from public.manual_customer_collections where booking_id='${booking}');
      delete from public.manual_customer_collections where booking_id='${booking}';
      delete from public.booking_occurrence_assignment_events where occurrence_id in ('${occurrenceOne}','${occurrenceTwo}','${occurrenceThree}');
      delete from public.booking_occurrences where id in ('${occurrenceOne}','${occurrenceTwo}','${occurrenceThree}');
      delete from public.booking_quotes where booking_id='${booking}';
      delete from public.customer_bookings where id='${booking}';
      delete from public.customer_addresses where id='${address}';
      delete from public.cook_profiles where id='${cook}';
      delete from public.customer_profiles where user_id='${customer}';
      delete from auth.users where id in ('${customer}','${cook}','${admin}');
      commit;
    `);
  }
});
