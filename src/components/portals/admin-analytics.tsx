import Link from "next/link";
import {
  CalendarDays,
  ChefHat,
  CircleAlert,
  IndianRupee,
  Users,
} from "lucide-react";
import { PortalShell } from "@/components/portals/portal-shell";
import type { AdminAnalytics } from "@/lib/database/admin-analytics";

export function AdminAnalytics({ data }: { data: AdminAnalytics & {
  hiring_classifications: unknown[];
} }) {
  const cancellationRate =
    data.confirmed_bookings + data.cancelled_bookings > 0
      ? Math.round(
          (data.cancelled_bookings /
            (data.confirmed_bookings + data.cancelled_bookings)) *
            100,
        )
      : null;
  const cookReadinessMaximum = Math.max(
    1,
    data.active_cooks,
    data.available_cooks_today,
    data.eligible_cooks_today,
  );
  const width = (value: number) =>
    `${Math.max(4, Math.round((value / cookReadinessMaximum) * 100))}%`;
  return (
    <PortalShell kind="admin" section="analytics">
      <div className="mt-6 flex flex-wrap gap-2" aria-label="Analytics date range">
        {[["7D", 7], ["30D", 30], ["90D", 90]].map(([label, days]) => (
          <Link
            key={String(label)}
            href={`/admin/analytics?days=${days}`}
            className="rg-action rg-action--secondary px-4 py-2 text-xs"
          >
            {label}
          </Link>
        ))}
      </div>
      <section
        aria-label="Analytics snapshot"
        className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        {[
          {
            label: "Confirmed bookings",
            value: data.confirmed_bookings,
            detail: `${data.cancelled_bookings} cancelled`,
            icon: CalendarDays,
          },
          {
            label: "Active cooks",
            value: data.active_cooks,
            detail: `${data.inactive_cooks} inactive`,
            icon: ChefHat,
          },
          {
            label: "Eligible cooks",
            value: data.eligible_cooks_today,
            detail: "Today, subject to eligibility",
            icon: Users,
          },
          {
            label: "Available cooks",
            value: data.available_cooks_today,
            detail: "Operational capacity today",
            icon: CircleAlert,
          },
        ].map(({ label, value, detail, icon: Icon }) => (
          <article
            key={label}
            className="rg-card portal-stat-enter portal-card-hover p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-muted-foreground text-sm font-semibold">
                {label}
              </p>
              <span className="bg-sage-soft text-primary grid size-10 place-items-center rounded-full">
                <Icon size={18} aria-hidden="true" />
              </span>
            </div>
            <p className="mt-4 font-serif text-4xl tabular-nums">{value}</p>
            <p className="text-muted-foreground mt-1 text-xs">{detail}</p>
          </article>
        ))}
      </section>

      <section
        aria-labelledby="monthly-package-analytics"
        className="mt-6"
      >
        <div className="mb-3">
          <h2 id="monthly-package-analytics" className="font-serif text-xl">
            Monthly packages
          </h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Authoritative entitlement and Test Mode payment records
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ["Package purchases", data.package_purchases, "Total package entitlements"],
            ["Active once-daily", data.active_once_daily_packages, "26 visits per cycle"],
            ["Active twice-daily", data.active_twice_daily_packages, "52 visits per cycle"],
            [
              "Test Mode revenue",
              `₹${(data.package_test_revenue_paise / 100).toLocaleString("en-IN")}`,
              "Verified Test Mode collections only",
            ],
            ["Visits used", data.package_visits_used, "Deductions from package balances"],
            ["Visits remaining", data.package_visits_remaining, "Authoritative remaining balance"],
            ["Upcoming expiries", data.package_upcoming_expiries, "Within the selected period"],
            ["Expired packages", data.package_expired, "No rollover"],
            ["Customer cancellations", data.package_customer_cancellations, "Package visits deducted"],
            ["Service restorations", data.package_service_restorations, "Cook or RasoiGo cancellation"],
            ["Reconciliation mismatches", data.package_reconciliation_mismatches, "Purchase, payment or visit mismatch"],
          ].map(([label, value, detail]) => (
            <article key={String(label)} className="rg-card p-5">
              <p className="text-muted-foreground text-sm font-semibold">{label}</p>
              <p className="mt-3 font-serif text-3xl tabular-nums">{value}</p>
              <p className="text-muted-foreground mt-1 text-xs">{detail}</p>
            </article>
          ))}
        </div>
      </section>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <section className="rg-card p-5 sm:p-6" aria-labelledby="cook-readiness">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="cook-readiness" className="font-serif text-xl">
                Cook readiness
              </h2>
              <p className="text-muted-foreground mt-1 text-xs">
                Active, eligible and available today
              </p>
            </div>
            <Link
              href="/admin/workforce"
              className="rg-action rg-action--secondary px-4 py-2 text-xs"
            >
              Open workforce
            </Link>
          </div>
          <div className="mt-5 space-y-4">
            {[
              ["Active", data.active_cooks, "bg-primary"],
              ["Available", data.available_cooks_today, "bg-sage-soft"],
              ["Eligible", data.eligible_cooks_today, "bg-sun-soft"],
            ].map(([label, value, colour]) => (
              <div key={String(label)}>
                <div className="mb-2 flex justify-between text-sm">
                  <span>{label}</span>
                  <span className="font-bold">{value}</span>
                </div>
                <div className="bg-muted h-2.5 overflow-hidden rounded-full">
                  <div
                    className={`${colour} h-full rounded-full`}
                    style={{ width: width(Number(value)) }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rg-card p-5 sm:p-6" aria-labelledby="booking-status">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="booking-status" className="font-serif text-xl">
                Recent booking status
              </h2>
              <p className="text-muted-foreground mt-1 text-xs">
                Confirmed and cancelled booking totals
              </p>
            </div>
            <Link
              href="/admin/bookings"
              className="rg-action rg-action--secondary px-4 py-2 text-xs"
            >
              View bookings
            </Link>
          </div>
          <div className="mt-5 space-y-4">
            {[
              ["Confirmed", data.confirmed_bookings, "bg-primary"],
              ["Cancelled", data.cancelled_bookings, "bg-clay-soft"],
            ].map(([label, value, colour]) => (
              <div key={String(label)}>
                <div className="mb-2 flex justify-between text-sm">
                  <span>{label}</span>
                  <span className="font-bold">{value}</span>
                </div>
                <div className="bg-muted h-2.5 overflow-hidden rounded-full">
                  <div
                    className={`${colour} h-full rounded-full`}
                    style={{
                      width: `${Math.max(
                        4,
                        ((Number(value) /
                          Math.max(
                            1,
                            data.confirmed_bookings +
                              data.cancelled_bookings,
                          )) *
                          100),
                      )}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
          {cancellationRate !== null && (
            <p className="text-muted-foreground mt-4 text-xs">
              Cancellation rate: {cancellationRate}% of confirmed plus cancelled
              bookings
            </p>
          )}
        </section>

        <section className="rg-card p-5 sm:p-6" aria-labelledby="demand-outlook">
          <div>
            <h2 id="demand-outlook" className="font-serif text-xl">
              Demand versus capacity
            </h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Real forecast horizon with insufficient-history protection
            </p>
          </div>
          {data.insufficient_history ? (
            <div className="border-border bg-background mt-5 rounded-xl border border-dashed p-5">
              <p className="font-semibold">Needs historical data</p>
              <p className="text-muted-foreground mt-2 text-sm">
                Booking history is not sufficient to publish a demand trend.
                The dashboard will remain conservative.
              </p>
            </div>
          ) : (
            <div className="mt-5 grid grid-cols-3 gap-3">
              {[7, 15, 30].map((days) => (
                <div key={days} className="border-border rounded-xl border p-3 text-center">
                  <p className="text-muted-foreground text-xs">{days} days</p>
                  <p className="mt-2 font-serif text-2xl">
                    {data.future_dated_visits}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    dated visits
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rg-card p-5 sm:p-6" aria-labelledby="test-revenue">
          <div>
            <h2 id="test-revenue" className="font-serif text-xl">
              Test payments
            </h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Recorded and verified Test Mode payments only
            </p>
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="bg-sage-soft rounded-xl p-4">
              <IndianRupee
                aria-hidden="true"
                className="text-primary size-5"
              />
              <p className="mt-3 font-serif text-3xl tabular-nums">
                ₹{(data.test_payment_paise / 100).toLocaleString("en-IN")}
              </p>
              <p className="text-muted-foreground mt-1 text-xs">
                Verified amount
              </p>
            </div>
            <div className="bg-sun-soft rounded-xl p-4">
              <p className="font-serif text-3xl tabular-nums">
                {data.test_payments_verified}
              </p>
              <p className="text-muted-foreground mt-1 text-xs">
                Verified payments
              </p>
            </div>
          </div>
        </section>
      </div>

      <section className="rg-card mt-6 p-5 sm:p-6" aria-labelledby="operational-breakdown">
        <h2 id="operational-breakdown" className="font-serif text-xl">
          Operational status
        </h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Future dated visits", data.future_dated_visits],
            ["Completed occurrence visits", data.completed_occurrence_visits],
            ["Completed legacy visits", data.completed_legacy_visits],
            ["Assigned cooks today", data.assigned_cooks_today],
            ["Pending leave", data.pending_leave],
            ["Approved leave today", data.approved_leave_today],
            ["No. of confirmed bookings", data.confirmed_bookings],
            ["No. of cancelled bookings", data.cancelled_bookings],
          ].map(([label, value]) => (
            <div key={String(label)} className="border-border rounded-xl border p-4">
              <p className="text-muted-foreground text-xs">{label}</p>
              <p className="mt-2 font-serif text-3xl tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      </section>
    </PortalShell>
  );
}
