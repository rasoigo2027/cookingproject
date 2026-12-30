"use server";

import { z } from "zod";
import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import { recoverRazorpayTestPayment } from "@/lib/payments/razorpay-test-recovery";
import { getRazorpayTestPaymentStatus } from "@/lib/payments/razorpay-test-status";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireCustomerSession } from "@/lib/supabase/customer-session";

type OrderResult =
  | { orderId: string; amount: number; currency: "INR"; keyId: string }
  | { error: string };

const requestSchema = z.strictObject({ bookingId: z.uuid() });
const providerOrderId = z
  .string()
  .regex(/^order_[A-Za-z0-9]+$/)
  .max(128);

export async function createRazorpayTestOrder(
  input: unknown,
): Promise<OrderResult> {
  const { userId } = await requireCustomerSession();
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the booking and try again." };
  const razorpay = createRazorpayTestClient();
  if (!razorpay) return { error: "Test payments are not configured." };

  const admin = createAdminClient();
  const paymentStatus = await getRazorpayTestPaymentStatus(
    admin,
    parsed.data.bookingId,
    userId,
  );
  if (paymentStatus !== "unpaid") {
    return {
      error:
        paymentStatus === "verified"
          ? "This test payment is already verified. Refresh to see its status."
          : "This test payment needs review. Do not pay again.",
    };
  }
  const reserveArgs = {
    p_booking_id: parsed.data.bookingId,
    p_customer_id: userId,
    p_key_id: razorpay.keyId,
  };
  const reservation = await admin.rpc(
    "reserve_razorpay_test_order",
    reserveArgs,
  );
  const reserved = reservation.data?.[0];
  if (reservation.error || reservation.data?.length !== 1 || !reserved) {
    console.error("Unable to reserve a Razorpay test order.");
    return { error: "This booking is not available for a test order." };
  }
  if (
    !Number.isSafeInteger(reserved.amount_paise) ||
    reserved.amount_paise < 100 ||
    reserved.currency !== "INR"
  ) {
    console.error("Invalid Razorpay test order reservation.");
    return { error: "The test order needs review." };
  }
  const existingOrderId = providerOrderId.safeParse(reserved.provider_order_id);
  if (reserved.outcome === "created" && existingOrderId.success) {
    const recovered = await recoverRazorpayTestPayment(
      admin,
      razorpay,
      parsed.data.bookingId,
      userId,
    );
    if (recovered.status !== "unpaid") {
      return {
        error:
          recovered.message ??
          "Checkout cannot reopen. Check the saved payment status before trying again.",
      };
    }
    return {
      orderId: existingOrderId.data,
      amount: reserved.amount_paise,
      currency: "INR",
      keyId: razorpay.keyId,
    };
  }
  if (reserved.outcome !== "claimed" || !reserved.claim_id) {
    return { error: "This test order is being processed or needs review." };
  }

  const claimId = reserved.claim_id;
  const markUnknown = async () => {
    const { error } = await admin.rpc("mark_razorpay_test_order_unknown", {
      p_booking_id: parsed.data.bookingId,
      p_customer_id: userId,
      p_claim_id: claimId,
    });
    if (error) console.error("Unable to mark the test order for review.");
  };

  let order;
  try {
    order = await razorpay.client.orders.create({
      amount: reserved.amount_paise,
      currency: "INR",
      receipt: reserved.receipt,
    });
  } catch {
    console.error("Razorpay test order outcome is unknown.");
    await markUnknown();
    return { error: "The test order needs review before another attempt." };
  }
  const orderId = providerOrderId.safeParse(order.id);
  if (
    !orderId.success ||
    order.amount !== reserved.amount_paise ||
    order.currency !== "INR" ||
    order.receipt !== reserved.receipt ||
    order.status !== "created"
  ) {
    console.error("Razorpay returned an inconsistent test order.");
    await markUnknown();
    return { error: "The test order needs review before another attempt." };
  }

  const completion = await admin.rpc("complete_razorpay_test_order", {
    p_booking_id: parsed.data.bookingId,
    p_customer_id: userId,
    p_claim_id: claimId,
    p_provider_order_id: orderId.data,
    p_amount_paise: reserved.amount_paise,
    p_currency: "INR",
    p_receipt: reserved.receipt,
  });
  if (completion.error) {
    console.error("Unable to confirm the saved Razorpay test order.");
    await markUnknown();
    return { error: "The test order needs review before another attempt." };
  }

  const checked = await admin.rpc("reserve_razorpay_test_order", reserveArgs);
  const ready = checked.data?.[0];
  if (
    checked.error ||
    checked.data?.length !== 1 ||
    ready?.outcome !== "created" ||
    ready.provider_order_id !== orderId.data ||
    ready.amount_paise !== reserved.amount_paise ||
    ready.currency !== "INR"
  ) {
    console.error("Razorpay test order eligibility changed.");
    return { error: "This booking is no longer available for a test order." };
  }
  return {
    orderId: orderId.data,
    amount: ready.amount_paise,
    currency: "INR",
    keyId: razorpay.keyId,
  };
}
