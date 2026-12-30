import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const container = "supabase_db_rasoigo_frontend_disposable_60f7";
const customer = "d17d0000-0000-4000-8000-000000000001";
const cook = "d17d0000-0000-4000-8000-000000000002";
const admin = "d17d0000-0000-4000-8000-000000000003";
const address = "d17d0000-0000-4000-8000-000000000004";
const booking = "d17d0000-0000-4000-8000-000000000005";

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
  const result = spawnSync("docker", args(sql, "task17b-query"), {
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

test("manual verification retries and competing refunds serialize", async () => {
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
        ('${customer}','task17b-race-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
        ('${cook}','task17b-race-cook@example.test','{}'),
        ('${admin}','task17b-race-admin@example.test','{}');
      select public.admin_change_financial_approval(
        'd17d0000-0000-4000-8000-000000000099','approve',0,'2020-01-01 00:00+00',
        'Synthetic approver','Synthetic test evidence','Synthetic test approval','${admin}');
      insert into public.cook_profiles
        (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
      values ('${cook}','Fixture Cook',array['North Indian'],array['411001'],
        array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
      insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
      values ('${address}','${customer}','Home','Fixture street','Pune','Maharashtra','411001');
      insert into public.customer_bookings
        (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,
         subscription_start_date,weekdays,start_time,end_time,assignment_mode)
      values ('${booking}','${customer}','${address}','${cook}','Fixture Cook',2,'recurring',
        (clock_timestamp() at time zone 'Asia/Kolkata')::date - 1,
        array[1,2,3,4,5,6,7]::smallint[],'09:00','10:00','choose');
      commit;
    `);
    inserted = true;
    const collection =
      query(`set role service_role; select public.admin_record_manual_customer_collection(
      'd17d0000-0000-4000-8000-000000000010','${booking}',10000,'upi','RACE-17B-ONE',
      '2020-01-01 10:00+05:30','Fixture request','${admin}')`);
    const verify = `select public.admin_review_manual_customer_collection(
      'd17d0000-0000-4000-8000-000000000011','${collection}','verified',null,null,
      'Fixture bank review',true,false,'${admin}');`;
    const first = concurrent(
      `begin; set local role service_role; ${verify} select pg_sleep(2); commit;`,
      "task17b-verify-first",
    );
    await waitFor("task17b-verify-first", "wait_event='PgSleep'");
    const revoke = concurrent(
      `begin; set local role service_role;
      select public.admin_change_financial_approval(
        'd17d0000-0000-4000-8000-000000000098','revoke',1,null,null,null,
        'Synthetic revocation review','${admin}');
      rollback;`,
      "task17b-revoke-waits",
    );
    await waitFor("task17b-revoke-waits", "wait_event_type='Lock'");
    const retry = concurrent(
      `begin; set local role service_role; ${verify} commit;`,
      "task17b-verify-retry",
    );
    await waitFor("task17b-verify-retry", "wait_event_type='Lock'");
    const [verified, retried, revoked] = await Promise.all([first, retry, revoke]);
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(retried.status, 0, retried.stderr);
    assert.equal(revoked.status, 0, revoked.stderr);
    assert.equal(
      query(`select count(*) from public.manual_customer_collection_events
      where collection_id='${collection}' and event_type='verified'`),
      "1",
    );

    const refund = (
      request,
      reference,
    ) => `select public.admin_review_manual_customer_collection(
      '${request}','${collection}','refund',7000,'${reference}',
      'Fixture bank review',true,true,'${admin}');`;
    const one = concurrent(
      `begin; set local role service_role;
      ${refund("d17d0000-0000-4000-8000-000000000012", "RACE-REFUND-1")}
      select pg_sleep(2); commit;`,
      "task17b-refund-first",
    );
    await waitFor("task17b-refund-first", "wait_event='PgSleep'");
    const two = concurrent(
      `begin; set local role service_role;
      ${refund("d17d0000-0000-4000-8000-000000000013", "RACE-REFUND-2")}
      commit;`,
      "task17b-refund-second",
    );
    await waitFor("task17b-refund-second", "wait_event_type='Lock'");
    const [winner, loser] = await Promise.all([one, two]);
    assert.equal(winner.status, 0, winner.stderr);
    assert.notEqual(loser.status, 0);
    assert.match(loser.stderr, /exceeds the remaining collection/);
    assert.equal(
      query(`select sum(amount_paise) from public.manual_customer_collection_events
      where collection_id='${collection}' and event_type='refund'`),
      "7000",
    );
    assert.equal(
      query(`select count(*) from public.occurrence_earnings_ledger
      where occurrence_id in (select id from public.booking_occurrences where booking_id='${booking}')`),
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
          or not exists (select 1 from public.financial_approval_events where request_id='d17d0000-0000-4000-8000-000000000099' and actor_id='${admin}')
        then raise exception 'Synthetic approval changed; refusing fixture cleanup'; end if;
      end $$;
      update public.financial_approval_control set status='NOT_APPROVED', effective_at=null, revision=0
        where id and status='APPROVED' and revision=1 and exists (
          select 1 from public.financial_approval_events where request_id='d17d0000-0000-4000-8000-000000000099' and actor_id='${admin}');
      delete from public.financial_approval_events where actor_id='${admin}';
      delete from public.manual_customer_collection_events
        where collection_id in (select id from public.manual_customer_collections where booking_id='${booking}');
      delete from public.manual_customer_collections where booking_id='${booking}';
      delete from public.customer_bookings where id='${booking}';
      delete from public.customer_addresses where id='${address}';
      delete from public.cook_profiles where id='${cook}';
      delete from public.customer_profiles where user_id='${customer}';
      delete from auth.users where id in ('${customer}','${cook}','${admin}');
      commit;
    `);
  }
});
