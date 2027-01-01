import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  createAdmin: vi.fn(),
  razorpay: vi.fn(),
}));

vi.mock("@/lib/supabase/customer-session", () => ({
  requireCustomerSession: mocks.session,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdmin,
}));
vi.mock("@/lib/payments/razorpay-test", () => ({
  createRazorpayTestClient: mocks.razorpay,
}));

import {
  createMonthlyPackagePurchase,
  verifyMonthlyPackagePayment,
} from "@/app/actions/monthly-package-purchase";

const packageInput = {
  addressId: "d3000000-0000-4000-8000-000000000001",
  cookId: "d3000000-0000-4000-8000-000000000002",
  frequency: "monthly_once" as const,
  startDate: "2030-01-05",
  weeklyOff: 7,
  startTimes: ["09:00"],
  durations: [60],
  partySize: 3,
  assignmentMode: "choose" as const,
  selectedItems: [
    {
      kind: "dish" as const,
      id: "d3000000-0000-4000-8000-000000000003",
      name: "Aloo Paratha",
      dietaryType: "vegetarian" as const,
    },
  ],
};

const verificationInput = {
  entitlementId: "d3000000-0000-4000-8000-000000000004",
  orderId: "order_PackageFixture",
  paymentId: "pay_PackageFixture",
  signature: "a".repeat(64),
};

function setupVerification(options: {
  payment?: Record<string, unknown>;
  entitlement?: Record<string, unknown> | null;
  order?: Record<string, unknown> | null;
  signatureValid?: boolean;
  activationStatus?: string;
} = {}) {
  const payment = {
    id: verificationInput.paymentId,
    entity: "payment",
    order_id: verificationInput.orderId,
    amount: 349900,
    currency: "INR",
    status: "captured",
    captured: true,
    amount_refunded: 0,
    refund_status: null,
    ...options.payment,
  };
  const entitlement = options.entitlement === undefined
    ? { id: verificationInput.entitlementId, customer_id: "customer", amount_paise: 349900, currency: "INR" }
    : options.entitlement;
  const order = options.order === undefined
    ? { provider_order_id: verificationInput.orderId, amount_paise: 349900, currency: "INR" }
    : options.order;
  const fetch = vi.fn().mockResolvedValue(payment);
  const verifyPaymentSignature = vi.fn().mockReturnValue(options.signatureValid ?? true);
  const rpc = vi.fn().mockResolvedValue({ data: options.activationStatus ?? "active", error: null });
  const customerFilter = vi.fn(() => ({
    maybeSingle: vi.fn().mockResolvedValue({
      data: entitlement,
      error: null,
    }),
  }));
  const from = vi.fn((table: string) => ({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        eq: table === "monthly_package_entitlements"
          ? customerFilter
          : vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({ data: order, error: null }),
            })),
      })),
    })),
  }));
  mocks.createAdmin.mockReturnValue({ from, rpc });
  mocks.razorpay.mockReturnValue({
    keyId: "rzp_test_Fixture",
    verifyPaymentSignature,
    client: { payments: { fetch } },
  });
  return { rpc, fetch, customerFilter };
}

describe("monthly package purchase", () => {
  beforeEach(() => {
    mocks.session.mockReset().mockResolvedValue({ userId: "customer" });
  });

  it("creates an immutable package entitlement and Razorpay Test Mode order", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: 7, error: null })
      .mockResolvedValueOnce({
        data: {
          entitlement_id: "d3000000-0000-4000-8000-000000000004",
          amount_paise: 349900,
          currency: "INR",
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{
          outcome: "claimed",
          amount_paise: 349900,
          currency: "INR",
          receipt: "rg_package_fixture",
          claim_id: "d3000000-0000-4000-8000-000000000005",
          provider_order_id: null,
        }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });
    const createOrder = vi.fn().mockResolvedValue({
      id: "order_PackageFixture",
      amount: 349900,
      currency: "INR",
      receipt: "rg_package_fixture",
      status: "created",
    });
    mocks.createAdmin.mockReturnValue({ rpc });
    mocks.razorpay.mockReturnValue({
      keyId: "rzp_test_Fixture",
      client: { orders: { create: createOrder } },
    });
    const result = await createMonthlyPackagePurchase(packageInput);
    expect(result).toMatchObject({
      entitlementId: "d3000000-0000-4000-8000-000000000004",
      orderId: "order_PackageFixture",
      amount: 349900,
      currency: "INR",
    });
    expect(rpc).toHaveBeenCalledWith(
      "create_monthly_package_entitlement",
      expect.objectContaining({
        p_frequency: "monthly_once",
        p_party_size: 3,
      }),
    );
  });

  it("refuses activation unless the fetched payment is captured", async () => {
    mocks.razorpay.mockReturnValue({
      keyId: "rzp_test_Fixture",
      verifyPaymentSignature: vi.fn().mockReturnValue(true),
      client: {
        payments: {
          fetch: vi.fn().mockResolvedValue({
            id: "pay_PackageFixture",
            entity: "payment",
            order_id: "order_PackageFixture",
            amount: 349900,
            currency: "INR",
            status: "failed",
            captured: false,
            amount_refunded: 0,
            refund_status: null,
          }),
        },
      },
    });
    const from = vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({
              data:
                table === "monthly_package_entitlements"
                  ? {
                      id: "d3000000-0000-4000-8000-000000000004",
                      customer_id: "customer",
                      amount_paise: 349900,
                      currency: "INR",
                    }
                  : {
                      provider_order_id: "order_PackageFixture",
                      amount_paise: 349900,
                      currency: "INR",
                    },
              error: null,
            }),
          })),
        })),
      })),
    }));
    mocks.createAdmin.mockReturnValue({ from, rpc: vi.fn() });
    const result = await verifyMonthlyPackagePayment({
      entitlementId: "d3000000-0000-4000-8000-000000000004",
      orderId: "order_PackageFixture",
      paymentId: "pay_PackageFixture",
      signature: "a".repeat(64),
    });
    expect(result.status).toBe("review_required");
  });

  it("activates only a matching captured payment", async () => {
    const { rpc } = setupVerification();
    const result = await verifyMonthlyPackagePayment(verificationInput);
    expect(result.status).toBe("verified");
    expect(rpc).toHaveBeenCalledWith(
      "activate_monthly_package_payment",
      expect.objectContaining({
        p_customer_id: "customer",
        p_entitlement_id: verificationInput.entitlementId,
        p_order_id: verificationInput.orderId,
        p_payment_id: verificationInput.paymentId,
        p_amount_paise: 349900,
      }),
    );
  });

  it.each([
    ["different payment", { id: "pay_Other" }],
    ["wrong entity", { entity: "order" }],
    ["wrong amount", { amount: 349901 }],
    ["wrong currency", { currency: "USD" }],
    ["uncaptured payment", { status: "authorized", captured: false }],
    ["refunded payment", { amount_refunded: 1 }],
    ["unknown refund state", { refund_status: undefined }],
  ])("rejects a provider response with %s", async (_description, payment) => {
    const { rpc } = setupVerification({ payment });
    const result = await verifyMonthlyPackagePayment(verificationInput);
    expect(result.status).toBe("review_required");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects an invalid signature before fetching or activating", async () => {
    const { rpc, fetch } = setupVerification({ signatureValid: false });
    const result = await verifyMonthlyPackagePayment(verificationInput);
    expect(result.status).toBe("error");
    expect(fetch).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects an entitlement not owned by the customer", async () => {
    const { rpc, fetch, customerFilter } = setupVerification({ entitlement: null });
    const result = await verifyMonthlyPackagePayment(verificationInput);
    expect(result.status).toBe("error");
    expect(customerFilter).toHaveBeenCalledWith("customer_id", "customer");
    expect(fetch).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not report verification for a non-active RPC result", async () => {
    setupVerification({ activationStatus: "cancelled" });
    const result = await verifyMonthlyPackagePayment(verificationInput);
    expect(result.status).toBe("review_required");
  });
});
