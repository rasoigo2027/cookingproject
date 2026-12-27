import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BookingReviewSummary } from "@/components/portals/booking-review-summary";
import type { CustomerAddress } from "@/lib/database/customer-addresses";

const address: CustomerAddress = {
  id: "address",
  user_id: "customer",
  label: "Home",
  address_line_1: "Example road",
  address_line_2: null,
  landmark: null,
  city: "Pune",
  state: "Maharashtra",
  postal_code: "411014",
  service_area_id: null,
  is_default: true,
  created_at: "2026-01-01T00:00:00Z",
};

function renderReview(frequency: "one_time" | "monthly") {
  return renderToStaticMarkup(
    createElement(BookingReviewSummary, {
      address,
      frequency,
      serviceDate: "2026-12-30",
      subscriptionStartDate: "2026-12-30",
      weeklySchedule: null,
      firstRecurringVisitDate: "2026-12-30",
      startTime: "09:00",
      endTime: "10:00",
      partySize: 1,
      durationMinutes: 60,
      menuItems: [],
      cookName: null,
      autoAssigned: true,
      pricing: {
        name: "Service",
        description: "",
        originalPrice: 229,
        launchPrice: 119,
      },
      isPending: false,
      onConfirm: vi.fn(),
      onEdit: vi.fn(),
    }),
  );
}

describe("booking price review", () => {
  it("labels the current price as an unsaved estimate without an unconfigured discount", () => {
    const html = renderReview("one_time");
    expect(html).toContain("Estimated service price");
    expect(html).toContain("₹119");
    expect(html).not.toContain("₹229");
    expect(html).toContain("This estimate is not saved with your booking");
    expect(html).toContain("Taxes and fees are not");
    expect(html).toContain("Groceries are provided by you");
  });

  it("does not present the existing monthly visit as a daily package", () => {
    expect(renderReview("monthly")).toContain(
      "This is one visit per month, not a 26- or 52-visit package.",
    );
  });
});
