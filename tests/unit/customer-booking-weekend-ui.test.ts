import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/actions/customer-bookings", () => ({
  createCustomerBooking: vi.fn(),
  previewOneTimeQuote: vi.fn(),
  searchAvailableCooks: vi.fn(),
}));
vi.mock("server-only", () => ({}));

import { CustomerBookingForm } from "@/components/portals/customer-booking-form";
import { customerBookingRequestSchema } from "@/lib/validation/customer-booking";

describe("customer weekend presentation", () => {
  it("removes the separate Weekend option without removing weekly or monthly booking", () => {
    const html = renderToStaticMarkup(
      createElement(CustomerBookingForm, {
        addresses: [
          {
            id: "4af491a1-dcf1-4cba-9fc9-7f38a613a8f4",
            user_id: "customer",
            label: "Home",
            address_line_1: "Fixture address",
            address_line_2: null,
            landmark: null,
            city: "Pune",
            state: "Maharashtra",
            postal_code: "411001",
            service_area_id: null,
            is_default: true,
            created_at: "2030-01-01T00:00:00Z",
          },
        ],
        initialScheduleType: "recurring",
        selectedDishIds: [],
        selectedExtraIds: [],
        selectedMenuItems: [],
        meals: [],
        basePrices: { oneTime: 119, weekly: 1680, monthly: 4799 },
        enabledDurations: [60],
      }),
    );
    expect(html).toContain("Weekly Visit");
    expect(html).toContain("Monthly Visit");
    expect(html).not.toContain('value="weekends"');
    expect(html).not.toMatch(/>Weekends?</);
  });

  it.each(["2030-01-05", "2030-01-06"])(
    "keeps actual Saturday/Sunday one-time dates eligible: %s",
    (serviceDate) => {
      expect(
        customerBookingRequestSchema.safeParse({
          addressId: "4af491a1-dcf1-4cba-9fc9-7f38a613a8f4",
          partySize: 4,
          startTime: "09:00",
          frequency: "one_time",
          serviceDate,
          subscriptionStartDate: null,
          weeklySchedule: null,
        }).success,
      ).toBe(true);
    },
  );
});
