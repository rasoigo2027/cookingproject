"use server";

import { requireAdminSession } from "@/lib/supabase/admin-session";

export async function listRazorpayTestWebhookReviews(offset = 0) {
  const { admin } = await requireAdminSession();
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Invalid webhook review offset.");
  }
  const result = await admin.rpc("admin_razorpay_test_webhook_reviews", { p_offset: offset });
  if (result.error || !result.data) {
    console.error("Unable to load Razorpay webhook reviews.");
    return { error: "Webhook reviews could not be loaded." } as const;
  }
  return {
    reviews: result.data.slice(0, 100),
    nextOffset: result.data.length > 100 ? offset + 100 : null,
  } as const;
}
