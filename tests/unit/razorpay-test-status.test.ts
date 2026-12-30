import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

vi.mock("server-only", () => ({}));
import {
  getRazorpayTestPaymentState,
  getRazorpayTestPaymentStatus,
} from "@/lib/payments/razorpay-test-status";

const payments = {
  data: [] as { provider_payment_id: string }[],
  error: null as null | { code: string },
};
const reviews = {
  data: [] as { id: number }[],
  error: null as null | { code: string },
};
const eq = vi.fn();
const neq = vi.fn();
const from = vi.fn();
const rpc = vi.fn();
const admin = createClient<Database>(
  "http://127.0.0.1:1",
  "synthetic-test-key",
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  },
);
vi.spyOn(admin, "from").mockImplementation(from);
vi.spyOn(admin, "rpc").mockImplementation(rpc);

function client() {
  return admin;
}

beforeEach(() => {
  vi.clearAllMocks();
  payments.data = [];
  payments.error = null;
  reviews.data = [];
  reviews.error = null;
  rpc.mockResolvedValue({ data: [], error: null });
  from.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: (key: string, value: string) => {
        eq(key, value);
        return query;
      },
      neq: (key: string, value: string) => {
        neq(key, value);
        return query;
      },
      limit: () =>
        Promise.resolve(
          table === "razorpay_test_verified_payments" ? payments : reviews,
        ),
    };
    return query;
  });
});

describe("saved Razorpay test payment status", () => {
  it("scopes both reads to the booking and customer, excluding definitive failures", async () => {
    expect(
      await getRazorpayTestPaymentStatus(client(), "booking", "customer"),
    ).toBe("unpaid");
    expect(eq).toHaveBeenCalledWith("booking_id", "booking");
    expect(eq).toHaveBeenCalledWith("customer_id", "customer");
    expect(eq).toHaveBeenCalledTimes(4);
    expect(neq).toHaveBeenCalledWith("reason", "provider_failed");
  });

  it("recovers verified status after a page reload", async () => {
    payments.data = [{ provider_payment_id: "pay_Fixture" }];
    expect(
      await getRazorpayTestPaymentStatus(client(), "booking", "customer"),
    ).toBe("verified");
  });

  it("prioritizes unresolved reviews and multiple payments over success", async () => {
    payments.data = [{ provider_payment_id: "pay_Fixture" }];
    reviews.data = [{ id: 1 }];
    expect(
      await getRazorpayTestPaymentStatus(client(), "booking", "customer"),
    ).toBe("review_required");
    reviews.data = [];
    payments.data.push({ provider_payment_id: "pay_Another" });
    expect(
      await getRazorpayTestPaymentStatus(client(), "booking", "customer"),
    ).toBe("review_required");
  });

  it.each(["payments", "reviews"])(
    "does not treat a %s lookup failure as unpaid",
    async (source) => {
      (source === "payments" ? payments : reviews).error = { code: "42501" };
      await expect(
        getRazorpayTestPaymentStatus(client(), "booking", "customer"),
      ).rejects.toThrow("Unable to confirm");
    },
  );

  it("expires the owned hold before reading saved payment status", async () => {
    rpc.mockResolvedValueOnce({
      data: [
        {
          status: "expired",
          expires_at: "2026-12-30T00:02:00Z",
          server_now: "2026-12-30T00:02:01Z",
        },
      ],
      error: null,
    });
    expect(
      await getRazorpayTestPaymentState(admin, "booking", "customer"),
    ).toEqual({
      status: "expired",
      holdStatus: "expired",
      expiresAt: "2026-12-30T00:02:00Z",
      serverNow: "2026-12-30T00:02:01Z",
    });
    expect(rpc).toHaveBeenCalledWith("get_razorpay_test_payment_hold", {
      p_booking_id: "booking",
      p_customer_id: "customer",
    });
  });

  it("keeps late payments under review instead of reporting booking success", async () => {
    payments.data = [{ provider_payment_id: "pay_Late" }];
    reviews.data = [{ id: 1 }];
    rpc.mockResolvedValueOnce({
      data: [
        {
          status: "expired",
          expires_at: "2026-12-30T00:02:00Z",
          server_now: "2026-12-30T00:03:00Z",
        },
      ],
      error: null,
    });
    expect(
      await getRazorpayTestPaymentState(admin, "booking", "customer"),
    ).toMatchObject({ status: "review_required", holdStatus: "expired" });
  });

  it("does not turn a failed hold lookup into a new payment opportunity", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    await expect(
      getRazorpayTestPaymentState(admin, "booking", "customer"),
    ).rejects.toThrow("payment window");
    expect(from).not.toHaveBeenCalled();
  });
});
