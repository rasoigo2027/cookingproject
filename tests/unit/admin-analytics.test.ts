import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { loadAdminAnalytics } from "@/lib/database/admin-analytics";

function result(data: unknown, count: number | null = null) {
  return { data, count, error: null };
}

describe("admin analytics", () => {
  it("uses real record counts and labels insufficient history", async () => {
    const from = vi.fn((table: string) => {
      if (table === "customer_bookings")
        return {
          select: vi.fn(() => ({
            eq: vi.fn((_column: string, status: string) =>
              Promise.resolve(result([], status === "confirmed" ? 12 : 3)),
            ),
          })),
        };
      if (table === "cook_profiles")
        return {
          select: vi.fn(() =>
            result([{ id: "1", is_active: true }, { id: "2", is_active: false }], 2),
          ),
        };
      if (table === "booking_visits")
        return {
          select: vi.fn(() => ({
            not: vi.fn(() => ({
              not: vi.fn().mockResolvedValue(result([], 5)),
              is: vi.fn().mockResolvedValue(result([], 5)),
            })),
            is: vi.fn(() => ({
              not: vi.fn().mockResolvedValue(result([], 5)),
            })),
          })),
        };
      if (table === "cook_leave_requests")
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              eq: vi.fn().mockResolvedValue(result([], 2)),
              mockResolvedValue: vi.fn().mockResolvedValue(result([], 2)),
            })),
          })),
        };
      if (table === "razorpay_test_verified_payments")
        return {
          select: vi.fn().mockResolvedValue(
            result([{ provider_payment_id: "pay_1", amount_paise: 17900 }]),
          ),
        };
      if (table === "booking_occurrences")
        return {
          select: vi.fn(() => ({
            gte: vi.fn(() => ({
              neq: vi.fn().mockResolvedValue(result([{ id: "1", assigned_cook_id: "cook" }], 1)),
            })),
          })),
        };
      if (
        table === "monthly_package_entitlements" ||
        table === "monthly_package_test_verified_payments"
      )
        return {
          select: vi.fn(() => ({
            gte: vi.fn(() => ({
              lte: vi.fn().mockResolvedValue(result([])),
            })),
          })),
        };
      if (
        table === "monthly_package_entitlement_visits" ||
        table === "monthly_package_entitlement_audit" ||
        table === "monthly_package_test_orders"
      )
        return { select: vi.fn().mockResolvedValue(result([])) };
      throw new Error(`Unexpected table ${table}`);
    });
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const admin = { from, rpc } as unknown as SupabaseClient<Database>;
    const analytics = await loadAdminAnalytics(admin, "2030-01-05");
    expect(analytics.confirmed_bookings).toBe(12);
    expect(analytics.cancelled_bookings).toBe(3);
    expect(analytics.future_dated_visits).toBe(1);
    expect(analytics.active_cooks).toBe(1);
    expect(analytics.inactive_cooks).toBe(1);
    expect(analytics.test_payment_paise).toBe(17900);
    expect(analytics.insufficient_history).toBe(true);
  });
});
