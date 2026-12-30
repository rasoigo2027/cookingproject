import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin";
import {
  listBookingPaymentSummaries,
  type BookingPaymentSummary,
} from "@/lib/database/booking-payments";
import { BookingPaymentRemark } from "@/components/portals/booking-payment-remark";
import type { Database } from "@/types/database";

const verified = {
  booking_id: "paid",
  provider_payment_id: "pay_Verified",
  provider_order_id: "order_Verified",
  amount_paise: 17900,
  currency: "INR",
  verified_at: "2026-12-30T16:00:00Z",
};

function database(tables: Record<string, unknown[]> = {}, fail?: string) {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").at(-1) ?? "";
    if (fail === table)
      return new Response(JSON.stringify({ message: "Read failed" }), {
        status: 500,
      });
    const from = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 500);
    return new Response(
      JSON.stringify((tables[table] ?? []).slice(from, from + limit)),
      { headers: { "Content-Type": "application/json" } },
    );
  });
  const client = createClient<Database>("http://localhost:54321", "test-key", {
    global: { fetch: fetcher },
  });
  return { client, fetcher };
}

describe("booking payment remarks", () => {
  it("uses only verified payments, scopes every read and keeps unverified holds unpaid", async () => {
    const { client, fetcher } = database({
      razorpay_test_verified_payments: [verified],
      razorpay_test_booking_holds: [
        { booking_id: "paid", status: "paid" },
        { booking_id: "pending", status: "pending" },
        { booking_id: "expired", status: "expired" },
      ],
    });
    const summaries = await listBookingPaymentSummaries(
      ["paid", "pending", "expired", "legacy"],
      client,
    );
    expect(summaries.paid.status).toBe("paid");
    expect(summaries.pending.status).toBe("pending");
    expect(summaries.expired.status).toBe("expired");
    expect(summaries.legacy.status).toBe("unpaid");
    for (const [input] of fetcher.mock.calls) {
      expect(new URL(String(input)).searchParams.get("booking_id")).toBe(
        "in.(paid,pending,expired,legacy)",
      );
    }
    const reviewUrl = fetcher.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((url) => url.pathname.endsWith("razorpay_test_payment_reviews"));
    expect(reviewUrl?.searchParams.get("reason")).toBe("neq.provider_failed");
    const html = renderToStaticMarkup(
      createElement(BookingPaymentRemark, { payment: summaries.paid }),
    );
    expect(html).toContain("Paid");
    expect(html).toContain("Test Mode");
    expect(html).toContain("Payment reference:");
    expect(html).toContain("pay_Verified");
  });

  it("gives reviews precedence over capture, and never labels conflicting or late captures paid", async () => {
    const { client } = database({
      razorpay_test_verified_payments: [
        verified,
        { ...verified, booking_id: "late" },
        { ...verified, booking_id: "duplicate" },
        {
          ...verified,
          booking_id: "duplicate",
          provider_payment_id: "pay_Another",
        },
      ],
      razorpay_test_payment_reviews: [
        { booking_id: "paid", provider_payment_id: "pay_Verified" },
      ],
      razorpay_test_booking_holds: [
        { booking_id: "paid", status: "paid" },
        { booking_id: "late", status: "expired" },
        { booking_id: "missing", status: "paid" },
      ],
    });
    const summaries = await listBookingPaymentSummaries(
      ["paid", "late", "duplicate", "missing"],
      client,
    );
    expect(Object.values(summaries).map((summary) => summary.status)).toEqual([
      "review_required",
      "review_required",
      "review_required",
      "review_required",
    ]);
    const html = renderToStaticMarkup(
      createElement(BookingPaymentRemark, { payment: summaries.paid }),
    );
    expect(html).toContain("Payment needs review");
    expect(html.match(/pay_Verified/g)).toHaveLength(1);
    expect(html).not.toContain(">Paid");
  });

  it("fails explicitly rather than showing unpaid when any source is unavailable", async () => {
    for (const table of [
      "razorpay_test_verified_payments",
      "razorpay_test_payment_reviews",
      "razorpay_test_booking_holds",
    ]) {
      const { client } = database({}, table);
      await expect(
        listBookingPaymentSummaries(["paid"], client),
      ).rejects.toThrow("Unable to load booking payment remarks");
    }
  });

  it("reads every review page so a blocker beyond the first page is not missed", async () => {
    const { client, fetcher } = database({
      razorpay_test_verified_payments: [verified],
      razorpay_test_payment_reviews: [
        ...Array.from({ length: 500 }, (_, index) => ({
          booking_id: "other",
          provider_payment_id: `pay_Review${index}`,
        })),
        { booking_id: "paid", provider_payment_id: "pay_Verified" },
      ],
    });
    const summaries = await listBookingPaymentSummaries(
      ["paid", "other"],
      client,
    );
    expect(summaries.paid.status).toBe("review_required");
    expect(
      fetcher.mock.calls.some(
        ([input]) =>
          new URL(String(input)).searchParams.get("offset") === "500",
      ),
    ).toBe(true);
  });

  it("does not query or create a service client for an empty authorized booking list", async () => {
    const { client, fetcher } = database();
    expect(await listBookingPaymentSummaries([], client)).toEqual({});
    expect(fetcher).not.toHaveBeenCalled();
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("rejects unexpected booking IDs instead of exposing unrelated payment data", async () => {
    const { client } = database({
      razorpay_test_verified_payments: [verified],
    });
    await expect(
      listBookingPaymentSummaries(["different"], client),
    ).rejects.toThrow("Unexpected booking in payment records");
  });

  it.each(["pending", "expired", "unpaid"] as const)(
    "never labels %s paid or invents a reference",
    (status) => {
      const payment: BookingPaymentSummary = {
        status,
        payments: [],
        reviewReferences: [],
      };
      const html = renderToStaticMarkup(
        createElement(BookingPaymentRemark, { payment }),
      );
      expect(html).not.toContain(">Paid");
      expect(html).not.toContain("Payment reference:");
    },
  );
});
