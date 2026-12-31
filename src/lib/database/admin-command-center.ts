import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { z } from "zod";

const metricsSchema = z.object({
  as_of_date: z.iso.date(),
  confirmed_parent_bookings: z.number().int().nonnegative(),
  future_dated_visits: z.number().int().nonnegative(),
  completed_occurrence_visits: z.number().int().nonnegative(),
  completed_legacy_visits: z.number().int().nonnegative(),
  unassigned_occurrences: z.number().int().nonnegative(),
  conflicting_occurrences: z.number().int().nonnegative(),
  active_cooks: z.number().int().nonnegative(),
  eligible_today: z.number().int().nonnegative(),
  available_today: z.number().int().nonnegative(),
  request_context_bookable_requests: z.number().int().nonnegative(),
  pending_leave: z.number().int().nonnegative(),
  approved_leave: z.number().int().nonnegative(),
  approved_leave_next_30: z.number().int().nonnegative(),
  locality_coverage_gaps: z.number().int().nonnegative(),
  forecast_7d_rows: z.number().int().nonnegative(),
  forecast_7d_shortages: z.number().int().nonnegative(),
  forecast_7d_insufficient: z.number().int().nonnegative(),
  forecast_7d_peak_required_cooks: z.number().int().nonnegative(),
  missing_or_missed_workflows: z.number().int().nonnegative(),
});
export type AdminCommandMetrics = z.infer<typeof metricsSchema>;

export async function loadAdminCommandMetrics(
  admin: SupabaseClient<Database>,
  today: string,
) {
  const { data, error } = await admin.rpc("admin_command_center_metrics", {
    p_today: today,
  });
  if (error)
    throw new Error("Unable to load the unified admin command center.", {
      cause: error,
    });
  const parsed = metricsSchema.safeParse(data);
  if (!parsed.success)
    throw new Error("Admin command-center metrics are invalid.");
  return parsed.data;
}
