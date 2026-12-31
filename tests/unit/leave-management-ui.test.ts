import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/types/database";

vi.mock("@/app/actions/cook-leave", () => ({
  submitCookLeave: vi.fn(),
  reviewCookLeave: vi.fn(),
  previewCookLeave: vi.fn(),
  overrideCookLeave: vi.fn(),
  cancelCookLeave: vi.fn(),
  cancelAdminLeave: vi.fn(),
}));
vi.mock("@/app/actions/customer-sign-out", () => ({ signOutPortal: vi.fn() }));
import { CookLeave } from "@/components/portals/cook-leave";
import { AdminLeave } from "@/components/portals/admin-leave";
import { AdminLeaveDecision } from "@/components/portals/admin-leave-decision";

const request: Database["public"]["Tables"]["cook_leave_requests"]["Row"] = {
  id: "ed300000-0000-4000-8000-000000000002",
  request_group_id: "ed300000-0000-4000-8000-000000000002",
  cook_id: "ed300000-0000-4000-8000-000000000004",
  leave_date: "2040-05-10",
  start_time: "00:00:00",
  end_time: "24:00:00",
  full_day: true,
  reason: null,
  status: "approved",
  created_at: "2040-01-01T00:00:00Z",
  reviewed_at: "2040-01-02T00:00:00Z",
  reviewed_by: "admin",
  review_note: null,
  cancelled_at: null,
  cancelled_by: null,
  leave_days: 1,
  paid_days: 1,
  unpaid_days: 0,
  entitlement_status: "classified",
};
describe("leave management UI", () => {
  it("keeps approved cancellation admin-only and exposes optional reason and date ranges", () => {
    const html = renderToStaticMarkup(
      createElement(CookLeave, { requests: [request] }),
    );
    expect(html).toContain("Through date (inclusive)");
    expect(html).toContain("Reason (optional)");
    expect(html).toContain("Recorded paid days: 1");
    expect(html).not.toContain(">Cancel leave<");
    expect(html).toContain("Only an admin can cancel");
  });
  it("requires a staffing and entitlement preview before approval", () => {
    const html = renderToStaticMarkup(
      createElement(AdminLeaveDecision, { id: request.id }),
    );
    expect(html).toContain("Preview staffing and entitlement");
    expect(html).toMatch(/value="approved"[^>]*disabled/);
  });
  it("renders a historical month calendar with locality, entitlement and audit records", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      const rows = path.endsWith("/cook_leave_requests")
        ? [request]
        : path.endsWith("/cook_profiles")
          ? [{ id: request.cook_id, display_name: "Fixture cook" }]
          : path.endsWith("/service_areas")
            ? [{ id: "area", name: "Fixture locality" }]
            : path.endsWith("/cook_service_areas")
              ? [{ cook_id: request.cook_id, service_area_id: "area" }]
              : path.endsWith("/cook_leave_audit")
                ? [
                    {
                      id: 1,
                      leave_id: request.id,
                      actor_id: "admin",
                      action: "approved",
                      created_at: request.reviewed_at,
                      note: null,
                      details: {},
                    },
                  ]
                : [];
      return Response.json(rows);
    });
    const admin = createClient<Database>(
      "https://database.example.test",
      "test",
      {
        global: { fetch },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    const html = renderToStaticMarkup(
      await AdminLeave({
        admin,
        searchParams: Promise.resolve({ month: "2040-05" }),
      }),
    );
    expect(html).toContain("May 2040");
    expect(html).toContain("Fixture locality");
    expect(html).toContain("Paid: 1 days");
    expect(html).toContain("Audit history (1)");
  });
});
