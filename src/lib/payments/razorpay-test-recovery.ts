import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import { razorpayTestProviderPaymentSchema } from "@/lib/payments/razorpay-test-provider-payment";
import {
  getRazorpayTestPaymentState,
  type RazorpayTestPaymentState,
} from "@/lib/payments/razorpay-test-status";
import type { Database } from "@/types/database";

const providerOrder = z.object({
  id: z.string(),
  entity: z.literal("order"),
  amount: z.number().int().safe(),
  amount_paid: z.number().int().safe(),
  amount_due: z.number().int().safe(),
  currency: z.literal("INR"),
  receipt: z.string(),
  status: z.enum(["created", "attempted", "paid"]),
});
const providerPayments = z.object({
  entity: z.literal("collection"),
  count: z.number().int().nonnegative(),
  items: z.array(razorpayTestProviderPaymentSchema),
});

export async function recoverRazorpayTestWebhookPayment(
  admin: SupabaseClient<Database>,
  razorpay: NonNullable<ReturnType<typeof createRazorpayTestClient>>,
  orderId: string,
): Promise<RazorpayTestPaymentState | null> {
  const stored = await admin
    .from("razorpay_test_orders")
    .select("booking_id, customer_id")
    .eq("provider_order_id", orderId)
    .eq("key_id", razorpay.keyId)
    .eq("status", "created")
    .maybeSingle();
  if (stored.error)
    throw new Error("Unable to find the test webhook order.", {
      cause: stored.error,
    });
  if (!stored.data) return null;
  return recoverRazorpayTestPayment(
    admin,
    razorpay,
    stored.data.booking_id,
    stored.data.customer_id,
  );
}

export async function recoverRazorpayTestPayment(
  admin: SupabaseClient<Database>,
  razorpay: NonNullable<ReturnType<typeof createRazorpayTestClient>>,
  bookingId: string,
  customerId: string,
): Promise<RazorpayTestPaymentState> {
  const state = await getRazorpayTestPaymentState(admin, bookingId, customerId);
  if (state.status === "verified" || state.status === "review_required")
    return state;
  const stored = await admin
    .from("razorpay_test_orders")
    .select(
      "provider_order_id, amount_paise, currency, receipt, status, key_id",
    )
    .eq("booking_id", bookingId)
    .eq("customer_id", customerId)
    .maybeSingle();
  if (stored.error)
    throw new Error("Unable to load the saved test order.", {
      cause: stored.error,
    });
  if (!stored.data) return state;
  const order = stored.data;
  if (
    order.status !== "created" ||
    !order.provider_order_id ||
    order.key_id !== razorpay.keyId
  ) {
    return {
      ...state,
      status: state.status === "expired" ? "expired" : "review_required",
      message:
        "The saved test order needs review. Do not start another payment.",
    };
  }
  const pending = (message: string): RazorpayTestPaymentState => ({
    ...state,
    status: state.status === "expired" ? "expired" : "pending",
    message,
  });
  let orderResponse: unknown;
  let paymentsResponse: unknown;
  try {
    [orderResponse, paymentsResponse] = await Promise.all([
      razorpay.client.orders.fetch(order.provider_order_id),
      razorpay.client.orders.fetchPayments(order.provider_order_id),
    ]);
  } catch {
    console.error("Razorpay test payment recovery is unavailable.");
    return pending(
      "Payment status is unavailable. Check again before attempting payment.",
    );
  }
  const parsedOrder = providerOrder.safeParse(orderResponse);
  const parsedPayments = providerPayments.safeParse(paymentsResponse);
  if (
    !parsedOrder.success ||
    !parsedPayments.success ||
    parsedOrder.data.id !== order.provider_order_id ||
    parsedOrder.data.amount !== order.amount_paise ||
    parsedOrder.data.currency !== order.currency ||
    parsedOrder.data.receipt !== order.receipt ||
    parsedPayments.data.count !== parsedPayments.data.items.length
  ) {
    console.error("Inconsistent Razorpay test payment recovery response.");
    return pending(
      "The provider response could not be confirmed. Do not pay again; contact support.",
    );
  }
  const identifiers = {
    p_booking_id: bookingId,
    p_customer_id: customerId,
    p_order_id: order.provider_order_id,
    p_key_id: razorpay.keyId,
  };
  for (const payment of parsedPayments.data.items) {
    if (
      payment.entity !== "payment" ||
      payment.order_id !== order.provider_order_id ||
      payment.amount !== order.amount_paise ||
      payment.currency !== order.currency ||
      payment.amount_refunded !== 0 ||
      (payment.refund_status !== null && payment.refund_status !== "null") ||
      payment.captured !== (payment.status === "captured") ||
      !["created", "authorized", "captured", "failed"].includes(payment.status)
    ) {
      const review = await admin.rpc("record_razorpay_test_payment_review", {
        ...identifiers,
        p_payment_id: payment.id,
        p_reason: "provider_mismatch",
      });
      if (review.error || review.data !== "review_required") {
        throw new Error("Unable to save the payment recovery review.", {
          cause: review.error,
        });
      }
      return {
        ...(await getRazorpayTestPaymentState(admin, bookingId, customerId)),
        status: "review_required",
        message: "This payment needs review. Do not pay again.",
      };
    }
  }
  const captured = parsedPayments.data.items.filter(
    (payment) => payment.status === "captured",
  );
  if (captured.length > 1) {
    const review = await admin.rpc("record_razorpay_test_payment_review", {
      ...identifiers,
      p_payment_id: captured[0].id,
      p_reason: "provider_mismatch",
    });
    if (review.error || review.data !== "review_required") {
      throw new Error("Unable to save conflicting test payments.", {
        cause: review.error,
      });
    }
    return {
      ...(await getRazorpayTestPaymentState(admin, bookingId, customerId)),
      status: "review_required",
    };
  }
  if (captured.length === 1) {
    if (
      parsedOrder.data.status !== "paid" ||
      parsedOrder.data.amount_paid !== order.amount_paise ||
      parsedOrder.data.amount_due !== 0
    ) {
      return pending(
        "Payment is still being confirmed. Check its status again; do not pay again.",
      );
    }
    const result = await admin.rpc("record_razorpay_test_verified_payment", {
      ...identifiers,
      p_payment_id: captured[0].id,
      p_amount_paise: order.amount_paise,
      p_currency: order.currency,
    });
    if (
      result.error ||
      !["verified", "review_required"].includes(result.data ?? "")
    ) {
      throw new Error("Unable to save the recovered test payment.", {
        cause: result.error,
      });
    }
    return getRazorpayTestPaymentState(admin, bookingId, customerId);
  }
  if (
    parsedOrder.data.status === "paid" ||
    parsedOrder.data.amount_paid !== 0 ||
    parsedOrder.data.amount_due !== order.amount_paise ||
    parsedPayments.data.items.some((payment) => payment.status !== "failed")
  ) {
    return pending(
      "A payment may still be processing. Check its status again; do not pay again.",
    );
  }
  return getRazorpayTestPaymentState(admin, bookingId, customerId);
}
