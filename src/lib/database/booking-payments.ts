import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

type VerifiedPayment = Pick<
  Database["public"]["Tables"]["razorpay_test_verified_payments"]["Row"],
  | "booking_id"
  | "provider_payment_id"
  | "provider_order_id"
  | "amount_paise"
  | "currency"
  | "verified_at"
>;

export type BookingPaymentSummary = {
  status: "paid" | "unpaid" | "pending" | "expired" | "review_required";
  payments: VerifiedPayment[];
  reviewReferences: string[];
};

// Booking IDs must come from the caller's authenticated booking or visit reads.
export async function listBookingPaymentSummaries(
  bookingIds: string[],
  admin?: SupabaseClient<Database>,
) {
  const ids = [...new Set(bookingIds)];
  const summaries: Record<string, BookingPaymentSummary> = {};
  const paidHolds = new Set<string>();
  if (ids.length === 0) return summaries;
  const client = admin ?? createAdminClient();
  for (const id of ids) {
    summaries[id] = { status: "unpaid", payments: [], reviewReferences: [] };
  }
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    for (let from = 0; ; from += 500) {
      const [payments, reviews, holds] = await Promise.all([
        client
          .from("razorpay_test_verified_payments")
          .select(
            "booking_id, provider_payment_id, provider_order_id, amount_paise, currency, verified_at",
          )
          .in("booking_id", batch)
          .order("provider_payment_id")
          .range(from, from + 499),
        client
          .from("razorpay_test_payment_reviews")
          .select("booking_id, provider_payment_id")
          .in("booking_id", batch)
          .neq("reason", "provider_failed")
          .order("id")
          .range(from, from + 499),
        client
          .from("razorpay_test_booking_holds")
          .select("booking_id, status")
          .in("booking_id", batch)
          .order("booking_id")
          .range(from, from + 499),
      ]);
      if (
        payments.error ||
        reviews.error ||
        holds.error ||
        !payments.data ||
        !reviews.data ||
        !holds.data
      ) {
        throw new Error("Unable to load booking payment remarks.", {
          cause: payments.error ?? reviews.error ?? holds.error,
        });
      }
      for (const payment of payments.data) {
        if (!batch.includes(payment.booking_id))
          throw new Error("Unexpected booking in payment records.");
        summaries[payment.booking_id].payments.push(payment);
      }
      for (const review of reviews.data) {
        if (!batch.includes(review.booking_id))
          throw new Error("Unexpected booking in payment reviews.");
        const summary = summaries[review.booking_id];
        summary.status = "review_required";
        if (!summary.reviewReferences.includes(review.provider_payment_id))
          summary.reviewReferences.push(review.provider_payment_id);
      }
      for (const hold of holds.data) {
        if (!batch.includes(hold.booking_id))
          throw new Error("Unexpected booking in payment holds.");
        const summary = summaries[hold.booking_id];
        if (hold.status === "paid") paidHolds.add(hold.booking_id);
        if (summary.status !== "review_required") {
          summary.status = hold.status === "paid" ? "pending" : hold.status;
        }
      }
      if (
        payments.data.length < 500 &&
        reviews.data.length < 500 &&
        holds.data.length < 500
      )
        break;
    }
  }
  for (const [id, summary] of Object.entries(summaries)) {
    if (summary.status === "review_required") continue;
    if (summary.payments.length > 1) {
      summary.status = "review_required";
    } else if (summary.payments.length === 1) {
      summary.status =
        summary.status === "expired" ? "review_required" : "paid";
    } else if (paidHolds.has(id)) {
      summary.status = "review_required";
    }
  }
  return summaries;
}
