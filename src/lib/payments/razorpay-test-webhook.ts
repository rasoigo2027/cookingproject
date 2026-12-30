import "server-only";

import { validateWebhookSignature } from "razorpay/dist/utils/razorpay-utils";

export function createRazorpayTestWebhookVerifier() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (
    process.env.RASOIGO_ENVIRONMENT !== "staging" ||
    !keyId || !/^rzp_test_[A-Za-z0-9]+$/.test(keyId) ||
    !keySecret || keySecret !== keySecret.trim() ||
    !webhookSecret || webhookSecret !== webhookSecret.trim() || webhookSecret === keySecret
  ) return null;
  return (body: string, signature: string) => validateWebhookSignature(body, signature, webhookSecret);
}
