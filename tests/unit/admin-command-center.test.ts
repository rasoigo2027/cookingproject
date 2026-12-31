import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { loadAdminCommandMetrics } from "@/lib/database/admin-command-center";

describe("admin command-center metrics", () => {
  it("validates the read-only RPC result and preserves parent/occurrence distinctions", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        as_of_date: "2030-01-05",
        confirmed_parent_bookings: 12,
        future_dated_visits: 34,
        completed_occurrence_visits: 8,
        completed_legacy_visits: 5,
        unassigned_occurrences: 3,
        conflicting_occurrences: 2,
        active_cooks: 20,
        eligible_today: 16,
        available_today: 14,
        request_context_bookable_requests: 9,
        pending_leave: 4,
        approved_leave: 6,
        approved_leave_next_30: 2,
        locality_coverage_gaps: 1,
        forecast_7d_rows: 21,
        forecast_7d_shortages: 3,
        forecast_7d_insufficient: 18,
        forecast_7d_peak_required_cooks: 10,
        missing_or_missed_workflows: 1,
      },
      error: null,
    });
    const metrics = await loadAdminCommandMetrics(
      { rpc } as unknown as SupabaseClient<Database>,
      "2030-01-05",
    );
    expect(rpc).toHaveBeenCalledWith("admin_command_center_metrics", {
      p_today: "2030-01-05",
    });
    expect(metrics.confirmed_parent_bookings).toBe(12);
    expect(metrics.future_dated_visits).toBe(34);
    expect(metrics.completed_occurrence_visits).toBe(8);
    expect(metrics.completed_legacy_visits).toBe(5);
  });

  it("rejects missing or malformed metrics instead of fabricating zeros", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    await expect(
      loadAdminCommandMetrics(
        { rpc } as unknown as SupabaseClient<Database>,
        "2030-01-05",
      ),
    ).rejects.toThrow("Admin command-center metrics are invalid");
  });
});
