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
  insufficient_history: z.boolean(),
});

export type AdminAnalytics = z.infer<typeof analyticsSchema>;

export async function loadAdminAnalytics(
  admin: SupabaseClient<Database>,
  today: string,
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
  ]) {
    if (result.error)
      throw new Error("Unable to load analytics data.", { cause: result.error });
  }

  const cookRows = cooks.data ?? [];
  const occurrenceRows = occurrences.data ?? [];
  const paymentRows = testOrders.data ?? [];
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
