import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  from: vi.fn(),
  eq: vi.fn(),
  config: vi.fn(),
  status: vi.fn(),
  admin: vi.fn(),
  checkout: vi.fn(),
}));
vi.mock("@/lib/supabase/customer-session", () => ({
  requireCustomerSession: mocks.session,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/payments/razorpay-test", () => ({
  createRazorpayTestClient: mocks.config,
}));
vi.mock("@/lib/payments/razorpay-test-status", () => ({
  getRazorpayTestPaymentState: mocks.status,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/components/portals/portal-shell", async () => {
  const { createElement } = await import("react");
  return {
    PortalShell: ({ children }: { children: React.ReactNode }) =>
      createElement("main", null, children),
  };
});
vi.mock("@/components/portals/customer-payment-checkout", () => ({
  CustomerPaymentCheckout: (props: unknown) => {
    mocks.checkout(props);
    return null;
  },
}));

import CustomerPaymentPage from "@/app/(customer)/customer/bookings/[bookingId]/payment/page";

const bookingId = "d18c0000-0000-4000-8000-000000000010";
const booking = {
  id: bookingId,
  cook_name: "Test Cook",
  schedule_type: "one_time",
  service_date: "2027-01-03",
  start_time: "09:00:00",
  end_time: "10:30:00",
  service_duration_minutes: 90,
  selected_items: [
    {
      id: "d18c0000-0000-4000-8000-000000000020",
      kind: "dish",
      name: "Vegetable curry",
      dietaryType: "vegetarian",
    },
  ],
  status: "confirmed",
};
const quote = {
  base_price: 119,
  per_visit_price: 179,
  total: 179,
  currency: "INR",
  frequency: "one_time",
  visit_count: 1,
  service_duration_minutes: 90,
  confirmed_at: "2026-12-30T00:00:00Z",
};
const unpaid = {
  status: "unpaid",
  holdStatus: null,
  expiresAt: null,
  serverNow: "2026-12-30T00:00:00Z",
};
let bookingResult: {
  data: typeof booking | null;
  error: { code: string } | null;
};
let quoteResult: { data: typeof quote | null; error: { code: string } | null };

beforeEach(() => {
  vi.clearAllMocks();
  bookingResult = { data: { ...booking }, error: null };
  quoteResult = { data: { ...quote }, error: null };
  mocks.session.mockResolvedValue({
    supabase: { from: mocks.from },
    userId: "customer",
  });
  mocks.config.mockReturnValue({ keyId: "rzp_test_Fixture" });
  mocks.status.mockResolvedValue(unpaid);
  mocks.admin.mockReturnValue({});
  mocks.from.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: (key: string, value: string) => {
        mocks.eq(table, key, value);
        return query;
      },
      maybeSingle: () =>
        Promise.resolve(
          table === "customer_bookings" ? bookingResult : quoteResult,
        ),
    };
    return query;
  });
});

async function render() {
  return renderToStaticMarkup(
    await CustomerPaymentPage({ params: Promise.resolve({ bookingId }) }),
  );
}

describe("customer test payment page", () => {
  it("shows the immutable quote and menu, scopes reads to the customer, and never creates an order on load", async () => {
    const html = await render();
    expect(html).toContain("₹179");
    expect(html).toContain("₹60");
    expect(html).toContain("Vegetable curry");
    expect(html).toContain('aria-label="Vegetarian"');
    expect(html).toContain("Test Mode only");
    expect(html).toContain("Taxes and fees are not finalized");
    expect(mocks.eq).toHaveBeenCalledWith(
      "customer_bookings",
      "customer_id",
      "customer",
    );
    expect(mocks.eq).toHaveBeenCalledWith(
      "booking_quotes",
      "customer_id",
      "customer",
    );
    expect(mocks.checkout).toHaveBeenCalledWith({
      bookingId,
      initialPayment: unpaid,
      unavailableReason: null,
    });
  });

  it("still renders the saved price when secrets are unavailable", async () => {
    mocks.config.mockReturnValue(null);
    expect(await render()).toContain("₹179");
    expect(mocks.checkout).toHaveBeenCalledWith(
      expect.objectContaining({
        unavailableReason: expect.stringContaining("not configured"),
      }),
    );
  });

  it("does not disclose bookings belonging to another customer", async () => {
    bookingResult.data = null;
    await expect(render()).rejects.toThrow("NOT_FOUND");
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it.each(["missing", "recurring", "cancelled", "changed"])(
    "blocks a %s booking or quote",
    async (scenario) => {
      if (scenario === "missing") quoteResult.data = null;
      if (scenario === "recurring")
        bookingResult.data = { ...booking, schedule_type: "recurring" };
      if (scenario === "cancelled")
        bookingResult.data = { ...booking, status: "cancelled" };
      if (scenario === "changed")
        quoteResult.data = { ...quote, service_duration_minutes: 60 };
      await render();
      expect(mocks.checkout).toHaveBeenCalledWith(
        expect.objectContaining({
          unavailableReason: expect.any(String),
        }),
      );
    },
  );

  it("uses saved verified and review statuses instead of query-string success flags", async () => {
    mocks.status.mockResolvedValueOnce({ ...unpaid, status: "verified" });
    await render();
    expect(mocks.checkout).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialPayment: { ...unpaid, status: "verified" },
      }),
    );
    mocks.status.mockResolvedValueOnce({
      ...unpaid,
      status: "review_required",
    });
    await render();
    expect(mocks.checkout).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialPayment: { ...unpaid, status: "review_required" },
      }),
    );
  });

  it("allows status recovery, but not a fresh payment, for an expired cancelled booking", async () => {
    bookingResult.data = { ...booking, status: "cancelled" };
    const expired = {
      ...unpaid,
      status: "expired",
      holdStatus: "expired",
      expiresAt: "2026-12-30T00:02:00Z",
      serverNow: "2026-12-30T00:03:00Z",
    };
    mocks.status.mockResolvedValueOnce(expired);
    await render();
    expect(mocks.checkout).toHaveBeenLastCalledWith({
      bookingId,
      initialPayment: expired,
      unavailableReason: null,
    });
  });

  it("surfaces database errors instead of showing an unpaid price fallback", async () => {
    quoteResult.error = { code: "42501" };
    await expect(render()).rejects.toThrow(
      "Unable to load your saved service price",
    );
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
});
