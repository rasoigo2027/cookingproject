import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const constructor = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("razorpay", () => ({ default: constructor }));

import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";

describe("Razorpay server configuration", () => {
  beforeEach(() => {
    vi.stubEnv("RASOIGO_ENVIRONMENT", "staging");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    constructor.mockReset();
  });

  it("rejects live keys and missing secrets", () => {
    vi.stubEnv("RASOIGO_ENVIRONMENT", "staging");
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_live_Synthetic");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "synthetic-secret");
    expect(createRazorpayTestClient()).toBeNull();
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_Synthetic");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "");
    expect(createRazorpayTestClient()).toBeNull();
    expect(constructor).not.toHaveBeenCalled();
  });

  it("creates an SDK client only for a Test Mode key", () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_Synthetic");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "synthetic-secret");
    expect(createRazorpayTestClient()).toMatchObject({ keyId: "rzp_test_Synthetic" });
    expect(constructor).toHaveBeenCalledWith({
      key_id: "rzp_test_Synthetic",
      key_secret: "synthetic-secret",
    });
  });

  it("rejects Test Mode client creation outside staging", () => {
    vi.stubEnv("RASOIGO_ENVIRONMENT", "development");
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_Synthetic");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "synthetic-secret");
    expect(createRazorpayTestClient()).toBeNull();
    expect(constructor).not.toHaveBeenCalled();
  });

  it("uses the SDK to verify signatures for the stored order and payment", () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_Synthetic");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "synthetic-secret");
    const signature = createHmac("sha256", "synthetic-secret")
      .update("order_Test123|pay_Test123")
      .digest("hex");
    const config = createRazorpayTestClient();
    expect(config?.verifyPaymentSignature("order_Test123", "pay_Test123", signature)).toBe(true);
    expect(config?.verifyPaymentSignature("order_Other", "pay_Test123", signature)).toBe(false);
  });
});
