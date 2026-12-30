import { createClient } from "@supabase/supabase-js";
import Razorpay from "razorpay";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/types/database";

const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  session: vi.fn(),
  config: vi.fn(),
  admin: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/payments/razorpay-test-status", () => ({
  getRazorpayTestPaymentState: mocks.state,
}));
vi.mock("@/lib/supabase/customer-session", () => ({
  requireCustomerSession: mocks.session,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/payments/razorpay-test", () => ({
  createRazorpayTestClient: mocks.config,
}));

import {
  recoverRazorpayTestPayment,
  recoverRazorpayTestWebhookPayment,
} from "@/lib/payments/razorpay-test-recovery";
import { checkRazorpayTestPayment } from "@/app/actions/razorpay-test-recovery";

const bookingId = "d18f0000-0000-4000-8000-000000000010";
const customerId = "d18f0000-0000-4000-8000-000000000001";
const orderId = "order_RecoveryFixture";
const keyId = "rzp_test_RecoveryFixture";
const unpaid = {
  status: "unpaid",
  holdStatus: "pending",
  expiresAt: "2026-12-30T00:02:00Z",
  serverNow: "2026-12-30T00:00:00Z",
};
const stored = {
  booking_id: bookingId,
  customer_id: customerId,
  provider_order_id: orderId,
  amount_paise: 20000,
  currency: "INR",
  receipt: "rg_recovery",
  status: "created",
  key_id: keyId,
};
const providerOrder = {
  id: orderId,
  entity: "order",
  amount: 20000,
  currency: "INR",
  receipt: stored.receipt,
  status: "created",
  amount_paid: 0,
  amount_due: 20000,
};
const captured = {
  id: "pay_RecoveryFixture",
  entity: "payment",
  order_id: orderId,
  amount: 20000,
  currency: "INR",
  status: "captured",
  captured: true,
  amount_refunded: 0,
  refund_status: null,
};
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
const razorpay = {
  keyId,
  client: new Razorpay({ key_id: keyId, key_secret: "synthetic-test-secret" }),
  verifyPaymentSignature: () => true,
};
const from = vi.fn();
const eq = vi.fn();
const rpc = vi.fn();
const fetchOrder = vi.fn();
const fetchPayments = vi.fn();
vi.spyOn(admin, "from").mockImplementation(from);
vi.spyOn(admin, "rpc").mockImplementation(rpc);
vi.spyOn(razorpay.client.orders, "fetch").mockImplementation(fetchOrder);
vi.spyOn(razorpay.client.orders, "fetchPayments").mockImplementation(
  fetchPayments,
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.mockReset().mockResolvedValue(unpaid);
  mocks.session.mockResolvedValue({ userId: customerId });
  mocks.config.mockReturnValue(razorpay);
  mocks.admin.mockReturnValue(admin);
  from.mockReset().mockImplementation(() => {
    const query = {
      select: () => query,
      eq: (key: string, value: string) => {
        eq(key, value);
        return query;
      },
      maybeSingle: () => Promise.resolve({ data: stored, error: null }),
    };
    return query;
  });
  fetchOrder.mockReset().mockResolvedValue(providerOrder);
  fetchPayments
    .mockReset()
    .mockResolvedValue({ entity: "collection", count: 0, items: [] });
  rpc.mockReset().mockImplementation((name: string) => {
    if (name === "record_razorpay_test_verified_payment") {
      mocks.state.mockResolvedValue({
        ...unpaid,
        status: "verified",
        holdStatus: "paid",
      });
      return Promise.resolve({ data: "verified", error: null });
    }
    mocks.state.mockResolvedValue({ ...unpaid, status: "review_required" });
    return Promise.resolve({ data: "review_required", error: null });
  });
});

function capture(payments = [captured]) {
  fetchOrder.mockResolvedValue({
    ...providerOrder,
    status: "paid",
    amount_paid: 20000,
    amount_due: 0,
  });
  fetchPayments.mockResolvedValue({
    entity: "collection",
    count: payments.length,
    items: payments,
  });
}
const recover = () =>
  recoverRazorpayTestPayment(admin, razorpay, bookingId, customerId);

describe("durable Test Mode payment recovery", () => {
  it("recovers a captured payment without a browser signature and records only server-owned references", async () => {
    capture();
    expect(await recover()).toMatchObject({
      status: "verified",
      holdStatus: "paid",
    });
    expect(fetchOrder).toHaveBeenCalledWith(orderId);
    expect(fetchPayments).toHaveBeenCalledWith(orderId);
    expect(eq).toHaveBeenCalledWith("booking_id", bookingId);
    expect(eq).toHaveBeenCalledWith("customer_id", customerId);
    expect(rpc).toHaveBeenCalledWith("record_razorpay_test_verified_payment", {
      p_booking_id: bookingId,
      p_customer_id: customerId,
      p_order_id: orderId,
      p_key_id: keyId,
      p_payment_id: captured.id,
      p_amount_paise: 20000,
      p_currency: "INR",
    });
  });

  it("returns an unpaid saved order only when the provider confirms no in-flight or captured payments", async () => {
    expect(await recover()).toEqual(unpaid);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps authorized payments pending without a permanent review or a second checkout", async () => {
    fetchPayments.mockResolvedValue({
      entity: "collection",
      count: 1,
      items: [{ ...captured, status: "authorized", captured: false }],
    });
    expect(await recover()).toMatchObject({ status: "pending" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("permits retry of the same order after a definitive failed attempt", async () => {
    fetchPayments.mockResolvedValue({
      entity: "collection",
      count: 1,
      items: [{ ...captured, status: "failed", captured: false }],
    });
    expect(await recover()).toEqual(unpaid);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports provider outages explicitly without making transient uncertainty permanent", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fetchPayments.mockRejectedValueOnce(
        new Error("sensitive provider detail"),
      );
      expect(await recover()).toMatchObject({
        status: "pending",
        message: expect.any(String),
      });
      expect(rpc).not.toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain(
        "sensitive provider detail",
      );
    } finally {
      log.mockRestore();
    }
  });

  it.each(["amount", "receipt", "count", "paid_without_capture"])(
    "never claims success or allows another payment for inconsistent %s data",
    async (scenario) => {
      if (scenario === "amount")
        fetchOrder.mockResolvedValue({ ...providerOrder, amount: 1 });
      if (scenario === "receipt")
        fetchOrder.mockResolvedValue({ ...providerOrder, receipt: "other" });
      if (scenario === "count")
        fetchPayments.mockResolvedValue({
          entity: "collection",
          count: 1,
          items: [],
        });
      if (scenario === "paid_without_capture")
        fetchOrder.mockResolvedValue({ ...providerOrder, status: "paid" });
      expect(await recover()).toMatchObject({ status: "pending" });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each(["refunded", "wrong_order", "wrong_amount", "missing_refund_state"])(
    "preserves a %s payment for review",
    async (scenario) => {
      const payment = { ...captured };
      if (scenario === "refunded") payment.amount_refunded = 100;
      if (scenario === "wrong_order") payment.order_id = "order_Other";
      if (scenario === "wrong_amount") payment.amount = 1;
      capture([payment]);
      if (scenario === "missing_refund_state")
        fetchPayments.mockResolvedValue({
          entity: "collection",
          count: 1,
          items: [{ ...captured, refund_status: undefined }],
        });
      expect(await recover()).toMatchObject({ status: "review_required" });
      expect(rpc).not.toHaveBeenCalledWith(
        "record_razorpay_test_verified_payment",
        expect.anything(),
      );
    },
  );

  it("does not select a convenient payment from multiple captured attempts", async () => {
    capture([captured, { ...captured, id: "pay_Another" }]);
    expect(await recover()).toMatchObject({ status: "review_required" });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      "record_razorpay_test_payment_review",
      expect.anything(),
    );
  });

  it("retains a late captured payment for review without reviving an expired reservation", async () => {
    const expired = { ...unpaid, status: "expired", holdStatus: "expired" };
    mocks.state.mockResolvedValueOnce(expired);
    capture();
    rpc.mockImplementationOnce(() => {
      mocks.state.mockResolvedValue({ ...expired, status: "review_required" });
      return Promise.resolve({ data: "review_required", error: null });
    });
    expect(await recover()).toMatchObject({
      status: "review_required",
      holdStatus: "expired",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      "record_razorpay_test_verified_payment",
      expect.anything(),
    );
  });

  it.each(["verified", "review_required"])(
    "does not overwrite an existing %s result",
    async (status) => {
      mocks.state.mockResolvedValue({ ...unpaid, status });
      expect(await recover()).toMatchObject({ status });
      expect(from).not.toHaveBeenCalled();
      expect(fetchOrder).not.toHaveBeenCalled();
    },
  );

  it("fails explicitly if recovered evidence cannot be saved", async () => {
    capture();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    await expect(recover()).rejects.toThrow("save the recovered");
  });

  it("resolves signed webhook order ownership only from the saved Test Mode key and order", async () => {
    capture();
    expect(
      await recoverRazorpayTestWebhookPayment(admin, razorpay, orderId),
    ).toMatchObject({ status: "verified" });
    expect(eq).toHaveBeenCalledWith("provider_order_id", orderId);
    expect(eq).toHaveBeenCalledWith("key_id", keyId);
    expect(mocks.state).toHaveBeenCalledWith(admin, bookingId, customerId);
  });
});

describe("authenticated recovery action", () => {
  it("uses the current customer and never accepts client payment status or identity", async () => {
    expect(
      await checkRazorpayTestPayment({
        bookingId,
        customerId: "other",
        status: "verified",
      }),
    ).toHaveProperty("error");
    expect(from).not.toHaveBeenCalled();
    expect(await checkRazorpayTestPayment({ bookingId })).toEqual({
      payment: unpaid,
    });
    expect(mocks.state).toHaveBeenCalledWith(admin, bookingId, customerId);
  });

  it("requires a customer session before recovery", async () => {
    mocks.session.mockRejectedValueOnce(new Error("not authenticated"));
    await expect(checkRazorpayTestPayment({ bookingId })).rejects.toThrow(
      "not authenticated",
    );
    expect(mocks.state).not.toHaveBeenCalled();
  });
});
