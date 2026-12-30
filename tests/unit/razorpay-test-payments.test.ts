import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const fetchPayment = vi.hoisted(() => vi.fn());
const verifySignature = vi.hoisted(() => vi.fn());
const requireCustomerSession = vi.hoisted(() => vi.fn());
const createRazorpayTestClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/customer-session", () => ({ requireCustomerSession }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/payments/razorpay-test", () => ({ createRazorpayTestClient }));

import { verifyRazorpayTestPayment } from "@/app/actions/razorpay-test-payments";

const bookingId = "d18e0000-0000-4000-8000-000000000010";
const customerId = "d18e0000-0000-4000-8000-000000000001";
const keyId = "rzp_test_Fixture123";
const orderId = "order_PaymentFixture1";
const paymentId = "pay_Fixture1";
const signature = "a".repeat(64);
const input = { bookingId, orderId, paymentId, signature };
const context = { provider_order_id: orderId, amount_paise: 20000, currency: "INR" };
const captured = {
  id: paymentId,
  entity: "payment",
  order_id: orderId,
  amount: 20000,
  currency: "INR",
  status: "captured",
  captured: true,
  amount_refunded: 0,
  refund_status: null,
};

describe("Razorpay test payment verification", () => {
  beforeEach(() => {
    rpc.mockReset();
    fetchPayment.mockReset().mockResolvedValue(captured);
    verifySignature.mockReset().mockReturnValue(true);
    requireCustomerSession.mockReset().mockResolvedValue({ userId: customerId });
    createRazorpayTestClient.mockReset().mockReturnValue({
      keyId,
      verifyPaymentSignature: verifySignature,
      client: { payments: { fetch: fetchPayment } },
    });
  });

  it("verifies the stored order and provider response before recording captured evidence", async () => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: "verified", error: null });
    expect(await verifyRazorpayTestPayment(input)).toEqual({ status: "verified" });
    expect(rpc).toHaveBeenNthCalledWith(1, "get_razorpay_test_payment_context", {
      p_booking_id: bookingId, p_customer_id: customerId, p_order_id: orderId, p_key_id: keyId,
    });
    expect(verifySignature).toHaveBeenCalledWith(orderId, paymentId, signature);
    expect(fetchPayment).toHaveBeenCalledWith(paymentId);
    expect(rpc).toHaveBeenNthCalledWith(2, "record_razorpay_test_verified_payment", {
      p_booking_id: bookingId, p_customer_id: customerId, p_order_id: orderId, p_key_id: keyId,
      p_payment_id: paymentId, p_amount_paise: 20000, p_currency: "INR",
    });
  });

  it("requires a customer session and rejects extra client-supplied financial data", async () => {
    requireCustomerSession.mockRejectedValueOnce(new Error("not authenticated"));
    await expect(verifyRazorpayTestPayment(input)).rejects.toThrow("not authenticated");
    expect(await verifyRazorpayTestPayment({ ...input, amount: 1, customerId: "other" }))
      .toMatchObject({ status: "error" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a wrong order before signature verification or provider access", async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "error" });
    expect(verifySignature).not.toHaveBeenCalled();
    expect(fetchPayment).not.toHaveBeenCalled();
  });

  it("rejects invalid signatures without contacting the provider", async () => {
    rpc.mockResolvedValueOnce({ data: [context], error: null });
    verifySignature.mockReturnValueOnce(false);
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "error" });
    expect(fetchPayment).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed signatures before database or provider access", async () => {
    expect(await verifyRazorpayTestPayment({ ...input, signature: "invalid" }))
      .toMatchObject({ status: "error" });
    expect(rpc).not.toHaveBeenCalled();
    expect(fetchPayment).not.toHaveBeenCalled();
  });

  it("does not expose errors raised by signature verification", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      rpc.mockResolvedValueOnce({ data: [context], error: null });
      verifySignature.mockImplementationOnce(() => { throw new Error("synthetic secret detail"); });
      expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "error" });
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic secret detail");
      expect(fetchPayment).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("does not verify a provider-reported failure", async () => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: "recorded", error: null });
    fetchPayment.mockResolvedValueOnce({ ...captured, status: "failed", captured: false });
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "error" });
    expect(rpc).toHaveBeenLastCalledWith("record_razorpay_test_payment_review", expect.objectContaining({
      p_reason: "provider_failed",
    }));
    expect(rpc).not.toHaveBeenCalledWith("record_razorpay_test_verified_payment", expect.anything());
  });

  it("flags a failed status that contradicts an earlier verified capture", async () => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: "review_required", error: null });
    fetchPayment.mockResolvedValueOnce({ ...captured, status: "failed", captured: false });
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "review_required" });
    expect(rpc).toHaveBeenLastCalledWith("record_razorpay_test_payment_review", expect.objectContaining({
      p_reason: "provider_failed",
    }));
  });

  it.each([
    ["wrong amount", { ...captured, amount: 19999 }, "provider_mismatch"],
    ["wrong order", { ...captured, order_id: "order_Other" }, "provider_mismatch"],
    ["wrong payment", { ...captured, id: "pay_Other" }, "provider_mismatch"],
    ["wrong currency", { ...captured, currency: "USD" }, "provider_mismatch"],
    ["malformed response", null, "provider_mismatch"],
    ["contradictory failed status", { ...captured, status: "failed" }, "provider_mismatch"],
    ["not captured", { ...captured, status: "authorized", captured: false }, "provider_not_captured"],
    ["refunded", { ...captured, amount_refunded: 1, refund_status: "partial" }, "refund_state_unknown"],
    ["missing refund data", { ...captured, amount_refunded: undefined }, "refund_state_unknown"],
  ])("requires review for %s", async (_label, payment, reason) => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: "review_required", error: null });
    fetchPayment.mockResolvedValueOnce(payment);
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "review_required" });
    expect(rpc).toHaveBeenLastCalledWith("record_razorpay_test_payment_review", expect.objectContaining({
      p_booking_id: bookingId, p_customer_id: customerId, p_payment_id: paymentId, p_reason: reason,
    }));
    expect(rpc).not.toHaveBeenCalledWith("record_razorpay_test_verified_payment", expect.anything());
  });

  it("records uncertain provider errors without logging the response", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      rpc
        .mockResolvedValueOnce({ data: [context], error: null })
        .mockResolvedValueOnce({ data: "review_required", error: null });
      fetchPayment.mockRejectedValueOnce(new Error("synthetic sensitive provider detail"));
      expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "review_required" });
      expect(rpc).toHaveBeenLastCalledWith("record_razorpay_test_payment_review", expect.objectContaining({
        p_reason: "provider_unavailable",
      }));
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic sensitive provider detail");
    } finally {
      log.mockRestore();
    }
  });

  it("does not claim reconciliation was recorded if its write fails", async () => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "P0001" } });
    fetchPayment.mockRejectedValueOnce(new Error("synthetic network error"));
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "error" });
    expect(rpc).not.toHaveBeenCalledWith("record_razorpay_test_verified_payment", expect.anything());
  });

  it("keeps a previously disputed or conflicting payment in review", async () => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: "review_required", error: null });
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "review_required" });
  });

  it("surfaces database failure instead of claiming verification", async () => {
    rpc
      .mockResolvedValueOnce({ data: [context], error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "P0001" } });
    expect(await verifyRazorpayTestPayment(input)).toMatchObject({ status: "error" });
  });
});
