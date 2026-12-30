"use server";

import { z } from "zod";
import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import { razorpayTestProviderPaymentSchema } from "@/lib/payments/razorpay-test-provider-payment";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireCustomerSession } from "@/lib/supabase/customer-session";
import type { Database } from "@/types/database";

const requestSchema = z.strictObject({
  bookingId: z.uuid(),
  orderId: z
    .string()
    .regex(/^order_[A-Za-z0-9]+$/)
    .max(128),
  paymentId: z
    .string()
    .regex(/^pay_[A-Za-z0-9]+$/)
    .max(128),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});

type ReviewReason =
  Database["public"]["Functions"]["record_razorpay_test_payment_review"]["Args"]["p_reason"];

export async function verifyRazorpayTestPayment(
  input: unknown,
): Promise<
  | { status: "verified" }
  | { status: "review_required"; message: string }
  | { status: "error"; message: string }
> {
  const { userId } = await requireCustomerSession();
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success)
    return { status: "error", message: "Check the payment details." };
  const razorpay = createRazorpayTestClient();
  if (!razorpay)
    return { status: "error", message: "Test payments are not configured." };
  const admin = createAdminClient();
  const identifiers = {
    p_booking_id: parsed.data.bookingId,
    p_customer_id: userId,
    p_order_id: parsed.data.orderId,
    p_key_id: razorpay.keyId,
  };
  const context = await admin.rpc(
    "get_razorpay_test_payment_context",
    identifiers,
  );
  const order = context.data?.[0];
  if (context.error || context.data?.length !== 1 || !order) {
    console.error("Unable to load the Razorpay test payment order.");
    return { status: "error", message: "This payment order is not available." };
  }
  if (
    !Number.isSafeInteger(order.amount_paise) ||
    order.amount_paise < 100 ||
    order.currency !== "INR" ||
    order.provider_order_id !== parsed.data.orderId
  ) {
    console.error("Invalid Razorpay test payment context.");
    return { status: "error", message: "This payment order needs review." };
  }
  let signatureValid;
  try {
    signatureValid = razorpay.verifyPaymentSignature(
      order.provider_order_id,
      parsed.data.paymentId,
      parsed.data.signature,
    );
  } catch {
    console.error("Razorpay test payment signature validation is unavailable.");
    return {
      status: "error",
      message: "Payment verification is unavailable. Try again later.",
    };
  }
  if (!signatureValid) {
    return { status: "error", message: "Payment verification failed." };
  }

  const recordReview = async (reason: ReviewReason) => {
    const { data, error } = await admin.rpc(
      "record_razorpay_test_payment_review",
      {
        ...identifiers,
        p_payment_id: parsed.data.paymentId,
        p_reason: reason,
      },
    );
    if (error || (data !== "recorded" && data !== "review_required")) {
      console.error("Unable to record Razorpay test payment review.");
      return {
        status: "error" as const,
        message: "Payment review could not be recorded. Contact support.",
      };
    }
    if (data === "recorded") return { status: "recorded" as const };
    return {
      status: "review_required" as const,
      message: "The test payment needs reconciliation.",
    };
  };
  const requireReview = async (
    reason: Exclude<ReviewReason, "provider_failed">,
  ) => {
    const review = await recordReview(reason);
    return review.status === "recorded"
      ? {
          status: "error" as const,
          message: "Payment review could not be confirmed. Contact support.",
        }
      : review;
  };

  let response;
  try {
    response = await razorpay.client.payments.fetch(parsed.data.paymentId);
  } catch {
    console.error("Razorpay test payment status is unavailable.");
    return requireReview("provider_unavailable");
  }
  const parsedPayment = razorpayTestProviderPaymentSchema.safeParse(response);
  if (!parsedPayment.success) return requireReview("provider_mismatch");
  const payment = parsedPayment.data;
  if (
    payment.entity !== "payment" ||
    payment.id !== parsed.data.paymentId ||
    payment.order_id !== order.provider_order_id ||
    payment.amount !== order.amount_paise ||
    payment.currency !== order.currency
  ) {
    return requireReview("provider_mismatch");
  }
  if (payment.status === "failed") {
    if (
      payment.captured !== false ||
      payment.amount_refunded !== 0 ||
      (payment.refund_status !== null && payment.refund_status !== "null")
    )
      return requireReview("provider_mismatch");
    const review = await recordReview("provider_failed");
    if (review.status !== "recorded") return review;
    return {
      status: "error",
      message: "The test payment failed; it was not verified.",
    };
  }
  if (payment.status !== "captured" || payment.captured !== true) {
    return requireReview("provider_not_captured");
  }
  if (
    payment.amount_refunded !== 0 ||
    (payment.refund_status !== null && payment.refund_status !== "null")
  ) {
    return requireReview("refund_state_unknown");
  }
  const result = await admin.rpc("record_razorpay_test_verified_payment", {
    ...identifiers,
    p_payment_id: parsed.data.paymentId,
    p_amount_paise: order.amount_paise,
    p_currency: order.currency,
  });
  if (
    result.error ||
    !["verified", "review_required"].includes(result.data ?? "")
  ) {
    console.error("Unable to save the Razorpay test payment result.");
    return {
      status: "error",
      message: "Payment verification could not be recorded. Contact support.",
    };
  }
  if (result.data === "review_required") {
    return {
      status: "review_required",
      message: "The test payment needs reconciliation.",
    };
  }
  return { status: "verified" };
}
