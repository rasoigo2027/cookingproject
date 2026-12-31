import "server-only";

import Razorpay from "razorpay";
import { validatePaymentVerification } from "razorpay/dist/utils/razorpay-utils";

export function createRazorpayTestClient() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (
    process.env.RASOIGO_ENVIRONMENT !== "staging" ||
    !keyId ||
    !/^rzp_test_[A-Za-z0-9]+$/.test(keyId) ||
    !keySecret ||
    keySecret !== keySecret.trim()
  ) {
    return null;
  }
  return {
    keyId,
    client: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    verifyPaymentSignature: (orderId: string, paymentId: string, signature: string) =>
      validatePaymentVerification(
        { order_id: orderId, payment_id: paymentId },
        signature,
        keySecret,
      ),
  };
}
