import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const container = process.env.RASOIGO_WORKFORCE_TEST_CONTAINER;
const session = process.env.RASOIGO_WORKFORCE_TEST_SESSION;
assert.ok(
  container?.startsWith("rasoigo_phase2_sql_") && session,
  "Specify a private Phase 2 test container and its session label.",
);
const inspect = spawnSync("docker", ["inspect", container], {
  encoding: "utf8",
});
assert.equal(inspect.status, 0, inspect.stderr);
const [details] = JSON.parse(inspect.stdout);
assert.equal(details.Config.Labels["rasoigo.phase2.session"], session);
assert.equal(
  details.HostConfig.NetworkMode,
  "none",
  "Never run this test against development or a reachable database.",
);

const args = [
  "exec",
  "-i",
  container,
  "psql",
  "-X",
  "-qAt",
  "-U",
  "supabase_admin",
  "-d",
  "postgres",
  "-v",
  "ON_ERROR_STOP=1",
];
function query(sql) {
  const result = spawnSync("docker", args, {
    input: sql,
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
assert.equal(query("select current_setting('cron.launch_active_jobs')"), "off");

const ids = Object.fromEntries(
  [
    "customer",
    "cook",
    "original",
    "admin",
    "area",
    "address",
    "booking",
    "first",
    "second",
  ].map((key) => [key, randomUUID()]),
);
const firstDate = query(
  "select (statement_timestamp() at time zone 'Asia/Kolkata')::date+21",
);
const secondDate = query(`select date '${firstDate}'+1`);
assert.match(firstDate, /^\d{4}-\d{2}-\d{2}$/);
assert.match(secondDate, /^\d{4}-\d{2}-\d{2}$/);
const postalCode = "545551";

query(`
begin;
insert into auth.users(id,email,raw_user_meta_data) values
 ('${ids.customer}','${ids.customer}@example.test','{"account_type":"customer","full_name":"Concurrency fixture"}'),
 ('${ids.cook}','${ids.cook}@example.test','{}'),
 ('${ids.original}','${ids.original}@example.test','{}'),
 ('${ids.admin}','${ids.admin}@example.test','{}');
insert into service_areas(id,name,city,state,postal_codes,is_active)
 values('${ids.area}','Concurrency fixture','Pune','Maharashtra',array['${postalCode}'],true);
insert into customer_addresses(id,user_id,label,address_line_1,city,state,postal_code,service_area_id)
 values('${ids.address}','${ids.customer}','Fixture','Concurrency fixture','Pune','Maharashtra','${postalCode}','${ids.area}');
insert into cook_profiles(id,display_name,supported_cuisines,service_postal_codes,available_weekdays,
 available_from,available_to,evening_available_from,evening_available_to,is_active)
select id,'Concurrency cook',array['North Indian'],array['${postalCode}'],array[1,2,3,4,5,6,7]::smallint[],
 '08:00','12:00','16:00','20:00',true from auth.users where id in ('${ids.cook}','${ids.original}');
insert into cook_profiles(display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,available_weekdays,
 available_from,available_to,is_active)
select 'Concurrency readiness fixture',array['North Indian'],n<=3,array['${postalCode}'],
 array[1,2,3,4,5,6,7]::smallint[],'08:00','12:00',true from generate_series(1,10)n;
insert into cook_service_areas(cook_id,service_area_id) values('${ids.cook}','${ids.area}');
update cook_profiles set primary_service_area_id='${ids.area}' where id='${ids.cook}';
insert into cook_documents(cook_id,kind,object_path,status)
select '${ids.cook}',kind,'concurrency/'||'${ids.cook}'||'/'||kind,'approved' from unnest(array['identity','address','police','photo'])kind;
insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,recurrence_frequency,
 subscription_start_date,weekdays,start_time,end_time,assignment_mode)
values('${ids.booking}','${ids.customer}','${ids.address}','${ids.original}','Concurrency cook','recurring','weekly',
 '${firstDate}',array[1,2,3,4,5,6,7]::smallint[],'09:00','10:00','choose');
select set_config('request.jwt.claim.sub','${ids.admin}',true);
select set_config('rasoigo.occurrence_event_reason','Concurrency fixture',true);
insert into booking_occurrences(id,booking_id,service_date,start_time,end_time,status)
values('${ids.first}','${ids.booking}','${firstDate}','09:00','10:00','planned'),
 ('${ids.second}','${ids.booking}','${secondDate}','09:00','10:00','planned');
commit;
`);

function dayOff(date) {
  return `select public.save_cook_availability_override('${ids.cook}','${ids.admin}',null,
    jsonb_build_object('valid_from',date '${date}','valid_until',date '${date}',
      'weekday',extract(isodow from date '${date}'),'is_day_off',true));`;
}
function assign(occurrence, date) {
  return `select public.assign_booking_occurrence('${ids.booking}','${occurrence}',date '${date}',
    '${ids.cook}','${ids.admin}','Phase 2 serialization test');`;
}

async function holdTransaction(sql) {
  const process = spawn("docker", args, { timeout: 15000 });
  let stderr = "";
  process.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const finished = new Promise((resolve) => {
    process.once("error", (error) =>
      resolve({ code: -1, stderr: error.message }),
    );
    process.once("close", (code) => resolve({ code, stderr }));
  });
  const ready = new Promise((resolve, reject) => {
    const lines = createInterface({ input: process.stdout });
    lines.on("line", (line) => {
      const marker = /^WORKFORCE_LOCK_HELD:(\d+)$/.exec(line);
      if (marker) resolve(Number(marker[1]));
    });
    process.once("close", (code) => {
      if (code !== 0) reject(new Error(stderr));
    });
    process.once("error", reject);
  });
  process.stdin
    .write(`begin; set local lock_timeout='10s'; set local idle_in_transaction_session_timeout='12s'; ${sql}
    select 'WORKFORCE_LOCK_HELD:'||pg_backend_pid();\n`);
  const backendPid = await ready;
  return {
    backendPid,
    async commit() {
      process.stdin.end("commit;\n");
      const result = await finished;
      assert.equal(result.code, 0, result.stderr);
    },
    async rollback() {
      if (!process.stdin.writableEnded) process.stdin.end("rollback;\n");
      await finished;
    },
  };
}

function competingQuery(sql, application) {
  const process = spawn("docker", args, { timeout: 15000 });
  let stdout = "",
    stderr = "";
  process.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  process.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const finished = new Promise((resolve, reject) => {
    process.once("error", reject);
    process.once("close", (code) =>
      resolve({ code, stdout: stdout.trim(), stderr }),
    );
  });
  process.stdin.end(
    `set application_name='${application}'; set lock_timeout='10s'; ${sql}`,
  );
  return finished;
}

async function waitForLock(application, blockerPid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (
      query(`select exists(select 1 from pg_stat_activity where application_name='${application}'
      and ${blockerPid}=any(pg_blocking_pids(pid)))`) === "t"
    )
      return;
    await delay(25);
  }
  throw new Error(
    "The competing request did not wait for the authoritative cook lock.",
  );
}

const heldAvailability = await holdTransaction(dayOff(firstDate));
const assignmentApplication = `workforce-assignment-${ids.first}`;
const pendingAssignment = competingQuery(
  assign(ids.first, firstDate),
  assignmentApplication,
);
try {
  await waitForLock(assignmentApplication, heldAvailability.backendPid);
  await heldAvailability.commit();
  const rejectedAssignment = await pendingAssignment;
  assert.notEqual(rejectedAssignment.code, 0);
  assert.match(
    rejectedAssignment.stderr,
    /selected cook is not eligible or available/,
  );
} finally {
  await heldAvailability.rollback();
}
assert.equal(
  query(
    `select status||':'||(assigned_cook_id is null)::text from booking_occurrences where id='${ids.first}'`,
  ),
  "planned:true",
);
console.log("PASS: committed dated day off prevents a concurrent assignment.");

const heldAssignment = await holdTransaction(assign(ids.second, secondDate));
const availabilityApplication = `workforce-availability-${ids.second}`;
const pendingAvailability = competingQuery(
  dayOff(secondDate),
  availabilityApplication,
);
try {
  await waitForLock(availabilityApplication, heldAssignment.backendPid);
  await heldAssignment.commit();
  const result = await pendingAvailability;
  assert.equal(result.code, 0, result.stderr);
  const rejectedAvailability = JSON.parse(result.stdout);
  assert.equal(rejectedAvailability.saved, false);
  assert.ok(
    rejectedAvailability.conflicts.some(
      (conflict) => conflict.occurrence_id === ids.second,
    ),
  );
} finally {
  await heldAssignment.rollback();
}
assert.equal(
  query(
    `select status||':'||assigned_cook_id::text from booking_occurrences where id='${ids.second}'`,
  ),
  `scheduled:${ids.cook}`,
);
assert.equal(
  query(
    `select count(*) from cook_availability_change_events where cook_id='${ids.cook}' and outcome='rejected'`,
  ),
  "1",
);
console.log(
  "PASS: committed assignment rejects a concurrent day off, preserves the visit and persists rejection audit.",
);
console.log(
  "Fixtures exist only in the labelled private container; remove that test container after validation.",
);
