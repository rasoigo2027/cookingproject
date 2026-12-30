import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

export type RazorpayTestPaymentState = {
  status: "unpaid" | "pending" | "verified" | "review_required" | "expired";
  holdStatus: "pending" | "paid" | "expired" | "review_required" | null;
  expiresAt: string | null;
  serverNow: string;
  message?: string;
};

export async function getRazorpayTestPaymentState(
  admin: SupabaseClient<Database>,
  bookingId: string,
  customerId: string,
): Promise<RazorpayTestPaymentState> {
  const holdResult = await admin.rpc("get_razorpay_test_payment_hold", {
    p_booking_id: bookingId,
    p_customer_id: customerId,
  });
  if (holdResult.error || !holdResult.data || holdResult.data.length > 1) {
    throw new Error("Unable to confirm the test payment window.", {
      cause: holdResult.error,
    });
  }
  const hold = holdResult.data[0];
  const saved = await getRazorpayTestPaymentStatus(
    admin,
    bookingId,
    customerId,
  );
  return {
    status:
      saved === "review_required" || hold?.status === "review_required"
        ? "review_required"
        : hold?.status === "expired"
          ? "expired"
          : saved,
    holdStatus: hold?.status ?? null,
    expiresAt: hold?.expires_at ?? null,
    serverNow: hold?.server_now ?? new Date().toISOString(),
  };
}

export async function getRazorpayTestPaymentStatus(
  admin: SupabaseClient<Database>,
  bookingId: string,
  customerId: string,
): Promise<"unpaid" | "verified" | "review_required"> {
  const [payments, reviews] = await Promise.all([
    admin
      .from("razorpay_test_verified_payments")
      .select("provider_payment_id")
      .eq("booking_id", bookingId)
      .eq("customer_id", customerId)
      .limit(2),
    admin
      .from("razorpay_test_payment_reviews")
      .select("id")
      .eq("booking_id", bookingId)
      .eq("customer_id", customerId)
      .neq("reason", "provider_failed")
      .limit(1),
  ]);
  if (payments.error || reviews.error || !payments.data || !reviews.data) {
    throw new Error("Unable to confirm the saved test payment status.", {
      cause: payments.error ?? reviews.error,
    });
  }
  if (reviews.data.length || payments.data.length > 1) return "review_required";
  return payments.data.length === 1 ? "verified" : "unpaid";
}
