import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ summaries: vi.fn() }));
vi.mock("@/lib/database/booking-payments", () => ({
  listBookingPaymentSummaries: mocks.summaries,
}));

import { AdminCustomerPayments } from "@/components/portals/admin-customer-payments";
import { AdminPaymentTabs } from "@/components/portals/admin-payment-tabs";
import type { Database } from "@/types/database";

const order = {
  booking_id: "booking-one",
  customer_id: "customer",
  provider_order_id: "order_One",
  amount_paise: 17900,
  currency: "INR",
  created_at: "2026-12-30T16:00:00Z",
};

function database(orders = [order], fail = false) {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (fail)
      return new Response(JSON.stringify({ message: "Read failed" }), {
        status: 500,
      });
    const from = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const profiles = url.pathname.endsWith("customer_profiles");
    const data = profiles
      ? [{ user_id: "customer", full_name: "Test Customer" }]
      : orders.slice(from, from + limit);
    return new Response(JSON.stringify(data), {
      headers: {
        "Content-Type": "application/json",
        "Content-Range": `*/${profiles ? 1 : orders.length}`,
      },
    });
  });
  return {
    admin: createClient<Database>("http://localhost:54321", "test-key", {
      global: { fetch: fetcher },
    }),
    fetcher,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.summaries.mockImplementation(async (ids: string[]) =>
    Object.fromEntries(
      ids.map((id) => [
        id,
        {
          status: "paid",
          payments: [
            {
              booking_id: id,
              provider_payment_id: "pay_Verified",
              provider_order_id: "order_One",
              amount_paise: 17900,
              currency: "INR",
              verified_at: order.created_at,
            },
          ],
          reviewReferences: [],
        },
      ]),
    ),
  );
});

describe("admin customer payments", () => {
  it("shows a verified reference, amount and booking/order identifiers without payout actions", async () => {
    const { admin } = database();
    const html = renderToStaticMarkup(
      await AdminCustomerPayments({ admin, page: 1 }),
    );
    expect(html).toContain("Test Customer");
    expect(html).toContain("₹179");
    expect(html).toContain("pay_Verified");
    expect(html).toContain("booking-one");
    expect(html).toContain("order_One");
    expect(html).toContain("Test Mode");
    expect(html).toContain("no real money");
    expect(html).toContain('method="get"');
    expect(html).not.toContain("Record payout");
    expect(mocks.summaries).toHaveBeenCalledWith(["booking-one"], admin);
  });

  it("shows a helpful empty state rather than a blank table", async () => {
    const { admin, fetcher } = database([]);
    const html = renderToStaticMarkup(
      await AdminCustomerPayments({ admin, page: 1 }),
    );
    expect(html).toContain("No online payment orders yet");
    expect(html).toContain("Refresh payments");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("clamps out-of-range pages and preserves the customer tab in pagination", async () => {
    const orders = Array.from({ length: 21 }, (_, index) => ({
      ...order,
      booking_id: `booking-${index}`,
    }));
    const { admin } = database(orders);
    const html = renderToStaticMarkup(
      await AdminCustomerPayments({ admin, page: 999 }),
    );
    expect(html).toContain("Page 2 of 2");
    expect(html).toContain("/admin/payments?view=customer&amp;paymentPage=1");
    expect(mocks.summaries).toHaveBeenCalledWith(["booking-20"], admin);
  });

  it("surfaces read failures instead of claiming there are no payments", async () => {
    const { admin } = database([], true);
    await expect(AdminCustomerPayments({ admin, page: 1 })).rejects.toThrow(
      "Unable to load customer payments",
    );
  });

  it("keeps the existing payouts route while providing a separate customer tab", () => {
    const html = renderToStaticMarkup(
      createElement(AdminPaymentTabs, { current: "customer" }),
    );
    expect(html).toContain('href="/admin/payments?view=customer"');
    expect(html).toContain('href="/admin/payments"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Payouts &amp; collections");
  });
});
