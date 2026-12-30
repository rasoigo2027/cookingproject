import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const requireAdminSession = vi.hoisted(() => vi.fn());
const recoverWebhook = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/supabase/admin-session", () => ({ requireAdminSession }));
vi.mock("@/lib/payments/razorpay-test-recovery", () => ({
  recoverRazorpayTestWebhookPayment: recoverWebhook,
}));

import { POST } from "@/app/api/webhooks/razorpay/test/route";
import { listRazorpayTestWebhookReviews } from "@/app/actions/admin-razorpay-webhook-reviews";

const secret = "synthetic-webhook-secret";
const body = JSON.stringify(
  {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_Fixture1",
          order_id: "order_Fixture1",
          amount: 20000,
          currency: "INR",
          status: "captured",
          captured: true,
          email: "private-fixture@example.test",
        },
      },
    },
  },
  null,
  2,
);

function request(raw = body, signature?: string, eventId = "evt_Fixture1") {
  return new Request("https://example.test/api/webhooks/razorpay/test", {
    method: "POST",
    headers: {
      "x-razorpay-event-id": eventId,
      "x-razorpay-signature":
        signature ?? createHmac("sha256", secret).update(raw).digest("hex"),
    },
    body: raw,
  });
}

describe("Razorpay test webhook", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: "matched", error: null });
    requireAdminSession.mockReset().mockResolvedValue({ admin: { rpc } });
    recoverWebhook.mockReset().mockResolvedValue(null);
    vi.stubEnv("RASOIGO_ENVIRONMENT", "staging");
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_Fixture");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "synthetic-api-secret");
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", secret);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("verifies the raw body and sends only bounded references to the database", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "process_razorpay_test_webhook",
      expect.objectContaining({
        p_event_id: "evt_Fixture1",
        p_event_type: "payment.captured",
        p_order_id: "order_Fixture1",
        p_payment_id: "pay_Fixture1",
        p_amount_paise: 20000,
        p_currency: "INR",
        p_status: "captured",
        p_captured: true,
      }),
    );
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(
      "private-fixture@example.test",
    );
    expect(recoverWebhook).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "order_Fixture1",
    );
  });

  it.each([
    ["missing webhook secret", "RAZORPAY_WEBHOOK_SECRET", ""],
    ["API secret reused", "RAZORPAY_WEBHOOK_SECRET", "synthetic-api-secret"],
    ["live key", "RAZORPAY_KEY_ID", "rzp_live_Fixture"],
    ["non-staging environment", "RASOIGO_ENVIRONMENT", "production"],
  ])("fails closed for %s", async (_label, name, value) => {
    vi.stubEnv(name, value);
    expect((await POST(request())).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
    expect(recoverWebhook).not.toHaveBeenCalled();
  });

  it.each(["pending", "unpaid"])(
    "retries a signed capture while provider recovery is %s without creating a permanent review",
    async (status) => {
      recoverWebhook.mockResolvedValueOnce({ status });
      expect((await POST(request())).status).toBe(503);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("asks the provider to retry if trusted recovery cannot be persisted", async () => {
    recoverWebhook.mockRejectedValueOnce(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects invalid signatures without writing an event", async () => {
    expect((await POST(request(body, "a".repeat(64)))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects missing event identifiers and oversized bodies", async () => {
    expect((await POST(request(body, undefined, ""))).status).toBe(400);
    expect((await POST(request("x".repeat(256 * 1024 + 1)))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["duplicate", "review_required", "conflict", "ignored"])(
    "acknowledges a persisted %s result without claiming payment",
    async (result) => {
      rpc.mockResolvedValueOnce({ data: result, error: null });
      const response = await POST(request());
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
    },
  );

  it("routes signed malformed payloads to review without logging the body", async () => {
    rpc.mockResolvedValueOnce({ data: "review_required", error: null });
    expect((await POST(request("{"))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "process_razorpay_test_webhook",
      expect.objectContaining({
        p_event_type: "invalid.payload",
        p_order_id: null,
        p_payment_id: null,
      }),
    );
  });

  it("passes unknown event types to the database for idempotent retention", async () => {
    rpc.mockResolvedValueOnce({ data: "ignored", error: null });
    expect(
      (await POST(request(JSON.stringify({ event: "other.event" })))).status,
    ).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "process_razorpay_test_webhook",
      expect.objectContaining({
        p_event_type: "other.event",
      }),
    );
  });

  it("marks an inconsistent paid-order event for database review", async () => {
    const raw = JSON.stringify({
      event: "order.paid",
      payload: {
        order: {
          entity: {
            id: "order_Fixture1",
            amount: 20000,
            amount_paid: 20000,
            currency: "INR",
            status: "paid",
          },
        },
        payment: {
          entity: {
            id: "pay_Fixture1",
            order_id: "order_Other",
            amount: 20000,
            currency: "INR",
            status: "captured",
            captured: true,
          },
        },
      },
    });
    rpc.mockResolvedValueOnce({ data: "review_required", error: null });
    expect((await POST(request(raw))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "process_razorpay_test_webhook",
      expect.objectContaining({ p_status: null }),
    );
  });

  it("returns an explicit failure if persistence fails", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001" } });
    expect((await POST(request())).status).toBe(503);
  });

  it("requires an admin session to access redacted review records", async () => {
    requireAdminSession.mockRejectedValueOnce(new Error("not admin"));
    await expect(listRazorpayTestWebhookReviews()).rejects.toThrow("not admin");
    rpc.mockResolvedValueOnce({ data: [{ event_id: "evt_1" }], error: null });
    expect(await listRazorpayTestWebhookReviews()).toEqual({
      reviews: [{ event_id: "evt_1" }],
      nextOffset: null,
    });
    rpc.mockResolvedValueOnce({
      data: Array.from({ length: 101 }, (_, index) => ({
        event_id: `evt_${index}`,
      })),
      error: null,
    });
    const page = await listRazorpayTestWebhookReviews(100);
    if ("error" in page) throw new Error(page.error);
    expect(page).toMatchObject({ nextOffset: 200 });
    expect(page.reviews).toHaveLength(100);
    expect(rpc).toHaveBeenLastCalledWith(
      "admin_razorpay_test_webhook_reviews",
      { p_offset: 100 },
    );
  });
});
