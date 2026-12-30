"use server";

import { z } from "zod";
import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import { recoverRazorpayTestPayment } from "@/lib/payments/razorpay-test-recovery";
import type { RazorpayTestPaymentState } from "@/lib/payments/razorpay-test-status";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireCustomerSession } from "@/lib/supabase/customer-session";

const requestSchema = z.strictObject({ bookingId: z.uuid() });

export async function checkRazorpayTestPayment(
  input: unknown,
): Promise<{ payment: RazorpayTestPaymentState } | { error: string }> {
  const { userId } = await requireCustomerSession();
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: "Check your booking reference." };
  const razorpay = createRazorpayTestClient();
  if (!razorpay) return { error: "Test payments are not configured." };
  try {
    return {
      payment: await recoverRazorpayTestPayment(
        createAdminClient(),
        razorpay,
        parsed.data.bookingId,
        userId,
      ),
    };
  } catch {
    console.error("Unable to recover the saved test payment.");
    return {
      error:
        "We could not check this payment. Try checking again; do not pay again.",
    };
  }
}
