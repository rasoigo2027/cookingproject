import type { Database } from "@/types/database";

type Leave = Database["public"]["Tables"]["cook_leave_requests"]["Row"];

export function groupLeaveRequests(requests: Leave[]) {
  const groups = new Map<string, Leave[]>();
  for (const request of requests) {
    const group = groups.get(request.request_group_id) ?? [];
    group.push(request);
    groups.set(request.request_group_id, group);
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => a.leave_date.localeCompare(b.leave_date)),
  );
}

export function leaveRangeWhen(group: Leave[]) {
  if (group.length === 1) return leaveWhen(group[0]);
  return `${leaveWhen(group[0])} through ${leaveWhen(group[group.length - 1])}`;
}

export function leaveWhen(
  leave: Pick<Leave, "leave_date" | "full_day" | "start_time" | "end_time">,
) {
  const date = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(`${leave.leave_date}T00:00:00Z`));
  return leave.full_day
    ? `${date} · Full day`
    : `${date} · ${leave.start_time.slice(0, 5)}–${leave.end_time.slice(0, 5)} (India time)`;
}
