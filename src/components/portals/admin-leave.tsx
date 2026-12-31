import Link from "next/link";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AdminLeaveDecision } from "@/components/portals/admin-leave-decision";
import { groupLeaveRequests, leaveRangeWhen } from "@/lib/leave";
import { getIndiaDateKey } from "@/lib/cook-schedule";
import { LeaveCancellation } from "@/components/portals/leave-cancellation";
import { loadLeavePages } from "@/lib/database/leave";
import { PortalShell } from "@/components/portals/portal-shell";
import { WorkforceOfflineNotice } from "@/components/portals/workforce-offline-notice";
import type { Database } from "@/types/database";

export async function AdminLeave({
  admin,
  searchParams = Promise.resolve({}),
}: {
  admin: SupabaseClient<Database>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const month =
    (Array.isArray(params.month) ? params.month[0] : params.month) ??
    getIndiaDateKey(new Date()).slice(0, 7);
  const cookFilter =
    (Array.isArray(params.cook) ? params.cook[0] : params.cook) ?? "";
  const localityFilter =
    (Array.isArray(params.locality) ? params.locality[0] : params.locality) ??
    "";
  const statusFilter =
    (Array.isArray(params.status) ? params.status[0] : params.status) ?? "";
  const dateFrom =
    (Array.isArray(params.from) ? params.from[0] : params.from) ?? "";
  const dateTo =
    (Array.isArray(params.to) ? params.to[0] : params.to) ?? "";
  if (
    (cookFilter && !z.uuid().safeParse(cookFilter).success) ||
    (localityFilter && !z.uuid().safeParse(localityFilter).success) ||
    (statusFilter &&
      !["pending", "approved", "rejected", "cancelled"].includes(statusFilter)) ||
    (dateFrom && !z.iso.date().safeParse(dateFrom).success) ||
    (dateTo && !z.iso.date().safeParse(dateTo).success) ||
    (dateFrom && dateTo && dateFrom > dateTo)
  )
    return (
      <PortalShell kind="admin" section="leave">
        <p role="alert">Those leave filters are not valid.</p>
        <Link href="/admin/leave" className="text-primary mt-3 inline-flex min-h-11 items-center underline">
          Reset filters
        </Link>
      </PortalShell>
    );
  if (
    !/^\d{4}-\d{2}$/.test(month) ||
    !z.iso.date().safeParse(`${month}-01`).success
  )
    return (
      <PortalShell kind="admin" section="leave">
        <p role="alert">Choose a valid calendar month.</p>
        <Link href="/admin/leave">Reset calendar</Link>
      </PortalShell>
    );
  const first = new Date(`${month}-01T00:00:00Z`);
  const next = new Date(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const previous = new Date(first);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  const monthEnd = next.toISOString().slice(0, 10);
  const days = new Date(next.getTime() - 86400000).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7;
  const [requests, cooks, conflicts, areas, coverage, audit] =
    await Promise.all([
      loadLeavePages(
        (from, to) =>
          admin
            .from("cook_leave_requests")
            .select("*")
            .order("created_at", { ascending: false })
            .order("id")
            .range(from, to),
        "leave requests",
      ),
      loadLeavePages(
        (from, to) =>
          admin
            .from("cook_profiles")
            .select("id, display_name")
            .order("id")
            .range(from, to),
        "cooks",
      ),
      loadLeavePages(
        (from, to) =>
          admin
            .rpc("admin_leave_conflicts")
            .order("leave_id")
            .order("booking_id")
            .range(from, to),
        "leave conflicts",
      ),
      loadLeavePages(
        (from, to) =>
          admin
            .from("service_areas")
            .select("id,name")
            .order("id")
            .range(from, to),
        "localities",
      ),
      loadLeavePages(
        (from, to) =>
          admin
            .from("cook_service_areas")
            .select("cook_id,service_area_id")
            .order("cook_id")
            .order("service_area_id")
            .range(from, to),
        "cook localities",
      ),
      loadLeavePages(
        (from, to) =>
          admin
            .from("cook_leave_audit")
            .select("*")
            .order("created_at", { ascending: false })
            .order("id")
            .range(from, to),
        "leave audit history",
      ),
    ]);
  const visible = requests.filter(
    (request) =>
      request.leave_date >= `${month}-01` && request.leave_date < monthEnd,
  ).filter((request) => {
    if (cookFilter && request.cook_id !== cookFilter) return false;
    if (statusFilter && request.status !== statusFilter) return false;
    if (dateFrom && request.leave_date < dateFrom) return false;
    if (dateTo && request.leave_date > dateTo) return false;
    if (localityFilter) {
      return coverage.some(
        (item) =>
          item.cook_id === request.cook_id &&
          item.service_area_id === localityFilter,
      );
    }
    return true;
  });
  const groups = groupLeaveRequests(requests).filter((group) =>
    group.some((request) => visible.includes(request)),
  );
  return (
    <PortalShell kind="admin" section="leave">
      <section className="rg-card mt-6 p-5 sm:p-7" aria-label="Leave calendar">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            className="rg-action"
            href={`/admin/leave?month=${previous.toISOString().slice(0, 7)}`}
          >
            Previous month
          </Link>
          <h2 className="font-serif text-2xl">
            {first.toLocaleDateString("en-IN", {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            })}
          </h2>
          <Link
            className="rg-action"
            href={`/admin/leave?month=${next.toISOString().slice(0, 7)}`}
          >
            Next month
          </Link>
        </div>
        <form method="get" className="mt-4 flex flex-wrap gap-3">
          <label className="font-bold">
            Calendar month
            <input
              name="month"
              type="month"
              defaultValue={month}
              className="rg-field mt-2"
            />
          </label>
          <button className="rg-action self-end">View month</button>
        </form>
        <form
          method="get"
          className="rg-card mt-4 grid gap-3 bg-background p-4 sm:grid-cols-2 xl:grid-cols-5"
        >
          <input type="hidden" name="month" value={month} />
          <label className="text-sm font-bold">
            Cook
            <select name="cook" defaultValue={cookFilter} className="rg-field mt-2">
              <option value="">All cooks</option>
              {cooks.map((cook) => (
                <option key={cook.id} value={cook.id}>
                  {cook.display_name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-bold">
            Locality
            <select name="locality" defaultValue={localityFilter} className="rg-field mt-2">
              <option value="">All localities</option>
              {areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-bold">
            Status
            <select name="status" defaultValue={statusFilter} className="rg-field mt-2">
              <option value="">All statuses</option>
              {["pending", "approved", "rejected", "cancelled"].map((status) => (
                <option key={status} value={status}>
                  {status[0].toUpperCase() + status.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-bold">
            From
            <input name="from" type="date" defaultValue={dateFrom} className="rg-field mt-2" />
          </label>
          <label className="text-sm font-bold">
            To
            <input name="to" type="date" defaultValue={dateTo} className="rg-field mt-2" />
          </label>
          <div className="flex gap-2 sm:col-span-2 xl:col-span-5">
            <button className="rg-action rg-action--primary" type="submit">
              Apply filters
            </button>
            <Link href="/admin/leave" className="rg-action rg-action--secondary">
              Reset
            </Link>
          </div>
        </form>
        <p className="my-4 text-sm">
          Pending · Approved · Rejected · Cancelled. Counts below show leave
          entries for each date.
        </p>
        <div className="overflow-x-auto">
          <div className="grid min-w-[332px] grid-cols-7 gap-1 text-center">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => (
              <span key={day} className="text-xs font-bold">
                {day}
              </span>
            ))}
            {Array.from({ length: offset }, (_, index) => (
              <span key={`blank-${index}`} />
            ))}
            {Array.from({ length: days }, (_, index) => {
              const date = `${month}-${String(index + 1).padStart(2, "0")}`;
              const entries = visible.filter(
                (request) => request.leave_date === date,
              );
              return (
                <Link
                  key={date}
                  href={`#leave-date-${date}`}
                  className="border-border min-h-14 min-w-0 rounded-lg border p-1 text-sm"
                  aria-label={`${date}: ${entries.length} leave entries`}
                >
                  <span className="block font-bold">{index + 1}</span>
                  <span className="text-xs">
                    {entries.length ? entries.length : "—"}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
        <div className="mt-4 space-y-2">
          {Array.from(new Set(visible.map((row) => row.leave_date)))
            .sort()
            .map((date) => (
              <p
                id={`leave-date-${date}`}
                key={date}
                className="scroll-mt-24 text-sm"
              >
                <strong>{date}: </strong>
                {visible
                  .filter((row) => row.leave_date === date)
                  .map(
                    (row) =>
                      `${cooks.find((cook) => cook.id === row.cook_id)?.display_name ?? row.cook_id} (${row.status})`,
                  )
                  .join(" · ")}
              </p>
            ))}
        </div>
      </section>
      <section className="rg-card mt-6 space-y-4 p-5 sm:p-7">
        <h2 className="font-serif text-2xl">Leave requests</h2>
        <p className="text-muted-foreground text-sm">
          Preview affected visits, capacity and paid entitlement before
          approval. Conflicting approval is rejected; confirmed bookings are
          never cancelled or reassigned. Paid/unpaid leave is reporting only and
          does not change compensation or payouts.
        </p>
        <WorkforceOfflineNotice />
        {groups.length === 0 && (
          <p>
            No leave requests in this month. Choose another month to view
            history.
          </p>
        )}
        {groups.map((group) => {
          const request = group[0];
          const affected = conflicts.filter((conflict) =>
            group.some((row) => row.id === conflict.leave_id),
          );
          const history = audit.filter((event) =>
            group.some((row) => row.id === event.leave_id),
          );
          return (
            <article
              key={request.id}
              className="border-border bg-background rounded-xl border p-4"
            >
              <h3 className="font-bold">
                {cooks.find((cook) => cook.id === request.cook_id)
                  ?.display_name ?? request.cook_id}
              </h3>
              <p className="text-sm">{leaveRangeWhen(group)}</p>
              <p className="text-sm">
                Localities:{" "}
                {coverage
                  .filter((item) => item.cook_id === request.cook_id)
                  .map(
                    (item) =>
                      areas.find((area) => area.id === item.service_area_id)
                        ?.name ?? item.service_area_id,
                  )
                  .join(", ") || "No saved locality"}
              </p>
              <p className="text-sm">Status: {request.status}</p>
              <p className="mt-2 text-sm break-words">
                Reason: {request.reason || "Not provided"}
              </p>
              <p className="text-sm">
                Submitted by {request.cook_id} on{" "}
                {new Date(request.created_at).toLocaleString("en-IN", {
                  timeZone: "Asia/Kolkata",
                })}
              </p>
              <p className="text-sm">
                Paid: {group.reduce((sum, row) => sum + row.paid_days, 0)} days
                · Unpaid: {group.reduce((sum, row) => sum + row.unpaid_days, 0)}{" "}
                days
                {group.some((row) => row.entitlement_status === "unclassified")
                  ? " · Historical entitlement unclassified (conservatively deducted)"
                  : ""}
              </p>
              {request.reviewed_at && (
                <p className="text-sm">
                  Reviewed by {request.reviewed_by} on{" "}
                  {new Intl.DateTimeFormat("en-IN", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Asia/Kolkata",
                  }).format(new Date(request.reviewed_at))}
                  {request.review_note ? ` — ${request.review_note}` : ""}
                </p>
              )}
              {affected.length > 0 && (
                <div
                  role="status"
                  className="bg-sun-soft mt-3 rounded-xl p-3 text-sm"
                >
                  <p className="font-bold">
                    Confirmed booking conflict — admin action needed
                  </p>
                  <ul className="break-all">
                    {affected.map((item) => (
                      <li key={item.booking_id}>{item.booking_id}</li>
                    ))}
                  </ul>
                  <Link
                    href="/admin/bookings"
                    className="inline-flex min-h-11 items-center underline"
                  >
                    Review bookings
                  </Link>
                </div>
              )}
              {request.status === "pending" && (
                <AdminLeaveDecision id={request.id} />
              )}
              {(request.status === "pending" ||
                (request.status === "approved" &&
                  new Date(
                    `${request.leave_date}T${request.start_time}+05:30`,
                  ).getTime() > new Date().getTime())) && (
                <LeaveCancellation id={request.id} admin />
              )}
              {request.status === "approved" && (
                <p className="mt-2 text-sm">
                  Approved leave can only be cancelled by an admin before the
                  entire period starts.
                </p>
              )}
              <details className="mt-3 text-sm">
                <summary className="min-h-11 cursor-pointer py-3 font-bold">
                  Audit history ({history.length})
                </summary>
                <ul className="space-y-2 break-words">
                  {history.map((event) => (
                    <li key={event.id}>
                      {event.action} · {event.actor_id} ·{" "}
                      {new Date(event.created_at).toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata",
                      })}
                      {event.note ? ` · ${event.note}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            </article>
          );
        })}
      </section>
    </PortalShell>
  );
}
