import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireCookSession: vi.fn(),
  createAdminClient: vi.fn(),
  getServiceBasePrices: vi.fn(),
}));
vi.mock("@/lib/supabase/cook-session", () => ({
  requireCookSession: mocks.requireCookSession,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));
vi.mock("@/lib/service-pricing-settings", () => ({
  getServiceBasePrices: mocks.getServiceBasePrices,
}));
vi.mock("@/components/portals/portal-shell", () => ({
  PortalShell: ({ children }: { children: React.ReactNode }) => children,
}));
import { CookEarnings } from "@/components/portals/cook-earnings";

const booking = {
  id: "booking-1",
  customer_id: "customer-1",
  address_id: "address-1",
  cook_id: "original",
  cook_name: "Original",
  cuisine: null,
  party_size: 2,
  schedule_type: "recurring",
  recurrence_frequency: "weekly",
  service_date: null,
  subscription_start_date: "2020-01-06",
  weekdays: [1, 2],
  start_time: "09:00:00",
  end_time: "10:00:00",
  service_duration_minutes: 60,
  optional_duration_selected: false,
  assignment_mode: "choose",
  selected_items: [],
  status: "confirmed",
  created_at: "2020-01-01T00:00:00Z",
};
const visits = [
  {
    booking_id: booking.id,
    service_date: "2020-01-06",
    started_at: "2020-01-06T03:30:00Z",
    completed_at: "2020-01-06T04:30:00Z",
    completed_by_cook_id: "original",
  },
  {
    booking_id: booking.id,
    service_date: "2020-01-07",
    started_at: "2020-01-07T03:30:00Z",
    completed_at: "2020-01-07T04:30:00Z",
    completed_by_cook_id: "replacement",
  },
];

function setup(userId: "original" | "replacement") {
  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "customer_bookings") {
        return {
          select: () => ({
            eq: () =>
              Promise.resolve({
                data: userId === "original" ? [booking] : [],
                error: null,
              }),
            in: () => Promise.resolve({ data: [booking], error: null }),
          }),
        };
      }
      if (table === "booking_occurrence_assignments") {
        return {
          select: () => ({
            eq: () => ({
              eq: () =>
                Promise.resolve({
                  data:
                    userId === "replacement"
                      ? [{ booking_id: booking.id }]
                      : [],
                  error: null,
                }),
            }),
          }),
        };
      }
      if (table === "booking_visits") {
        return {
          select: () => ({
            in: () => ({
              not: () => Promise.resolve({ data: visits, error: null }),
            }),
          }),
        };
      }
      if (table === "cook_payouts") {
        return {
          select: () => ({
            eq: () => ({
              order: () => Promise.resolve({ data: [], error: null }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    }),
  };
  mocks.requireCookSession.mockResolvedValue({ supabase, userId });
  mocks.createAdminClient.mockReturnValue({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data:
                table === "platform_settings"
                  ? { numeric_value: 65 }
                  : { verified_visits_from: "2019-01-01T00:00:00Z" },
              error: null,
            }),
        }),
      }),
    }),
  });
  mocks.getServiceBasePrices.mockResolvedValue({
    oneTime: 180,
    weekly: 2000,
    monthly: 5000,
  });
}

describe("reassigned occurrence earnings", () => {
  it.each(["original", "replacement"] as const)(
    "credits only the completed visit attributed to the %s cook",
    async (cook) => {
      setup(cook);
      const html = renderToStaticMarkup(await CookEarnings());
      expect(html).toContain("₹650");
      expect(html).toContain("1 visit");
      expect(html).not.toContain("₹1,300");
    },
  );
});
