import Link from "next/link";
import {
  CalendarDays,
  ChefHat,
  CircleAlert,
  ClipboardCheck,
  Headset,
  MapPin,
  Users,
} from "lucide-react";
import { PortalShell } from "@/components/portals/portal-shell";
import { bookingScheduleLabel } from "@/components/portals/admin-bookings";
import { listAdminBookings } from "@/lib/database/admin-bookings";
import {
  groupActiveCooksByPostalCode,
  listActiveCooks,
} from "@/lib/database/cook-directory";
import { requireAdminSession } from "@/lib/supabase/admin-session";
import { getIndiaDateKey } from "@/lib/cook-schedule";
import { loadAdminCommandMetrics } from "@/lib/database/admin-command-center";
import { loadCapacityForecast } from "@/lib/database/workforce";

export default async function AdminOverview() {
  const { admin } = await requireAdminSession();
  const today = getIndiaDateKey(new Date());
  const [
    bookingsResult,
    customersResult,
    applicationsResult,
    supportRequestsResult,
    cooksResult,
    commandMetrics,
    forecast7,
    forecast15,
    forecast30,
  ] = await Promise.all([
    listAdminBookings(admin, 5),
    admin
      .from("customer_profiles")
      .select("user_id", { count: "exact", head: true }),
    admin
      .from("cook_applications")
      .select("user_id", { count: "exact", head: true })
      .eq("status", "pending"),
    admin
      .from("cook_support_requests")
      .select("id", { count: "exact", head: true })
      .neq("status", "resolved"),
    listActiveCooks(admin),
    loadAdminCommandMetrics(admin, today),
    loadCapacityForecast(admin, today, 7, null),
    loadCapacityForecast(admin, today, 15, null),
    loadCapacityForecast(admin, today, 30, null),
  ]);

  if (bookingsResult.error) {
    throw new Error("Unable to load recent bookings.", {
      cause: bookingsResult.error,
    });
  }
  if (customersResult.error) {
    throw new Error("Unable to load customer totals.", {
      cause: customersResult.error,
    });
  }
  if (applicationsResult.error) {
    throw new Error("Unable to load pending cook applications.", {
      cause: applicationsResult.error,
    });
  }
  if (supportRequestsResult.error) {
    throw new Error("Unable to load open support request totals.", {
      cause: supportRequestsResult.error,
    });
  }
  if (cooksResult.error) {
    throw new Error("Unable to load active cooks.", {
      cause: cooksResult.error,
    });
  }

  const recentBookings = bookingsResult.data ?? [];
  const locationGroups = groupActiveCooksByPostalCode(cooksResult.data ?? []);
  const servicePostalGroups = locationGroups.filter(
    (group) => group.postalCode !== "Unassigned PIN code",
  );
  const areasWaitingForCooks = servicePostalGroups.filter(
    (group) => !group.readiness.isReady,
  ).length;
  const metrics = [
    {
      label: "Pending cook applications",
      value: applicationsResult.count ?? 0,
      detail: "Waiting for review",
      href: "/admin/cook-verification",
      icon: ClipboardCheck,
    },
    {
      label: "Confirmed bookings",
      value: commandMetrics.confirmed_parent_bookings,
      detail: `${commandMetrics.future_dated_visits} future dated visits`,
      href: "/admin/bookings?status=confirmed",
      icon: CalendarDays,
    },
    {
      label: "Completed visits",
      value:
        commandMetrics.completed_occurrence_visits +
        commandMetrics.completed_legacy_visits,
      detail: `${commandMetrics.completed_occurrence_visits} occurrence-linked · ${commandMetrics.completed_legacy_visits} legacy`,
      href: "/admin/completed-visits",
      icon: CalendarDays,
    },
    {
      label: "Active cooks",
      value: commandMetrics.active_cooks,
      detail: `${commandMetrics.available_today} available · ${commandMetrics.eligible_today} eligible today`,
      href: "/admin/cooks",
      icon: ChefHat,
    },
    {
      label: "Assigned and unassigned visits",
      value:
        commandMetrics.future_dated_visits -
        commandMetrics.unassigned_occurrences,
      detail: `${commandMetrics.unassigned_occurrences} unassigned · ${commandMetrics.conflicting_occurrences} conflicts`,
      href: "/admin/bookings",
      icon: CalendarDays,
    },
    {
      label: "Customers",
      value: customersResult.count ?? 0,
      detail: "Registered accounts",
      href: "/admin/customers",
      icon: Users,
    },
    {
      label: "PIN codes below readiness",
      value: areasWaitingForCooks,
      detail: "Need more active or non-veg cooks",
      href: "/admin/service-areas",
      icon: MapPin,
    },
    {
      label: "Open support requests",
      value: supportRequestsResult.count ?? 0,
      detail: "Need an admin update",
      href: "/admin/support-requests",
      icon: Headset,
    },
  ];

  return (
    <PortalShell kind="admin" section="overview">
      <section
        aria-label="Platform overview"
        className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
      >
        {metrics.map((metric) => {
          const Icon = metric.icon;
          return (
            <Link
              key={metric.label}
              href={metric.href}
              className="rg-card portal-stat-enter portal-card-hover bg-background hover:border-primary focus-visible:outline-primary/50 p-5 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="text-muted-foreground text-sm font-semibold">
                  {metric.label}
                </p>
                <span className="bg-sage-soft text-primary grid size-10 shrink-0 place-items-center rounded-full">
                  <Icon size={19} aria-hidden="true" />
                </span>
              </div>
              <p className="mt-5 font-serif text-4xl tabular-nums">
                {metric.value}
              </p>
              <p className="text-muted-foreground mt-1 text-sm">
                {metric.detail}
              </p>
            </Link>
          );
        })}
      </section>

      <section
        aria-labelledby="command-center-forecast"
        className="rg-card mt-6 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-primary text-sm font-bold">Capacity planning</p>
            <h2 id="command-center-forecast" className="mt-1 font-serif text-2xl">
              7 / 15 / 30-day outlook
            </h2>
          </div>
          <Link
            href="/admin/workforce"
            className="rg-action rg-action--secondary"
          >
            Open workforce
          </Link>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {[
            { days: 7, rows: forecast7 },
            { days: 15, rows: forecast15 },
            { days: 30, rows: forecast30 },
          ].map(
            ({ days, rows: forecastRows }) => {
              const shortages = forecastRows.filter(
                (row) => row.surplus_cooks < 0,
              ).length;
              const insufficient = forecastRows.filter(
                (row) => row.confidence === "INSUFFICIENT",
              ).length;
              const peak = forecastRows.reduce(
                (maximum, row) =>
                  Math.max(maximum, row.required_cooks),
                0,
              );
              return (
                <div
                  key={days}
                  className="border-border rounded-xl border p-4"
                >
                  <p className="text-muted-foreground text-sm font-semibold">
                    Next {days} days
                  </p>
                  <p className="mt-2 font-serif text-3xl tabular-nums">
                    {shortages}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    locality/window shortages · peak reserve {peak}
                  </p>
                  {insufficient > 0 && (
                    <p className="mt-2 text-xs font-semibold">
                      {insufficient} insufficient-data rows
                    </p>
                  )}
                </div>
              );
            },
          )}
        </div>
      </section>

      <section aria-labelledby="command-center-alerts" className="mt-6">
        <h2 id="command-center-alerts" className="font-serif text-2xl">
          Operational alerts
        </h2>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {[
            {
              show: commandMetrics.unassigned_occurrences > 0,
              title: "Unassigned occurrences",
              detail: `${commandMetrics.unassigned_occurrences} future confirmed visits need a cook`,
              href: "/admin/bookings",
            },
            {
              show: commandMetrics.conflicting_occurrences > 0,
              title: "Scheduling conflicts",
              detail: `${commandMetrics.conflicting_occurrences} overlap or travel conflicts detected today`,
              href: "/admin/bookings",
            },
            {
              show: commandMetrics.approved_leave_next_30 > 0,
              title: "Upcoming approved leave",
              detail: `${commandMetrics.approved_leave_next_30} approved leave dates in the next 30 days`,
              href: "/admin/leave",
            },
            {
              show: commandMetrics.locality_coverage_gaps > 0,
              title: "Locality coverage gaps",
              detail: `${commandMetrics.locality_coverage_gaps} active cooks lack complete locality coverage`,
              href: "/admin/cooks",
            },
            {
              show: forecast7.some((row) => row.surplus_cooks < 0),
              title: "7-day staffing shortage",
              detail: "At least one locality/window is below the 20% reserve requirement",
              href: "/admin/workforce",
            },
            {
              show:
                forecast7.some((row) => row.confidence === "INSUFFICIENT") ||
                forecast15.some((row) => row.confidence === "INSUFFICIENT") ||
                forecast30.some((row) => row.confidence === "INSUFFICIENT"),
              title: "Forecast data insufficiency",
              detail: "Some outlook rows do not have enough supporting history",
              href: "/admin/workforce",
            },
            {
              show: commandMetrics.missing_or_missed_workflows > 0,
              title: "Incomplete schedule workflows",
              detail: `${commandMetrics.missing_or_missed_workflows} missing or missed schedule indicators require review`,
              href: "/admin/bookings",
            },
          ]
            .filter((alert) => alert.show)
            .map((alert) => (
              <Link
                key={alert.title}
                href={alert.href}
                className="border-border bg-sun-soft/40 focus-visible:outline-primary/50 rounded-xl border p-4 focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                <p className="font-semibold">{alert.title}</p>
                <p className="text-muted-foreground mt-1 text-sm">
                  {alert.detail}
                </p>
              </Link>
            ))}
          {![
            commandMetrics.unassigned_occurrences,
            commandMetrics.conflicting_occurrences,
            commandMetrics.approved_leave_next_30,
            commandMetrics.locality_coverage_gaps,
            commandMetrics.missing_or_missed_workflows,
          ].some(Boolean) &&
            !forecast7.some(
              (row) =>
                row.surplus_cooks < 0 ||
                row.confidence === "INSUFFICIENT",
            ) && (
              <p className="border-border text-muted-foreground rounded-xl border border-dashed p-4">
                No current operational alerts are available from the system data.
              </p>
            )}
        </div>
      </section>

      <div className="mt-6 grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.8fr)]">
        <section className="border-border bg-background min-w-0 rounded-2xl border p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="bg-sun-soft/70 text-warning-foreground grid size-10 shrink-0 place-items-center rounded-full">
                <CalendarDays size={19} aria-hidden="true" />
              </span>
              <div>
                <h2 className="font-serif text-2xl">
                  Recent customer bookings
                </h2>
                <p className="text-muted-foreground mt-1 text-sm">
                  The five latest bookings
                </p>
              </div>
            </div>
            <Link
              href="/admin/bookings"
              className="text-primary inline-flex min-h-11 items-center font-bold underline underline-offset-4"
            >
              View all
            </Link>
          </div>
          {recentBookings.length === 0 ? (
            <p className="border-border text-muted-foreground mt-5 rounded-xl border border-dashed p-4 leading-relaxed">
              New customer bookings and their assigned cooks will appear here.
            </p>
          ) : (
            <ol className="mt-4 divide-y">
              {recentBookings.map((booking) => (
                <li key={booking.id} className="py-4 first:pt-2 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-semibold break-words">
                        {booking.customer?.full_name ??
                          "Customer profile unavailable"}
                      </h3>
                      <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                        <span className="inline-flex items-center gap-1.5">
                          <ChefHat size={15} aria-hidden="true" />
                          {booking.cook_name || "Cook not assigned"}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {booking.status === "confirmed"
                            ? "Confirmed"
                            : "Cancelled"}
                        </span>
                      </p>
                      <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
                        {bookingScheduleLabel(booking)} ·{" "}
                        {booking.start_time.slice(0, 5)}–
                        {booking.end_time.slice(0, 5)} IST
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="border-border bg-background rounded-2xl border p-5 sm:p-6">
          <div className="flex items-center gap-3">
            <span className="bg-sage-soft text-primary grid size-10 place-items-center rounded-full">
              <CircleAlert size={19} aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-serif text-2xl">Booking readiness</h2>
              <p className="text-muted-foreground mt-1 text-sm">
                Active cooks grouped by service PIN code
              </p>
            </div>
          </div>
          {servicePostalGroups.length === 0 ? (
            <p className="text-muted-foreground mt-5 leading-relaxed">
              Approved cooks and service coverage will appear here.
            </p>
          ) : areasWaitingForCooks === 0 ? (
            <p className="mt-5 leading-relaxed">
              All {servicePostalGroups.length} PIN-code groups meet the cook
              readiness requirements.
            </p>
          ) : (
            <p className="mt-5 leading-relaxed">
              {areasWaitingForCooks} of {servicePostalGroups.length} PIN-code
              groups still need more active cooks or non-veg coverage.
            </p>
          )}
          <Link
            href="/admin/service-areas"
            className="border-primary text-primary mt-5 inline-flex min-h-11 items-center rounded-full border px-5 font-bold"
          >
            Review service areas
          </Link>
        </section>
      </div>
    </PortalShell>
  );
}
