import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const container = "supabase_db_rasoigo_frontend_disposable_60f7";
const fixtures = [];
function args(sql, name) {
  return [
    "exec",
    "-i",
    "-e",
    `PGAPPNAME=${name}`,
    container,
    "psql",
    "-X",
    "-qAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "supabase_admin",
    "-d",
    "postgres",
    "-c",
    sql,
  ];
}
function query(sql) {
  const result = spawnSync("docker", args(sql, "test-expiry-check"), {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function concurrent(sql, name) {
  const child = spawn("docker", args(sql, name));
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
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
  throw new Error(`Concurrent fixture ${name} did not reach its barrier`);
}
function fixture(expired) {
  const [customer, cook, address, booking] = Array.from({ length: 4 }, () =>
    randomUUID(),
  );
  const suffix = booking.replaceAll("-", "");
  const order = `order_${suffix}`;
  const payment = `pay_${suffix}`;
  query(`begin;
    insert into auth.users (id,email,raw_user_meta_data) values
      ('${customer}','expiry-customer-${suffix}@example.test','{"account_type":"customer","full_name":"Fixture"}'),
      ('${cook}','expiry-cook-${suffix}@example.test','{}');
    insert into public.cook_profiles
      (id,display_name,supported_cuisines,service_postal_codes,available_weekdays,available_from,available_to,is_active)
    values ('${cook}','Fixture',array['North Indian'],array['411001'],
      array[1,2,3,4,5,6,7]::smallint[],'00:00','23:59',true);
    insert into public.customer_addresses (id,user_id,label,address_line_1,city,state,postal_code)
    values ('${address}','${customer}','Home','Fixture street','Pune','Maharashtra','411001');
    insert into public.customer_bookings
      (id,customer_id,address_id,cook_id,cook_name,party_size,schedule_type,service_date,start_time,end_time,assignment_mode)
    values ('${booking}','${customer}','${address}','${cook}','Fixture',2,'one_time',current_date+1,'09:00','10:00','choose');
    insert into public.booking_quotes
      (booking_id,customer_id,request_id,request_details,currency,frequency,selected_items,service_duration_minutes,
       pricing_key,pricing_updated_at,base_price,per_visit_price,visit_count,total)
    values ('${booking}','${customer}',gen_random_uuid(),'{}','INR','one_time',
      '[{"kind":"dish","quantity":1}]',60,'fixture',clock_timestamp(),200,200,1,200);
    insert into public.razorpay_test_orders
      (booking_id,customer_id,amount_paise,currency,key_id,receipt,status,provider_order_id)
    values ('${booking}','${customer}',20000,'INR','rzp_test_Fixture','rg_${suffix}','created','${order}');
    insert into public.razorpay_test_booking_holds (booking_id,customer_id,created_at,expires_at)
    select '${booking}','${customer}',t, t + interval '2 minutes'
      from (select clock_timestamp() - interval '${expired ? 121 : 116} seconds' as t) fixture;
    commit;`);
  const result = {
    booking,
    customer,
    cook,
    address,
    verify: `select public.record_razorpay_test_verified_payment(
      '${booking}','${customer}','${order}','${payment}','rzp_test_Fixture',20000,'INR');`,
    expire: `select status from public.get_razorpay_test_payment_hold('${booking}','${customer}');`,
  };
  fixtures.push(result);
  return result;
}

test("Test Mode capture and two-minute expiry serialize on the same booking", async (t) => {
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
  assert.equal(
    query("select enabled from public.razorpay_test_hold_policy"),
    "f",
  );
  assert.equal(
    query(
      "select status || ':' || revision from public.financial_approval_control",
    ),
    "NOT_APPROVED:0",
  );
  t.after(() => {
    for (const f of fixtures) {
      query(`begin;
        set local session_replication_role = replica;
        delete from public.razorpay_test_payment_reviews where booking_id='${f.booking}';
        delete from public.razorpay_test_verified_payments where booking_id='${f.booking}';
        delete from public.razorpay_test_orders where booking_id='${f.booking}';
        delete from public.razorpay_test_hold_events where booking_id='${f.booking}';
        delete from public.booking_parent_change_events where booking_id='${f.booking}';
        delete from public.razorpay_test_booking_holds where booking_id='${f.booking}';
        delete from public.booking_quotes where booking_id='${f.booking}';
        delete from public.customer_bookings where id='${f.booking}';
        delete from public.customer_addresses where id='${f.address}';
        delete from public.cook_profiles where id='${f.cook}';
        delete from public.customer_profiles where user_id='${f.customer}';
        delete from auth.users where id in ('${f.customer}','${f.cook}');
        commit;`);
    }
  });

  await t.test(
    "capture recorded before the deadline retains the reservation across concurrent expiry",
    async () => {
      const f = fixture(false);
      const capture = concurrent(
        `begin; set local role service_role; ${f.verify} select pg_sleep(6); commit;`,
        "expiry-race-capture",
      );
      await waitFor("expiry-race-capture", "wait_event='PgSleep'");
      const expiry = concurrent(
        `begin; set local role service_role; ${f.expire} commit;`,
        "expiry-race-waiter",
      );
      await waitFor("expiry-race-waiter", "wait_event_type='Lock'");
      await delay(4200);
      const started = Date.now();
      assert.equal(
        query(
          "set role service_role; select public.run_razorpay_test_booking_expiry()",
        ),
        "0",
      );
      assert.ok(
        Date.now() - started < 1500,
        "scheduler skips locked booking instead of blocking other expiries",
      );
      const [paid, expired] = await Promise.all([capture, expiry]);
      assert.equal(paid.status, 0, paid.stderr);
      assert.equal(expired.status, 0, expired.stderr);
      assert.match(paid.stdout, /verified/);
      assert.equal(expired.stdout.trim(), "paid");
      assert.equal(
        query(`select b.status || ':' || h.status from public.customer_bookings b
      join public.razorpay_test_booking_holds h on h.booking_id=b.id where b.id='${f.booking}'`),
        "confirmed:paid",
      );
    },
  );

  await t.test(
    "expiry recorded first makes a concurrent late capture review-only",
    async () => {
      const f = fixture(true);
      const expiry = concurrent(
        `begin; set local role service_role; ${f.expire} select pg_sleep(2); commit;`,
        "expiry-race-release",
      );
      await waitFor("expiry-race-release", "wait_event='PgSleep'");
      const capture = concurrent(
        `begin; set local role service_role; ${f.verify} commit;`,
        "expiry-race-late",
      );
      await waitFor("expiry-race-late", "wait_event_type='Lock'");
      const [expired, paid] = await Promise.all([expiry, capture]);
      assert.equal(expired.status, 0, expired.stderr);
      assert.equal(paid.status, 0, paid.stderr);
      assert.match(expired.stdout, /expired/);
      assert.equal(paid.stdout.trim(), "review_required");
      assert.equal(
        query(`select b.status || ':' || h.status from public.customer_bookings b
      join public.razorpay_test_booking_holds h on h.booking_id=b.id where b.id='${f.booking}'`),
        "cancelled:expired",
      );
      assert.equal(
        query(
          `select reason from public.razorpay_test_payment_reviews where booking_id='${f.booking}'`,
        ),
        "cancelled_booking",
      );
    },
  );
  assert.equal(
    query(
      "select status || ':' || revision from public.financial_approval_control",
    ),
    "NOT_APPROVED:0",
  );
});
