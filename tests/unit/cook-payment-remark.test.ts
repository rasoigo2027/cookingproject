import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CookScheduleBooking } from "@/lib/database/cook-bookings";

const mocks = vi.hoisted(() => ({ summaries: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/database/booking-payments", () => ({
  listBookingPaymentSummaries: mocks.summaries,
}));
vi.mock("@/app/actions/cook-visits", () => ({
  markCookVisitArrived: vi.fn(),
}));

import { CookSchedule } from "@/components/portals/cook-schedule";

const booking: CookScheduleBooking = {
  id: "assigned-booking",
  address_id: "address",
  schedule_type: "one_time",
  recurrence_frequency: null,
  service_date: "2030-01-05",
  subscription_start_date: null,
  weekdays: null,
  start_time: "09:00:00",
  end_time: "10:30:00",
  party_size: 3,
  selected_items: [],
  status: "confirmed",
  created_at: "2026-12-30T16:00:00Z",
  address: null,
  visits: [],
  destination: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.summaries.mockResolvedValue({
    "assigned-booking": {
      status: "paid",
      payments: [{ provider_payment_id: "pay_CookVerified" }],
      reviewReferences: [],
    },
  });
});

describe("cook booking payment remarks", () => {
  it("loads only authorized schedule booking IDs and displays the saved payment reference", async () => {
    const element = await CookSchedule({
      bookings: [booking],
      occurrenceVisits: [],
    });
    const html = renderToStaticMarkup(element);
    expect(mocks.summaries).toHaveBeenCalledWith(["assigned-booking"]);
    expect(html).toContain("Paid");
    expect(html).toContain("Test Mode");
    expect(html).toContain("pay_CookVerified");
  });

  it("does not hide payment-read failures behind an unpaid remark", async () => {
    mocks.summaries.mockRejectedValueOnce(new Error("Payment read failed"));
    await expect(
      CookSchedule({ bookings: [booking], occurrenceVisits: [] }),
    ).rejects.toThrow("Payment read failed");
  });
});
