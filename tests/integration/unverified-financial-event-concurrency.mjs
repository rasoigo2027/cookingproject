import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const container = "supabase_db_rasoigo_frontend_disposable_60f7";
const customer = "d17b0000-0000-4000-8000-000000000001";
const cook = "d17b0000-0000-4000-8000-000000000002";
const address = "d17b0000-0000-4000-8000-000000000003";
const booking = "d17b0000-0000-4000-8000-000000000004";

function args(sql, name) {
  return [
    "exec", "-i", "-e", `PGAPPNAME=${name}`, container,
    "psql", "-X", "-U", "supabase_admin", "-d", "postgres",
    "-At", "-v", "ON_ERROR_STOP=1", "-c", sql,
  ];
}

function query(sql) {
  const result = spawnSync("docker", args(sql, "task17a-query"), { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function concurrent(sql, name) {
  const child = spawn("docker", args(sql, name));
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdout.resume();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stderr }));
  });
}

async function waitFor(name, condition) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (query(`select exists(select 1 from pg_stat_activity where application_name='${name}' and ${condition})`) === "t") return;
    await delay(50);
  }
  throw new Error(`Fixture session ${name} did not reach the expected state`);
}

test("duplicate unverified fixture events serialize without becoming collection", async () => {
  const identity = spawnSync("docker", [
    "inspect", container, "--format", '{{index .Config.Labels "com.supabase.cli.project"}}',
  ], { encoding: "utf8" });
  assert.equal(identity.status, 0);
  assert.equal(identity.stdout.trim(), "rasoigo_frontend_disposable_60f7");
  assert.equal(query(`select count(*) from auth.users where id in ('${customer}','${cook}')`), "0");
  assert.equal(query(`select count(*) from public.customer_bookings where id='${booking}'`), "0");
  assert.equal(query("select count(*) from public.customer_financial_event_claims where provider='task17a-fixture'"), "0");
  let inserted = false;
  try {
    query(`
      begin;
      insert into auth.users (id,email,raw_user_meta_data) values
        ('${customer}','task17a-race-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
        ('${cook}','task17a-race-cook@example.test','{}');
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
    const insert = `insert into public.customer_financial_event_claims
      (booking_id,customer_id,provider,provider_account_reference,provider_event_id,
       provider_transaction_id,event_type,claimed_status,amount_paise,currency)
      values ('${booking}','${customer}','task17a-fixture','fixture-account','fixture-event',
        'fixture-transaction','collection','succeeded',10000,'INR');`;
    const first = concurrent(`begin; ${insert} select pg_sleep(2); commit;`, "task17a-event-first");
    await waitFor("task17a-event-first", "wait_event='PgSleep'");
    const second = concurrent(`begin; ${insert} commit;`, "task17a-event-second");
    await waitFor("task17a-event-second", "wait_event_type='Lock'");
    const [winner, loser] = await Promise.all([first, second]);
    assert.equal(winner.status, 0, winner.stderr);
    assert.notEqual(loser.status, 0);
    assert.match(loser.stderr, /duplicate key/);
    assert.equal(query(`select count(*) from public.customer_financial_event_claims
      where booking_id='${booking}' and verification_status='unverified'`), "1");
    assert.equal(query(`select count(*) from public.occurrence_earnings_ledger
      where occurrence_id in (select id from public.booking_occurrences where booking_id='${booking}')`), "0");
  } finally {
    if (inserted) query(`
      begin;
      set local session_replication_role = replica;
      delete from public.customer_financial_event_claims
        where booking_id='${booking}' and provider='task17a-fixture';
      delete from public.customer_bookings where id='${booking}';
      delete from public.customer_addresses where id='${address}';
      delete from public.cook_profiles where id='${cook}';
      delete from public.customer_profiles where user_id='${customer}';
      delete from auth.users where id in ('${customer}','${cook}');
      commit;
    `);
  }
});
