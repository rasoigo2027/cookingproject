import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const createOrder = vi.hoisted(() => vi.fn());
const requireCustomerSession = vi.hoisted(() => vi.fn());
const createRazorpayTestClient = vi.hoisted(() => vi.fn());
const getRazorpayTestPaymentStatus = vi.hoisted(() => vi.fn());
const recoverRazorpayTestPayment = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/customer-session", () => ({ requireCustomerSession }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/payments/razorpay-test", () => ({ createRazorpayTestClient }));
vi.mock("@/lib/payments/razorpay-test-status", () => ({
  getRazorpayTestPaymentStatus,
}));
vi.mock("@/lib/payments/razorpay-test-recovery", () => ({
  recoverRazorpayTestPayment,
}));

import { createRazorpayTestOrder } from "@/app/actions/razorpay-test-orders";

const bookingId = "d18c0000-0000-4000-8000-000000000010";
const customerId = "d18c0000-0000-4000-8000-000000000001";
const claimId = "d18c0000-0000-4000-8000-000000000030";
const receipt = "rg_d18c0000000040008000000000000010";
const keyId = "rzp_test_Fixture123";
const orderId = "order_TestFixture001";
const claimed = {
  outcome: "claimed",
  amount_paise: 20000,
  currency: "INR",
  receipt,
  claim_id: claimId,
  provider_order_id: null,
};
const created = {
  ...claimed,
  outcome: "created",
  claim_id: null,
  provider_order_id: orderId,
};

describe("Razorpay test order creation", () => {
  beforeEach(() => {
    rpc.mockReset();
    createOrder.mockReset().mockResolvedValue({
      id: orderId,
      amount: 20000,
      currency: "INR",
      receipt,
      status: "created",
    });
    requireCustomerSession
      .mockReset()
      .mockResolvedValue({ userId: customerId });
    getRazorpayTestPaymentStatus.mockReset().mockResolvedValue("unpaid");
    recoverRazorpayTestPayment
      .mockReset()
      .mockResolvedValue({ status: "unpaid" });
    createRazorpayTestClient.mockReset().mockReturnValue({
      keyId,
      client: { orders: { create: createOrder } },
    });
  });

  it("uses the verified customer and quoted paise, and returns only public order details", async () => {
    rpc
      .mockResolvedValueOnce({ data: [claimed], error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: [created], error: null });
    const result = await createRazorpayTestOrder({ bookingId });
    expect(result).toEqual({ orderId, amount: 20000, currency: "INR", keyId });
    expect(rpc).toHaveBeenNthCalledWith(1, "reserve_razorpay_test_order", {
      p_booking_id: bookingId,
      p_customer_id: customerId,
      p_key_id: keyId,
    });
    expect(createOrder).toHaveBeenCalledWith({
      amount: 20000,
      currency: "INR",
      receipt,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "complete_razorpay_test_order", {
      p_booking_id: bookingId,
      p_customer_id: customerId,
      p_claim_id: claimId,
      p_provider_order_id: orderId,
      p_amount_paise: 20000,
      p_currency: "INR",
      p_receipt: receipt,
    });
  });

  it("rejects client-supplied amounts and actors before database access", async () => {
    expect(
      await createRazorpayTestOrder({
        bookingId,
        amount: 1,
        customerId: "other",
      }),
    ).toHaveProperty("error");
    expect(rpc).not.toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it("requires a customer session and eligible owned booking", async () => {
    requireCustomerSession.mockRejectedValueOnce(
      new Error("not authenticated"),
    );
    await expect(createRazorpayTestOrder({ bookingId })).rejects.toThrow(
      "not authenticated",
    );
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001" } });
    expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
      "error",
    );
    expect(createOrder).not.toHaveBeenCalled();
  });

  it("does not reserve an order if Test Mode configuration is missing", async () => {
    createRazorpayTestClient.mockReturnValueOnce(null);
    expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
      "error",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reuses a saved order and never creates another provider order", async () => {
    rpc.mockResolvedValueOnce({ data: [created], error: null });
    expect(await createRazorpayTestOrder({ bookingId })).toEqual({
      orderId,
      amount: 20000,
      currency: "INR",
      keyId,
    });

    expect(createOrder).not.toHaveBeenCalled();
    expect(recoverRazorpayTestPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      bookingId,
      customerId,
    );
  });

  it.each(["pending", "verified", "expired", "review_required"])(
    "does not reopen an existing order when recovery returns %s",
    async (status) => {
      rpc.mockResolvedValueOnce({ data: [created], error: null });
      recoverRazorpayTestPayment.mockResolvedValueOnce({ status });
      expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
        "error",
      );
      expect(createOrder).not.toHaveBeenCalled();
    },
  );

  it.each(["verified", "review_required"])(
    "does not reopen checkout for a %s payment",
    async (status) => {
      getRazorpayTestPaymentStatus.mockResolvedValueOnce(status);
      expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
        "error",
      );
      expect(getRazorpayTestPaymentStatus).toHaveBeenCalledWith(
        expect.anything(),
        bookingId,
        customerId,
      );
      expect(rpc).not.toHaveBeenCalled();
      expect(createOrder).not.toHaveBeenCalled();
    },
  );

  it("fails closed when the saved payment status cannot be read", async () => {
    getRazorpayTestPaymentStatus.mockRejectedValueOnce(
      new Error("status unavailable"),
    );
    await expect(createRazorpayTestOrder({ bookingId })).rejects.toThrow(
      "status unavailable",
    );
    expect(createOrder).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["creating", "unknown"])(
    "does not retry a %s provider outcome",
    async (outcome) => {
      rpc.mockResolvedValueOnce({
        data: [{ ...claimed, outcome, claim_id: null }],
        error: null,
      });
      expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
        "error",
      );
      expect(createOrder).not.toHaveBeenCalled();
    },
  );

  it("marks provider failures unknown without logging provider errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      rpc
        .mockResolvedValueOnce({ data: [claimed], error: null })
        .mockResolvedValueOnce({ data: null, error: null });
      createOrder.mockRejectedValueOnce(new Error("sensitive provider detail"));
      expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
        "error",
      );
      expect(rpc).toHaveBeenLastCalledWith("mark_razorpay_test_order_unknown", {
        p_booking_id: bookingId,
        p_customer_id: customerId,
        p_claim_id: claimId,
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain(
        "sensitive provider detail",
      );
    } finally {
      log.mockRestore();
    }
  });

  it("blocks inconsistent provider data and saves no order id", async () => {
    rpc
      .mockResolvedValueOnce({ data: [claimed], error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    createOrder.mockResolvedValueOnce({
      id: orderId,
      amount: 1,
      currency: "INR",
      receipt,
      status: "created",
    });
    expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
      "error",
    );
    expect(rpc).toHaveBeenLastCalledWith(
      "mark_razorpay_test_order_unknown",
      expect.anything(),
    );
    expect(rpc).not.toHaveBeenCalledWith(
      "complete_razorpay_test_order",
      expect.anything(),
    );
  });

  it("does not return an order when eligibility changes during creation", async () => {
    rpc
      .mockResolvedValueOnce({ data: [claimed], error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "P0001" } });
    expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
      "error",
    );
    expect(rpc).toHaveBeenCalledWith(
      "complete_razorpay_test_order",
      expect.anything(),
    );
  });

  it("keeps an uncertain database completion blocked from retries", async () => {
    rpc
      .mockResolvedValueOnce({ data: [claimed], error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "P0001" } })
      .mockResolvedValueOnce({ data: null, error: null });
    expect(await createRazorpayTestOrder({ bookingId })).toHaveProperty(
      "error",
    );
    expect(rpc).toHaveBeenLastCalledWith(
      "mark_razorpay_test_order_unknown",
      expect.anything(),
    );
  });
});
