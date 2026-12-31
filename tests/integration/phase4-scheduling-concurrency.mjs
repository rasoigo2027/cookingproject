import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const container = process.env.RASOIGO_SCHEDULING_TEST_CONTAINER;
const session = process.env.RASOIGO_SCHEDULING_TEST_SESSION;
assert.match(container ?? "", /^rasoigo_phase4_sql_[a-zA-Z0-9_]+$/);
assert.ok(session);
const inspection = spawnSync("docker", ["inspect", container], {
  encoding: "utf8",
});
assert.equal(inspection.status, 0, inspection.stderr);
const [details] = JSON.parse(inspection.stdout);
assert.equal(details.Config.Labels["rasoigo.phase4.session"], session);
assert.equal(details.HostConfig.NetworkMode, "none");
assert.deepEqual(details.HostConfig.PortBindings, {});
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
assert.equal(
  query("select current_setting('rasoigo.disposable_test',true)"),
  "phase4-occurrences",
);
assert.equal(query("select current_setting('cron.launch_active_jobs')"), "off");
const ids = Object.fromEntries(
  [
    "customer",
    "admin",
    "original",
    "a",
    "b",
    "c",
    "area",
    "address",
    "materialized",
    "request",
    "subcategory",
    "dish",
  ].map((key) => [key, randomUUID()]),
);
const date = query("select (now() at time zone 'Asia/Kolkata')::date+10");
const day = (offset) => `date '${date}'+${offset === 0 ? 17 : offset}`;
query(`
begin;
insert into auth.users(id,email,raw_user_meta_data) values
('${ids.customer}','${ids.customer}@example.test','{"account_type":"customer","full_name":"Scheduling fixture"}'),
('${ids.admin}','${ids.admin}@example.test','{}'),
('${ids.original}','${ids.original}@example.test','{}'),('${ids.a}','${ids.a}@example.test','{}'),
('${ids.b}','${ids.b}@example.test','{}'),('${ids.c}','${ids.c}@example.test','{}');
insert into service_areas(id,name,city,state,postal_codes,is_active)
values('${ids.area}','Scheduling race ${ids.area}','Pune','Maharashtra',array['535355'],true);
insert into customer_addresses(id,user_id,label,address_line_1,city,state,postal_code,service_area_id)
values('${ids.address}','${ids.customer}','Fixture','Fixture','Pune','Maharashtra','535355','${ids.area}');
insert into cook_profiles(id,display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,
available_weekdays,available_from,available_to,evening_available_from,evening_available_to,is_active)
select id,'Scheduling race cook',array['North Indian'],true,array['535355'],array[1,2,3,4,5,6,7]::smallint[],
'08:00','12:00','16:00','20:00',true from auth.users where id in('${ids.original}','${ids.a}','${ids.b}','${ids.c}');
insert into cook_profiles(display_name,supported_cuisines,can_cook_non_veg,service_postal_codes,
available_weekdays,available_from,available_to,is_active)
select 'Scheduling readiness fixture',array['North Indian'],true,array['535355'],array[1,2,3,4,5,6,7]::smallint[],
'08:00','12:00',true from generate_series(1,10);
insert into cook_service_areas(cook_id,service_area_id)
select id,'${ids.area}' from cook_profiles where id in('${ids.original}','${ids.a}','${ids.b}','${ids.c}');
update cook_profiles set primary_service_area_id='${ids.area}' where id in('${ids.original}','${ids.a}','${ids.b}','${ids.c}');
insert into cook_documents(cook_id,kind,object_path,status)
select cook,kind,'scheduling-race/'||cook||'/'||kind,'approved'
from unnest(array['${ids.original}','${ids.a}','${ids.b}','${ids.c}']::uuid[])cook,
unnest(array['identity','address','police','photo'])kind;
insert into catalogue_meals(id,name,sort_order,is_active)values('breakfast','Breakfast',1,true) on conflict(id)do nothing;
insert into catalogue_subcategories(id,meal_id,name,sort_order,is_active)
values('${ids.subcategory}','breakfast','Scheduling fixture ${ids.subcategory}',1,true);
insert into catalogue_dishes(id,name,dietary_type,is_active)values('${ids.dish}','Scheduling fixture ${ids.dish}','vegetarian',true);
insert into catalogue_meal_dishes(subcategory_id,dish_id,is_active)values('${ids.subcategory}','${ids.dish}',true);
commit;`);
function booking(
  offset,
  start = "09:00",
  end = "10:00",
  fixedId = randomUUID(),
) {
  query(`insert into customer_bookings(id,customer_id,address_id,cook_id,cook_name,schedule_type,
    subscription_start_date,weekdays,start_time,end_time,assignment_mode)values('${fixedId}','${ids.customer}','${ids.address}',
    '${ids.original}','Fixture','recurring',${day(offset)},array[extract(isodow from ${day(offset)})::smallint],
    '${start}','${end}','choose')`);
  return fixedId;
}
function occurrence(parent, offset, start = "09:00", end = "10:00") {
  const id = randomUUID();
  query(`begin;select set_config('request.jwt.claim.sub','${ids.admin}',true);
    select set_config('rasoigo.occurrence_event_reason','Scheduling race fixture',true);
    insert into booking_occurrences(id,booking_id,service_date,start_time,end_time,source_service_date,source_start_time,status)
    values('${id}','${parent}',${day(offset)},'${start}','${end}',${day(offset)},'${start}','planned');commit;`);
  return id;
}
function start(sql, application, hold = false) {
  const child = spawn("docker", args, { timeout: 20000 });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      resolve({ code, stdout: stdout.trim(), stderr }),
    );
  });
  const ready = hold
    ? new Promise((resolve, reject) => {
        createInterface({ input: child.stdout }).on("line", (line) => {
          const match = /^SCHEDULING_LOCK_HELD:(\d+)$/.exec(line);
          if (match) resolve(Number(match[1]));
        });
        child.once("error", reject);
        child.once("close", () =>
          reject(new Error(stderr || "Holder exited before acquiring lock")),
        );
      })
    : null;
  const input = `set application_name='${application}';set lock_timeout='12s';
    ${hold ? "begin;set local idle_in_transaction_session_timeout='15s';" : ""}${sql}
    ${hold ? "select 'SCHEDULING_LOCK_HELD:'||pg_backend_pid();\n" : ""}`;
  if (hold) child.stdin.write(input);
  else child.stdin.end(input);
  return { child, done, ready };
}
async function race(holderSql, competitorSql, verify) {
  const application = "scheduling-race-" + randomUUID();
  const holder = start(holderSql, application + "-holder", true);
  try {
    const pid = await holder.ready;
    const competitor = start(competitorSql, application);
    let blocked = false;
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      blocked =
        query(`select exists(select 1 from pg_stat_activity where application_name='${application}'
        and ${pid}=any(pg_blocking_pids(pid)))`) === "t";
      if (blocked) break;
      await delay(25);
    }
    assert.ok(
      blocked,
      "The competitor must wait for this exact authoritative transaction",
    );
    holder.child.stdin.end("commit;\n");
    const result = await holder.done;
    assert.equal(result.code, 0, result.stderr);
    await verify(await competitor.done);
  } finally {
    if (!holder.child.stdin.writableEnded)
      holder.child.stdin.end("rollback;\n");
    await holder.done;
  }
}
const succeeded = (result) => assert.equal(result.code, 0, result.stderr);
const rejected = (result, pattern) => {
  assert.notEqual(
    result.code,
    0,
    "The competing stale/conflicting request must fail",
  );
  assert.match(result.stderr, pattern);
};
function assign(parent, visit, offset, cook) {
  return `select assign_booking_occurrence('${parent}','${visit}',${day(offset)},'${cook}','${ids.admin}','Allocation race');`;
}
function reassign(parent, visit, offset, expected, cook, reason) {
  return `select reassign_assigned_booking_occurrence('${parent}','${visit}',${day(offset)},'${expected}',
    '${cook}','${ids.admin}','${reason}');`;
}
function reschedule(visit, expectedStart, nextStart, reason) {
  return `select reschedule_booking_occurrence('${ids.materialized}','${visit}',${day(0)},'${expectedStart}',
    '${ids.original}',${day(0)},'${nextStart}','${ids.original}','${ids.admin}','${reason}');`;
}
booking(0, "09:00", "10:00", ids.materialized);
const signature = JSON.parse(
  query(`select preview_booking_occurrences('${ids.materialized}')`),
).signature;
const materialize = `select materialize_booking_occurrences('${ids.materialized}','${ids.admin}','Materialization race','${signature}');`;
await race(materialize, materialize, (result) => {
  succeeded(result);
  assert.equal(JSON.parse(result.stdout).created, 0);
  assert.equal(
    query(
      `select count(*) from booking_occurrences where booking_id='${ids.materialized}'`,
    ),
    "1",
  );
});
console.log(
  "PASS: simultaneous confirmed materialization retries create exactly one source visit.",
);
const materialized = query(
  `select id from booking_occurrences where booking_id='${ids.materialized}'`,
);
const first = booking(1),
  second = booking(1);
const firstVisit = occurrence(first, 1),
  secondVisit = occurrence(second, 1);
await race(
  assign(first, firstVisit, 1, ids.a),
  assign(second, secondVisit, 1, ids.a),
  (result) => {
    rejected(result, /not eligible or available/);
    assert.equal(
      query(`select status from booking_occurrences where id='${secondVisit}'`),
      "planned",
    );
  },
);
console.log(
  "PASS: competing occurrence allocation cannot overlap a committed assignment.",
);
await race(
  reassign(first, firstVisit, 1, ids.a, ids.b, "First reassignment"),
  reassign(first, firstVisit, 1, ids.a, ids.c, "Competing reassignment"),
  (result) => {
    rejected(result, /assignment changed/);
    assert.equal(
      query(
        `select assigned_cook_id from booking_occurrences where id='${firstVisit}'`,
      ),
      ids.b,
    );
  },
);
console.log("PASS: concurrent reassignment rejects stale expected-cook state.");
const retryReassignment = reassign(
  first,
  firstVisit,
  1,
  ids.b,
  ids.c,
  "Duplicate reassignment",
);
await race(retryReassignment, retryReassignment, (result) => {
  succeeded(result);
  assert.equal(
    query(`select count(*) from booking_occurrence_assignment_events
    where occurrence_id='${firstVisit}' and reason='Duplicate reassignment'`),
    "1",
  );
});
console.log(
  "PASS: simultaneous exact reassignment retries preserve one immutable audit event.",
);
await race(
  reschedule(materialized, "09:00", "10:30", "First reschedule"),
  reschedule(materialized, "09:00", "11:00", "Competing reschedule"),
  (result) => {
    rejected(result, /Visit schedule changed/);
    assert.equal(
      query(
        `select start_time from customer_bookings where id='${ids.materialized}'`,
      ),
      "09:00:00",
    );
    assert.equal(
      query(
        `select source_start_time from booking_occurrences where id='${materialized}'`,
      ),
      "09:00:00",
    );
  },
);
console.log(
  "PASS: simultaneous individual rescheduling rejects stale state and preserves parent/source identity.",
);
const retryReschedule = reschedule(
  materialized,
  "10:30",
  "11:00",
  "Duplicate reschedule",
);
await race(retryReschedule, retryReschedule, (result) => {
  succeeded(result);
  assert.equal(
    query(`select count(*) from booking_occurrence_assignment_events
    where occurrence_id='${materialized}' and reason='Duplicate reschedule'`),
    "1",
  );
});
console.log(
  "PASS: simultaneous exact rescheduling retries are audit-backed no-ops.",
);
function leave(offset) {
  return query(`select set_config('request.jwt.claim.sub','${ids.a}',false);
    select submit_cook_leave_range(${day(offset)},${day(offset)},null,null,true,null);`)
    .split("\n")
    .at(-1);
}
const third = booking(2),
  fourth = booking(3);
const thirdVisit = occurrence(third, 2),
  fourthVisit = occurrence(fourth, 3);
const thirdLeave = leave(2),
  fourthLeave = leave(3);
const approve = (id) =>
  `select decide_cook_leave('${id}','${ids.admin}','approved',null);`;
await race(
  approve(thirdLeave),
  assign(third, thirdVisit, 2, ids.a),
  (result) => {
    rejected(result, /not eligible or available/);
    assert.equal(
      query(`select status from booking_occurrences where id='${thirdVisit}'`),
      "planned",
    );
  },
);
console.log(
  "PASS: approved leave blocks a waiting allocation without silently changing visits.",
);
await race(
  assign(fourth, fourthVisit, 3, ids.a),
  approve(fourthLeave),
  (result) => {
    succeeded(result);
    const response = JSON.parse(result.stdout);
    assert.equal(response.saved, false);
    assert.ok(
      response.preview.conflicts.some(
        (conflict) => conflict.occurrence_id === fourthVisit,
      ),
    );
    assert.equal(
      query(
        `select count(*) from cook_leave_audit where leave_id='${fourthLeave}' and action='approval_blocked'`,
      ),
      "1",
    );
  },
);
console.log(
  "PASS: committed allocation blocks waiting leave approval and preserves conflict audit.",
);
await race(
  `select set_config('request.jwt.claim.role','service_role',true);
  select cancel_cook_leave('${thirdLeave}','${ids.admin}');`,
  assign(third, thirdVisit, 2, ids.a),
  (result) => {
    succeeded(result);
    assert.equal(
      query(
        `select assigned_cook_id from booking_occurrences where id='${thirdVisit}'`,
      ),
      ids.a,
    );
  },
);
console.log(
  "PASS: authorized approved-leave cancellation restores capacity before a waiting assignment.",
);
const swapFirst = booking(6),
  swapSecond = booking(6, "11:00", "12:00");
const swapFirstVisit = occurrence(swapFirst, 6),
  swapSecondVisit = occurrence(swapSecond, 6, "11:00", "12:00");
query(assign(swapFirst, swapFirstVisit, 6, ids.a));
query(assign(swapSecond, swapSecondVisit, 6, ids.b));
await race(
  reassign(swapFirst, swapFirstVisit, 6, ids.a, ids.b, "Sorted lock swap"),
  reassign(swapSecond, swapSecondVisit, 6, ids.b, ids.a, "Sorted lock swap"),
  (result) => {
    succeeded(result);
    assert.equal(
      query(
        `select assigned_cook_id from booking_occurrences where id='${swapSecondVisit}'`,
      ),
      ids.a,
    );
  },
);
console.log(
  "PASS: opposite-direction reassignment locks serialize without deadlock.",
);
const quoted = `select set_config('request.jwt.claim.sub','${ids.customer}',false);
 select create_one_time_booking_with_quote('${ids.request}','${ids.address}',${day(7)},'09:00','choose',
 '${ids.b}',array['${ids.dish}']::uuid[],array[]::uuid[],2::smallint,null,119,119);`;
await race(quoted, quoted, (result) => {
  succeeded(result);
  const parent = result.stdout.split("\n").at(-1);
  assert.equal(
    query(
      `select count(*) from booking_occurrences where booking_id='${parent}'`,
    ),
    "1",
  );
  assert.equal(
    query(
      `select count(*) from booking_quotes where request_id='${ids.request}'`,
    ),
    "1",
  );
});
console.log(
  "PASS: concurrent quoted-booking retries materialize only one booking and occurrence.",
);
const unavailable = booking(8),
  unavailableVisit = occurrence(unavailable, 8);
await race(
  `update cook_profiles set is_active=false where id='${ids.c}';`,
  assign(unavailable, unavailableVisit, 8, ids.c),
  (result) => {
    rejected(result, /not eligible or available/);
    assert.equal(
      query(
        `select status from booking_occurrences where id='${unavailableVisit}'`,
      ),
      "planned",
    );
    assert.equal(
      query(
        `select assigned_cook_id from booking_occurrences where id='${firstVisit}'`,
      ),
      ids.c,
    );
  },
);
console.log(
  "PASS: availability changes are rechecked under lock without silently modifying prior assignments.",
);
assert.equal(query("select current_setting('cron.launch_active_jobs')"), "off");
