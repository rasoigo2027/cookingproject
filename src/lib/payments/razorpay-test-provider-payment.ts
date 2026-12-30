import { z } from "zod";

export const razorpayTestProviderPaymentSchema = z.object({
  entity: z.string(),
  id: z
    .string()
    .regex(/^pay_[A-Za-z0-9]+$/)
    .max(128),
  order_id: z.string(),
  amount: z.number().int().safe(),
  currency: z.string(),
  status: z.string(),
  captured: z.boolean(),
  amount_refunded: z.number().int().nonnegative().optional(),
  refund_status: z.union([z.string(), z.null()]).optional(),
});
