import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const container = "supabase_db_rasoigo_frontend_disposable_60f7";
const customer = "d18b0000-0000-4000-8000-000000000001";
const admin = "d18b0000-0000-4000-8000-000000000002";
const cook = "d18b0000-0000-4000-8000-000000000005";
const address = "d18b0000-0000-4000-8000-000000000003";
const booking = "d18b0000-0000-4000-8000-000000000004";
const request = "d18b0000-0000-4000-8000-000000000010";
const verification = "d18b0000-0000-4000-8000-000000000011";

function args(sql, name) {
  return [
    "exec", "-i", "-e", `PGAPPNAME=${name}`, container, "psql", "-X",
    "-U", "supabase_admin", "-d", "postgres", "-At", "-v", "ON_ERROR_STOP=1",
    "-c", sql,
  ];
}

function query(sql) {
  const result = spawnSync("docker", args(sql, "financial-gate-check"), { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").at(-1);
}

function concurrent(sql, name) {
  const child = spawn("docker", args(sql, name));
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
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

test("blocked verification serializes with a rolled-back approval change", async () => {
  const identity = spawnSync("docker", [
    "inspect", container, "--format", '{{index .Config.Labels "com.supabase.cli.project"}}',
  ], { encoding: "utf8" });
  assert.equal(identity.status, 0);
  assert.equal(identity.stdout.trim(), "rasoigo_frontend_disposable_60f7");
  assert.equal(query("select status || ':' || revision from public.financial_approval_control"), "NOT_APPROVED:0");
  assert.equal(query(`select count(*) from auth.users where id in ('${customer}','${admin}','${cook}')`), "0");
  let inserted = false;
  try {
    query(`
      begin;
      insert into auth.users (id,email,raw_user_meta_data) values
        ('${customer}','gate-race-customer@example.test','{"account_type":"customer","full_name":"Fixture"}'),
        ('${admin}','gate-race-admin@example.test','{}'),
        ('${cook}','gate-race-cook@example.test','{}');
      insert into public.cook_profiles
        (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
      values ('${cook}','Fixture Cook',array['North Indian'],array['411001'],
        array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
      insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
      values ('${address}','${customer}','Home','Fixture street','Pune','Maharashtra','411001');
      insert into public.customer_bookings
        (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,subscription_start_date,
         weekdays,start_time,end_time,assignment_mode)
      values ('${booking}','${customer}','${address}','${cook}','Fixture',2,'recurring',
        current_date - 1,array[1,2,3,4,5,6,7]::smallint[],'09:00','10:00','auto');
      commit;
    `);
    inserted = true;
    const collection = query(`set role service_role; select public.admin_record_manual_customer_collection(
      '${request}','${booking}',10000,'upi','SYNTHETIC-GATE-RACE',
      '2020-01-01 10:00+05:30','Synthetic receipt','${admin}')`);
    const simulatedApproval = concurrent(`
      begin; set local role service_role;
      select public.admin_change_financial_approval(
        'd18b0000-0000-4000-8000-000000000012','approve',0,'2020-01-01 00:00+00',
        'Synthetic approver','Rollback-only evidence','Synthetic approval for rollback','${admin}');
      select pg_sleep(2); rollback;
    `, "financial-gate-approval");
    await waitFor("financial-gate-approval", "wait_event='PgSleep'");
    const blocked = concurrent(`
      begin; set local role service_role;
      select public.admin_review_manual_customer_collection(
        '${verification}','${collection}','verified',null,null,'Synthetic bank review',true,false,'${admin}');
      commit;
    `, "financial-gate-verification");
    await waitFor("financial-gate-verification", "wait_event_type='Lock'");
    const [approvalResult, verificationResult] = await Promise.all([simulatedApproval, blocked]);
    assert.equal(approvalResult.status, 0, approvalResult.stderr);
    assert.equal(verificationResult.status, 0, verificationResult.stderr);
    assert.match(verificationResult.stdout, /approval_required/);
    assert.equal(query(`select count(*) from public.manual_customer_collection_events where collection_id='${collection}'`), "0");
    assert.equal(query(`select count(*) from public.financial_approval_events where actor_id='${admin}' and event_type='collection_verification_blocked'`), "1");
    assert.equal(query("select status || ':' || revision from public.financial_approval_control"), "NOT_APPROVED:0");

    const approve = (id) => `select public.admin_change_financial_approval(
      '${id}','approve',0,'2020-01-01 00:00+00','Synthetic approver',
      'Rollback-only evidence','Synthetic approval for rollback','${admin}');`;
    const firstApproval = concurrent(
      `begin; set local role service_role; ${approve("d18b0000-0000-4000-8000-000000000013")} select pg_sleep(2); rollback;`,
      "financial-gate-approver-first",
    );
    await waitFor("financial-gate-approver-first", "wait_event='PgSleep'");
    const secondApproval = concurrent(
      `begin; set local role service_role; ${approve("d18b0000-0000-4000-8000-000000000014")} rollback;`,
      "financial-gate-approver-second",
    );
    await waitFor("financial-gate-approver-second", "wait_event_type='Lock'");
    const [firstResult, secondResult] = await Promise.all([firstApproval, secondApproval]);
    assert.equal(firstResult.status, 0, firstResult.stderr);
    assert.equal(secondResult.status, 0, secondResult.stderr);
    assert.equal(query("select status || ':' || revision from public.financial_approval_control"), "NOT_APPROVED:0");
  } finally {
    if (inserted) {
      query(`
        begin;
        set local session_replication_role = replica;
        delete from public.financial_approval_events where actor_id='${admin}';
        delete from public.manual_customer_collection_events
          where collection_id in (select id from public.manual_customer_collections where booking_id='${booking}');
        delete from public.manual_customer_collections where booking_id='${booking}';
        delete from public.customer_bookings where id='${booking}';
        delete from public.customer_addresses where id='${address}';
        delete from public.cook_profiles where id='${cook}';
        delete from public.customer_profiles where user_id='${customer}';
        delete from auth.users where id in ('${customer}','${admin}','${cook}');
        commit;
      `);
    }
  }
});
