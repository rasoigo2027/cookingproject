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

describe("monthly package purchase", () => {
  beforeEach(() => {
    mocks.session.mockReset().mockResolvedValue({ userId: "customer" });
  });

  it("creates an immutable package entitlement and Razorpay Test Mode order", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: 7, error: null })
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
});
