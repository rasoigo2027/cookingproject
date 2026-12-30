import { createHash } from "node:crypto";
import { z } from "zod";
import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import { recoverRazorpayTestWebhookPayment } from "@/lib/payments/razorpay-test-recovery";
import { createRazorpayTestWebhookVerifier } from "@/lib/payments/razorpay-test-webhook";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
const maxBytes = 256 * 1024;
const eventName = z.string().regex(/^[a-z][a-z0-9_.]{0,100}$/);
const payment = z
  .object({
    id: z
      .string()
      .regex(/^pay_[A-Za-z0-9]+$/)
      .max(128)
      .optional(),
    order_id: z
      .string()
      .regex(/^order_[A-Za-z0-9]+$/)
      .max(128)
      .optional(),
    amount: z.number().int().safe().nonnegative().optional(),
    currency: z.string().max(10).optional(),
    status: z.string().max(40).optional(),
    captured: z.boolean().optional(),
  })
  .optional();
const order = z
  .object({
    id: z
      .string()
      .regex(/^order_[A-Za-z0-9]+$/)
      .max(128)
      .optional(),
    amount: z.number().int().safe().nonnegative().optional(),
    amount_paid: z.number().int().safe().nonnegative().optional(),
    currency: z.string().max(10).optional(),
    status: z.string().max(40).optional(),
  })
  .optional();
const envelope = z.object({
  event: eventName,
  payload: z
    .object({
      payment: z.object({ entity: payment }).optional(),
      order: z.object({ entity: order }).optional(),
    })
    .optional(),
});

export async function POST(request: Request) {
  const verify = createRazorpayTestWebhookVerifier();
  if (!verify)
    return Response.json({ error: "Webhook is unavailable." }, { status: 503 });
  const signature = request.headers.get("x-razorpay-signature");
  const eventId = request.headers.get("x-razorpay-event-id");
  if (
    !signature ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !eventId ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(eventId)
  ) {
    return Response.json(
      { error: "Invalid webhook headers." },
      { status: 400 },
    );
  }
  if (!request.body)
    return Response.json({ error: "Missing body." }, { status: 400 });
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        return Response.json({ error: "Body too large." }, { status: 413 });
      }
      chunks.push(value);
    }
  } catch {
    return Response.json({ error: "Unable to read body." }, { status: 400 });
  }
  const bytes = Buffer.concat(chunks);
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return Response.json({ error: "Invalid body encoding." }, { status: 400 });
  }
  let signatureValid: boolean;
  try {
    signatureValid = verify(body, signature);
  } catch {
    console.error("Razorpay webhook signature validation is unavailable.");
    return Response.json({ error: "Webhook is unavailable." }, { status: 503 });
  }
  if (!signatureValid)
    return Response.json({ error: "Invalid signature." }, { status: 401 });

  let parsed: z.infer<typeof envelope> | null = null;
  try {
    const result = envelope.safeParse(JSON.parse(body));
    if (result.success) parsed = result.data;
  } catch {
    // Signed malformed payloads are retained for review.
  }
  const type = parsed?.event ?? "invalid.payload";
  const p = parsed?.payload?.payment?.entity;
  const o = parsed?.payload?.order?.entity;
  const isOrder = type === "order.paid";
  const orderConsistent =
    !isOrder ||
    (p?.order_id === o?.id &&
      p?.amount === o?.amount &&
      p?.currency === o?.currency &&
      p?.status === "captured" &&
      p?.captured === true);
  const admin = createAdminClient();
  if (
    orderConsistent &&
    p?.order_id &&
    p.status === "captured" &&
    p.captured === true &&
    (type === "payment.captured" || type === "order.paid")
  ) {
    const razorpay = createRazorpayTestClient();
    if (!razorpay)
      return Response.json(
        { error: "Webhook is unavailable." },
        { status: 503 },
      );
    try {
      const recovered = await recoverRazorpayTestWebhookPayment(
        admin,
        razorpay,
        p.order_id,
      );
      if (recovered?.status === "pending" || recovered?.status === "unpaid") {
        return Response.json(
          { error: "Payment confirmation is pending." },
          { status: 503 },
        );
      }
    } catch {
      console.error("Unable to reconcile the signed Razorpay test webhook.");
      return Response.json(
        { error: "Payment confirmation is unavailable." },
        { status: 503 },
      );
    }
  }
  const result = await admin.rpc("process_razorpay_test_webhook", {
    p_event_id: eventId,
    p_payload_sha256: createHash("sha256").update(bytes).digest("hex"),
    p_event_type: type,
    p_order_id: (isOrder ? o?.id : p?.order_id) ?? null,
    p_payment_id: p?.id ?? null,
    p_amount_paise: (isOrder ? o?.amount : p?.amount) ?? null,
    p_currency: (isOrder ? o?.currency : p?.currency) ?? null,
    p_status:
      (isOrder ? (orderConsistent ? o?.status : null) : p?.status) ?? null,
    p_captured: p?.captured ?? null,
    p_order_amount_paid: o?.amount_paid ?? null,
  });
  if (
    result.error ||
    !result.data ||
    ![
      "matched",
      "observed",
      "ignored",
      "review_required",
      "duplicate",
      "conflict",
    ].includes(result.data)
  ) {
    console.error("Unable to record Razorpay webhook.");
    return Response.json(
      { error: "Webhook could not be recorded." },
      { status: 503 },
    );
  }
  return Response.json({ received: true });
}
