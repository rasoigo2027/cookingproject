"use server";

import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import { razorpayTestProviderPaymentSchema } from "@/lib/payments/razorpay-test-provider-payment";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireCustomerSession } from "@/lib/supabase/customer-session";

const purchaseSchema = z.object({
  addressId: z.uuid(),
  cookId: z.uuid(),
  frequency: z.enum(["monthly_once", "monthly_twice"]),
  startDate: z.iso.date(),
  startTimes: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(2),
  durations: z.array(z.number().int().min(1).max(150)).min(1).max(2),
  partySize: z.number().int().min(1).max(8),
  assignmentMode: z.enum(["choose", "auto"]),
  selectedItems: z.array(z.object({
    kind: z.enum(["dish", "extra"]),
    id: z.uuid(),
    name: z.string().min(1),
    dietaryType: z.enum(["vegetarian", "egg", "non_vegetarian"]).optional(),
  })),
});

export async function createMonthlyPackagePurchase(input: unknown) {
  const { userId } = await requireCustomerSession();
  const parsed = purchaseSchema.safeParse(input);
  if (!parsed.success)
    return { error: "Check package, address, cook and schedule details." };
  const razorpay = createRazorpayTestClient();
  if (!razorpay)
    return { error: "Test payments are not configured." };
  const admin = createAdminClient();
  const requestId = randomUUID();
  const weeklyOffResult = await admin.rpc("get_dynamic_weekly_off_day", {
    p_address_id: parsed.data.addressId,
    p_start_date: parsed.data.startDate,
  });
  if (weeklyOffResult.error || typeof weeklyOffResult.data !== "number") {
    return {
      error:
        "RasoiGo could not determine a dynamic weekly-off policy. Review the schedule and try again.",
    };
  }
  const weeklyOff = weeklyOffResult.data;
  const created = await admin.rpc("create_monthly_package_entitlement", {
    p_request_id: requestId,
    p_customer_id: userId,
    p_address_id: parsed.data.addressId,
    p_cook_id: parsed.data.cookId,
    p_assignment_mode: parsed.data.assignmentMode,
    p_frequency: parsed.data.frequency,
    p_start_date: parsed.data.startDate,
    p_weekly_off: weeklyOff,
    p_start_times: parsed.data.startTimes,
    p_durations: parsed.data.durations,
    p_party_size: parsed.data.partySize,
    p_selected_items: parsed.data.selectedItems,
  });
  if (created.error || !created.data)
    return { error: "Package purchase could not be prepared. Review the schedule and try again." };
  const entitlement = created.data as {
    entitlement_id: string;
    amount_paise: number;
    currency: "INR";
  };
  const reserved = await admin.rpc("reserve_monthly_package_order", {
    p_entitlement_id: entitlement.entitlement_id,
    p_customer_id: userId,
    p_key_id: razorpay.keyId,
  });
  const order = reserved.data?.[0] as
    | {
        outcome: string;
        provider_order_id: string | null;
        amount_paise: number;
        currency: "INR";
        receipt: string;
        claim_id: string | null;
      }
    | undefined;
  if (reserved.error || reserved.data?.length !== 1 || !order)
    return { error: "Package Test Mode order could not be reserved." };
  if (order.outcome === "created" && order.provider_order_id) {
    return {
      entitlementId: entitlement.entitlement_id,
      orderId: order.provider_order_id,
      amount: entitlement.amount_paise,
      currency: "INR",
      keyId: razorpay.keyId,
    };
  }
  if (order.outcome !== "claimed" || !order.claim_id)
    return { error: "Package order is already processing or needs review." };
  let providerOrder;
  try {
    providerOrder = await razorpay.client.orders.create({
      amount: entitlement.amount_paise,
      currency: "INR",
      receipt: order.receipt,
    });
  } catch {
    return { error: "Package Test Mode order could not be created. Try again later." };
  }
  if (
    providerOrder.id?.startsWith("order_") !== true ||
    providerOrder.amount !== entitlement.amount_paise ||
    providerOrder.currency !== "INR" ||
    providerOrder.receipt !== order.receipt
  )
    return { error: "Package order needs review." };
  const complete = await admin.rpc("complete_monthly_package_order", {
    p_entitlement_id: entitlement.entitlement_id,
    p_customer_id: userId,
    p_claim_id: order.claim_id,
    p_provider_order_id: providerOrder.id,
    p_amount_paise: entitlement.amount_paise,
    p_currency: "INR",
    p_receipt: order.receipt,
  });
  if (complete.error)
    return { error: "Package order could not be confirmed. Contact support." };
  return {
    entitlementId: entitlement.entitlement_id,
    orderId: providerOrder.id,
    amount: entitlement.amount_paise,
    currency: "INR",
    keyId: razorpay.keyId,
  };
}

const verifySchema = z.object({
  entitlementId: z.uuid(),
  orderId: z.string().regex(/^order_[A-Za-z0-9]+$/),
  paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});

export async function verifyMonthlyPackagePayment(input: unknown) {
  const { userId } = await requireCustomerSession();
  const parsed = verifySchema.safeParse(input);
  if (!parsed.success)
    return { status: "error" as const, message: "Check the payment details." };
  const razorpay = createRazorpayTestClient();
  if (!razorpay)
    return { status: "error" as const, message: "Test payments are not configured." };
  const admin = createAdminClient();
  const entitlement = await admin
    .from("monthly_package_entitlements")
    .select("id, customer_id, amount_paise, currency")
    .eq("id", parsed.data.entitlementId)
    .eq("customer_id", userId)
    .maybeSingle();
  if (entitlement.error || !entitlement.data)
    return { status: "error" as const, message: "Package entitlement not found." };
  const order = await admin
    .from("monthly_package_test_orders")
    .select("provider_order_id, amount_paise, currency")
    .eq("entitlement_id", parsed.data.entitlementId)
    .eq("customer_id", userId)
    .maybeSingle();
  if (
    order.error ||
    !order.data ||
    order.data.provider_order_id !== parsed.data.orderId ||
    order.data.amount_paise !== entitlement.data.amount_paise ||
    order.data.currency !== "INR" ||
    entitlement.data.currency !== order.data.currency
  )
    return { status: "error" as const, message: "Package order needs review." };
  if (!razorpay.verifyPaymentSignature(
    parsed.data.orderId,
    parsed.data.paymentId,
    parsed.data.signature,
  ))
    return { status: "error" as const, message: "Payment verification failed." };
  let payment;
  try {
    payment = await razorpay.client.payments.fetch(parsed.data.paymentId);
  } catch {
    console.error("Razorpay package payment status is unavailable.");
    return { status: "review_required" as const, message: "Payment status is temporarily unavailable." };
  }
  const parsedPayment = razorpayTestProviderPaymentSchema.safeParse(payment);
  if (
    !parsedPayment.success ||
    parsedPayment.data.entity !== "payment" ||
    parsedPayment.data.id !== parsed.data.paymentId ||
    parsedPayment.data.status !== "captured" ||
    parsedPayment.data.captured !== true ||
    parsedPayment.data.order_id !== parsed.data.orderId ||
    parsedPayment.data.amount !== entitlement.data.amount_paise ||
    parsedPayment.data.currency !== order.data.currency ||
    parsedPayment.data.amount_refunded !== 0 ||
    (parsedPayment.data.refund_status !== null &&
      parsedPayment.data.refund_status !== "null")
  )
    return { status: "review_required" as const, message: "Payment needs reconciliation." };
  const activated = await admin.rpc("activate_monthly_package_payment", {
    p_entitlement_id: parsed.data.entitlementId,
    p_customer_id: userId,
    p_order_id: parsed.data.orderId,
    p_payment_id: parsed.data.paymentId,
    p_key_id: razorpay.keyId,
    p_amount_paise: entitlement.data.amount_paise,
    p_currency: "INR",
  });
  if (activated.error) {
    console.error("Unable to activate the monthly package payment.");
    return { status: "error" as const, message: "Package entitlement could not be activated." };
  }
  if (activated.data !== "active")
    return { status: "review_required" as const, message: "Package activation needs review." };
  return { status: "verified" as const, entitlementId: parsed.data.entitlementId };
}
