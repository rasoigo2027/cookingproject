import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const container = process.env.RASOIGO_LEAVE_TEST_CONTAINER;
const session = process.env.RASOIGO_LEAVE_TEST_SESSION;
assert.ok(container?.startsWith("rasoigo_phase3_sql_") && session);
const inspect = spawnSync("docker", ["inspect", container], {
  encoding: "utf8",
});
assert.equal(inspect.status, 0, inspect.stderr);
const [details] = JSON.parse(inspect.stdout);
assert.equal(details.Config.Labels["rasoigo.phase3.session"], session);
assert.equal(details.HostConfig.NetworkMode, "none");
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
    timeout: 30000,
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
const date = query(
  "select (date_trunc('month',(now() at time zone 'Asia/Kolkata')::date)+interval '2 months')::date",
);
query(`
begin;
insert into auth.users(id,email,raw_user_meta_data) values
('${ids.customer}','${ids.customer}@example.test','{"account_type":"customer","full_name":"Fixture"}'),
('${ids.cook}','${ids.cook}@example.test','{}'),('${ids.original}','${ids.original}@example.test','{}'),
('${ids.admin}','${ids.admin}@example.test','{}');
insert into service_areas(id,name,city,state,postal_codes,is_active)
values('${ids.area}','Leave race ${ids.area}','Pune','Maharashtra',array['535353'],true);
insert into customer_addresses(id,user_id,label,address_line_1,city,state,postal_code,service_area_id)
values('${ids.address}','${ids.customer}','Fixture','Fixture','Pune','Maharashtra','535353','${ids.area}');
insert into cook_profiles(id,display_name,supported_cuisines,service_postal_codes,available_weekdays,
available_from,available_to,evening_available_from,evening_available_to,is_active)
select id,'Leave race cook',array['North Indian'],array['535353'],array[1,2,3,4,5,6,7]::smallint[],
'08:00','12:00','16:00','20:00',true from auth.users where id in ('${ids.cook}','${ids.original}');
insert into cook_profiles(display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,available_weekdays,available_from,available_to,is_active)
select 'Readiness fixture',array['North Indian'],n<=3,array['535353'],array[1,2,3,4,5,6,7]::smallint[],
'08:00','12:00',true from generate_series(1,10)n;
insert into cook_service_areas(cook_id,service_area_id) values('${ids.cook}','${ids.area}');
update cook_profiles set primary_service_area_id='${ids.area}' where id='${ids.cook}';
insert into cook_documents(cook_id,kind,object_path,status)
select '${ids.cook}',kind,'leave-race/'||'${ids.cook}'||'/'||kind,'approved' from unnest(array['identity','address','police','photo'])kind;
insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,subscription_start_date,weekdays,start_time,end_time,assignment_mode)
values('${ids.booking}','${ids.customer}','${ids.address}','${ids.original}','Fixture','recurring','${date}',array[1,2,3,4,5,6,7]::smallint[],'09:00','10:00','choose');
select set_config('request.jwt.claim.sub','${ids.admin}',true);
select set_config('rasoigo.occurrence_event_reason','Leave concurrency fixture',true);
insert into booking_occurrences(id,booking_id,service_date,start_time,end_time,status) values
('${ids.first}','${ids.booking}','${date}','09:00','10:00','planned'),
('${ids.second}','${ids.booking}',date '${date}'+1,'09:00','10:00','planned');
commit;
`);
function submit(offset) {
  return query(`select set_config('request.jwt.claim.sub','${ids.cook}',false);
    select submit_cook_leave_range(date '${date}'+${offset},date '${date}'+${offset},null,null,true,null);`)
    .split("\n")
    .at(-1);
}
function approve(id) {
  return `select decide_cook_leave('${id}','${ids.admin}','approved',null);`;
}
function assign(id, offset) {
  return `select assign_booking_occurrence('${ids.booking}','${id}',date '${date}'+${offset},'${ids.cook}','${ids.admin}','Leave race');`;
}
function start(sql, application, hold = false) {
  const child = spawn("docker", args, { timeout: 20000 });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      resolve({ code, stdout: stdout.trim(), stderr }),
    );
  });
  const ready = hold
    ? new Promise((resolve, reject) => {
        createInterface({ input: child.stdout }).on("line", (line) => {
          const match = /^LEAVE_LOCK_HELD:(\d+)$/.exec(line);
          if (match) resolve(Number(match[1]));
        });
        child.once("error", reject);
        child.once("close", () =>
          reject(new Error(stderr || "Holder exited before acquiring lock")),
        );
      })
    : null;
  const input = `set application_name='${application}'; set lock_timeout='12s';
    ${hold ? "begin;set local idle_in_transaction_session_timeout='15s';" : ""}${sql}
    ${hold ? "select 'LEAVE_LOCK_HELD:'||pg_backend_pid();\n" : ""}`;
  if (hold) child.stdin.write(input);
  else child.stdin.end(input);
  return { child, done, ready };
}
async function race(holderSql, competitorSql, verify) {
  const application = "leave-race-" + randomUUID();
  const holder = start(holderSql, application + "-holder", true);
  try {
    const pid = await holder.ready;
    const competitor = start(competitorSql, application);
    const deadline = Date.now() + 7000;
    let blocked = false;
    while (Date.now() < deadline) {
      blocked =
        query(
          `select exists(select 1 from pg_stat_activity where application_name='${application}' and ${pid}=any(pg_blocking_pids(pid)))`,
        ) === "t";
      if (blocked) break;
      await delay(25);
    }
    assert.ok(
      blocked,
      "The competitor must wait for the exact authoritative cook-lock holder",
    );
    holder.child.stdin.end("commit;\n");
    const finished = await holder.done;
    assert.equal(finished.code, 0, finished.stderr);
    await verify(await competitor.done);
  } finally {
    if (!holder.child.stdin.writableEnded)
      holder.child.stdin.end("rollback;\n");
    await holder.done;
  }
}
const firstLeave = submit(0),
  secondLeave = submit(1);
await race(approve(firstLeave), assign(ids.first, 0), async (result) => {
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /selected cook is not eligible or available/);
  assert.equal(
    query(`select status from booking_occurrences where id='${ids.first}'`),
    "planned",
  );
});
console.log(
  "PASS: committed approved leave blocks waiting occurrence allocation.",
);
await race(assign(ids.second, 1), approve(secondLeave), async (result) => {
  assert.equal(result.code, 0, result.stderr);
  const response = JSON.parse(result.stdout);
  assert.equal(response.saved, false);
  assert.ok(
    response.preview.conflicts.some((c) => c.occurrence_id === ids.second),
  );
  assert.equal(
    query(
      `select count(*) from cook_leave_audit where leave_id='${secondLeave}' and action='approval_blocked'`,
    ),
    "1",
  );
});
console.log(
  "PASS: committed allocation blocks waiting leave approval and persists conflict audit.",
);
const thirdLeave = submit(2),
  fourthLeave = submit(3);
await race(approve(thirdLeave), approve(fourthLeave), async (result) => {
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).saved, true);
  assert.equal(
    query(
      `select sum(paid_days) from cook_leave_requests where cook_id='${ids.cook}' and status='approved'`,
    ),
    "2",
  );
  assert.equal(
    query(
      `select unpaid_days from cook_leave_requests where id='${fourthLeave}'`,
    ),
    "1",
  );
});
console.log(
  "PASS: concurrent approvals recheck the monthly paid balance and classify excess as unpaid.",
);
const fifthLeave = submit(4);
await race(
  `select set_config('request.jwt.claim.sub','${ids.cook}',true);select cancel_cook_leave('${fifthLeave}',null);`,
  approve(fifthLeave),
  async (result) => {
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Leave request cannot be reviewed/);
    assert.equal(
      query(`select status from cook_leave_requests where id='${fifthLeave}'`),
      "cancelled",
    );
  },
);
console.log(
  "PASS: committed pending cancellation prevents a waiting approval from reviving leave.",
);
const duplicateSql = `select set_config('request.jwt.claim.sub','${ids.cook}',false);
 select submit_cook_leave_range(date '${date}'+5,date '${date}'+5,null,null,true,null);`;
await race(duplicateSql, duplicateSql, async (result) => {
  assert.notEqual(result.code, 0);
  assert.match(
    result.stderr,
    /overlaps an existing pending or approved request/,
  );
  assert.equal(
    query(
      `select count(*) from cook_leave_requests where cook_id='${ids.cook}' and leave_date=date '${date}'+5`,
    ),
    "1",
  );
});
console.log(
  "PASS: concurrent duplicate submissions serialize and only one request is saved.",
);
await race(
  `select set_config('request.jwt.claim.role','service_role',true);
 select cancel_cook_leave('${firstLeave}','${ids.admin}');`,
  assign(ids.first, 0),
  async (result) => {
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      query(
        `select assigned_cook_id from booking_occurrences where id='${ids.first}'`,
      ),
      ids.cook,
    );
  },
);
console.log(
  "PASS: authorized cancellation restores capacity before a waiting assignment rechecks eligibility.",
);
