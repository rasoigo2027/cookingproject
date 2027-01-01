import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { z } from "zod";

const analyticsSchema = z.object({
  snapshot_date: z.iso.date(),
  confirmed_bookings: z.number().int().nonnegative(),
  cancelled_bookings: z.number().int().nonnegative(),
  future_dated_visits: z.number().int().nonnegative(),
  completed_occurrence_visits: z.number().int().nonnegative(),
  completed_legacy_visits: z.number().int().nonnegative(),
  active_cooks: z.number().int().nonnegative(),
  inactive_cooks: z.number().int().nonnegative(),
  eligible_cooks_today: z.number().int().nonnegative(),
  available_cooks_today: z.number().int().nonnegative(),
  assigned_cooks_today: z.number().int().nonnegative(),
  pending_leave: z.number().int().nonnegative(),
  approved_leave_today: z.number().int().nonnegative(),
  test_payments_verified: z.number().int().nonnegative(),
  test_payment_paise: z.number().int().nonnegative(),
  package_purchases: z.number().int().nonnegative(),
  active_once_daily_packages: z.number().int().nonnegative(),
  active_twice_daily_packages: z.number().int().nonnegative(),
  package_test_revenue_paise: z.number().int().nonnegative(),
  package_visits_used: z.number().int().nonnegative(),
  package_visits_remaining: z.number().int().nonnegative(),
  package_upcoming_expiries: z.number().int().nonnegative(),
  package_expired: z.number().int().nonnegative(),
  package_customer_cancellations: z.number().int().nonnegative(),
  package_service_restorations: z.number().int().nonnegative(),
  package_reconciliation_mismatches: z.number().int().nonnegative(),
  insufficient_history: z.boolean(),
});

export type AdminAnalytics = z.infer<typeof analyticsSchema>;

export async function loadAdminAnalytics(
  admin: SupabaseClient<Database>,
  today: string,
  startDate = today,
  endDate = today,
) {
  const [
    confirmed,
    cancelled,
    occurrences,
    cooks,
    completedOccurrence,
    completedLegacy,
    leavePending,
    leaveApproved,
    testOrders,
    packageEntitlements,
    packageVisits,
    packageAudit,
    packageVerifiedPayments,
    packageOrders,
  ] = await Promise.all([
    admin
      .from("customer_bookings")
      .select("id", { count: "exact", head: true })
      .eq("status", "confirmed"),
    admin
      .from("customer_bookings")
      .select("id", { count: "exact", head: true })
      .eq("status", "cancelled"),
    admin
      .from("booking_occurrences")
      .select("id, assigned_cook_id")
      .gte("service_date", today)
      .neq("status", "cancelled"),
    admin
      .from("cook_profiles")
      .select("id, is_active", { count: "exact" }),
    admin
      .from("booking_visits")
      .select("id", { count: "exact", head: true })
      .not("occurrence_id", "is", null)
      .not("completed_at", "is", null),
    admin
      .from("booking_visits")
      .select("id", { count: "exact", head: true })
      .is("occurrence_id", null)
      .not("completed_at", "is", null),
    admin
      .from("cook_leave_requests")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
    admin
      .from("cook_leave_requests")
      .select("id", { count: "exact", head: true })
      .eq("status", "approved")
      .eq("leave_date", today),
    admin
      .from("razorpay_test_verified_payments")
      .select("provider_payment_id, amount_paise"),
    admin
      .from("monthly_package_entitlements")
      .select("id, frequency, status, payment_status, total_visits, used_visits, remaining_visits, expiry_date")
      .gte("created_at", `${startDate}T00:00:00+05:30`)
      .lte("created_at", `${endDate}T23:59:59.999+05:30`),
    admin
      .from("monthly_package_entitlement_visits")
      .select("id, entitlement_id, booking_id, occurrence_id, status"),
    admin
      .from("monthly_package_entitlement_audit")
      .select("action"),
    admin
      .from("monthly_package_test_verified_payments")
      .select("provider_payment_id, amount_paise")
      .gte("verified_at", `${startDate}T00:00:00+05:30`)
      .lte("verified_at", `${endDate}T23:59:59.999+05:30`),
    admin
      .from("monthly_package_test_orders")
      .select("entitlement_id, provider_order_id, status"),
  ]);

  for (const result of [
    confirmed,
    cancelled,
    occurrences,
    cooks,
    completedOccurrence,
    completedLegacy,
    leavePending,
    leaveApproved,
    testOrders,
    packageEntitlements,
    packageVisits,
    packageAudit,
    packageVerifiedPayments,
    packageOrders,
  ]) {
    if (result.error)
      throw new Error("Unable to load analytics data.", { cause: result.error });
  }

  const cookRows = cooks.data ?? [];
  const occurrenceRows = occurrences.data ?? [];
  const paymentRows = testOrders.data ?? [];
  const entitlementRows = packageEntitlements.data ?? [];
  const packageVisitRows = packageVisits.data ?? [];
  const packageAuditRows = packageAudit.data ?? [];
  const packagePaymentRows = packageVerifiedPayments.data ?? [];
  const packageOrderRows = packageOrders.data ?? [];
  const activeEntitlements = entitlementRows.filter(
    (entitlement) =>
      entitlement.status === "active" || entitlement.status === "exhausted",
  );
  const entitlementIds = new Set(entitlementRows.map((entitlement) => entitlement.id));
  const orderEntitlementIds = new Set(
    packageOrderRows
      .map((order) => order.entitlement_id)
      .filter((id): id is string => Boolean(id)),
  );
  const mismatchCount =
    entitlementRows.filter(
      (entitlement) =>
        (entitlement.status === "active" && entitlement.payment_status !== "verified") ||
        (entitlement.payment_status === "verified" && !orderEntitlementIds.has(entitlement.id)),
    ).length +
    packageVisitRows.filter(
      (visit) =>
        !entitlementIds.has(visit.entitlement_id) ||
        (visit.status === "scheduled" && visit.booking_id === null),
    ).length;
  const metrics = {
    snapshot_date: today,
    confirmed_bookings: confirmed.count ?? 0,
    cancelled_bookings: cancelled.count ?? 0,
    future_dated_visits: occurrences.count ?? occurrenceRows.length,
    completed_occurrence_visits: completedOccurrence.count ?? 0,
    completed_legacy_visits: completedLegacy.count ?? 0,
    active_cooks: cookRows.filter((cook) => cook.is_active).length,
    inactive_cooks: cookRows.filter((cook) => !cook.is_active).length,
    eligible_cooks_today: 0,
    available_cooks_today: 0,
    assigned_cooks_today: new Set(
      occurrenceRows
        .map((occurrence) => occurrence.assigned_cook_id)
        .filter((cookId): cookId is string => Boolean(cookId)),
    ).size,
    pending_leave: leavePending.count ?? 0,
    approved_leave_today: leaveApproved.count ?? 0,
    test_payments_verified: paymentRows.length,
    test_payment_paise: paymentRows.reduce(
      (total, payment) => total + payment.amount_paise,
      0,
    ),
    package_purchases: entitlementRows.length,
    active_once_daily_packages: activeEntitlements.filter(
      (entitlement) => entitlement.frequency === "monthly_once",
    ).length,
    active_twice_daily_packages: activeEntitlements.filter(
      (entitlement) => entitlement.frequency === "monthly_twice",
    ).length,
    package_test_revenue_paise: packagePaymentRows.reduce(
      (total, payment) => total + payment.amount_paise,
      0,
    ),
    package_visits_used: entitlementRows.reduce(
      (total, entitlement) => total + entitlement.used_visits,
      0,
    ),
    package_visits_remaining: entitlementRows.reduce(
      (total, entitlement) => total + entitlement.remaining_visits,
      0,
    ),
    package_upcoming_expiries: entitlementRows.filter(
      (entitlement) =>
        entitlement.status === "active" &&
        entitlement.expiry_date >= startDate &&
        entitlement.expiry_date <= endDate,
    ).length,
    package_expired: entitlementRows.filter(
      (entitlement) => entitlement.status === "expired",
    ).length,
    package_customer_cancellations: packageAuditRows.filter(
      (audit) => audit.action === "customer_cancelled",
    ).length,
    package_service_restorations: packageAuditRows.filter(
      (audit) => audit.action === "restored",
    ).length,
    package_reconciliation_mismatches: mismatchCount,
    insufficient_history:
      (completedOccurrence.count ?? 0) +
        (completedLegacy.count ?? 0) <
      28,
  };

  const parsed = analyticsSchema.safeParse(metrics);
  if (!parsed.success)
    throw new Error("Analytics metrics contain invalid data.");

  try {
    const [capacity, classifications] = await Promise.all([
      admin.rpc("admin_workforce_capacity", { p_date: today }),
      admin.rpc("admin_hiring_classification", {
        p_start_date: today,
        p_days: 7,
        p_area_id: null,
      }),
    ]);
    if (!capacity.error && capacity.data) {
      let eligible = 0;
      let available = 0;
      for (const row of capacity.data) {
        const value = row.capacity as {
          eligible?: boolean;
          working_day?: boolean;
          configured?: boolean;
          within_capacity?: boolean;
          workload_known?: boolean;
        };
        if (value.eligible) eligible += 1;
        if (
          value.eligible &&
          value.working_day &&
          value.configured &&
          value.within_capacity &&
          value.workload_known
        )
          available += 1;
      }
      parsed.data.eligible_cooks_today = eligible;
      parsed.data.available_cooks_today = available;
    }
    return {
      ...parsed.data,
      hiring_classifications: classifications.error
        ? []
        : (classifications.data ?? []),
    };
  } catch {
    return { ...parsed.data, hiring_classifications: [] };
  }
}
