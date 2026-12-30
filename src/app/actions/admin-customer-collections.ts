"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdminSession } from "@/lib/supabase/admin-session";

export type CollectionActionState = {
  status?: "success" | "error";
  message?: string;
};

const paise = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  });
const money = paise.pipe(z.number().int().min(1).max(1_000_000_000_000));
const nonnegativeMoney = paise.pipe(
  z.number().int().min(0).max(1_000_000_000_000),
);

const recordSchema = z.object({
  requestId: z.uuid(),
  bookingId: z.uuid(),
  amount: money,
  paymentMethod: z.enum(["upi", "bank_transfer"]),
  reference: z.string().trim().min(1).max(120),
  receivedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  notes: z.string().trim().min(1).max(500),
});

export async function recordManualCollection(
  _previous: CollectionActionState,
  formData: FormData,
): Promise<CollectionActionState> {
  const { admin, userId } = await requireAdminSession();
  const parsed = recordSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the booking and collection details.",
    };
  }
  const receivedAt = `${parsed.data.receivedAt}:00+05:30`;
  if (!z.iso.datetime({ offset: true }).safeParse(receivedAt).success) {
    return {
      status: "error",
      message: "Enter a valid collection date and time.",
    };
  }
  const { error } = await admin.rpc("admin_record_manual_customer_collection", {
    p_request_id: parsed.data.requestId,
    p_booking_id: parsed.data.bookingId,
    p_amount_paise: parsed.data.amount,
    p_payment_method: parsed.data.paymentMethod,
    p_transaction_reference: parsed.data.reference,
    p_received_at: receivedAt,
    p_notes: parsed.data.notes,
    p_actor: userId,
  });
  if (error) {
    console.error("Unable to record customer collection:", error.code);
    return {
      status: "error",
      message:
        "Could not record this collection. Check the booking, time and reference, then retry.",
    };
  }
  revalidatePath("/admin/payments");
  return {
    status: "success",
    message: "Collection recorded for review; it is not verified yet.",
  };
}

const reviewSchema = z.object({
  requestId: z.uuid(),
  collectionId: z.uuid(),
  action: z.enum(["verified", "rejected", "refund", "reversed"]),
  reason: z.string().trim().min(10).max(500),
  amount: z.string().optional(),
  refundReference: z.string().trim().max(120).optional(),
  bankReview: z.string().optional(),
  postPayoutReview: z.string().optional(),
});

export async function reviewManualCollection(
  _previous: CollectionActionState,
  formData: FormData,
): Promise<CollectionActionState> {
  const { admin, userId } = await requireAdminSession();
  const parsed = reviewSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message:
        "Choose an action and provide a reason of at least 10 characters.",
    };
  }

  const isRefund = parsed.data.action === "refund";
  const refundAmount = isRefund ? money.safeParse(parsed.data.amount) : null;
  if (
    (isRefund || parsed.data.action === "reversed") &&
    parsed.data.postPayoutReview !== "on"
  ) {
    return {
      status: "error",
      message: "Review existing and unlinked cook payouts before continuing.",
    };
  }
  if (
    (isRefund && (!refundAmount?.success || !parsed.data.refundReference)) ||
    (["verified", "refund"].includes(parsed.data.action) &&
      parsed.data.bankReview !== "on")
  ) {
    return {
      status: "error",
      message:
        "Confirm the bank review and enter valid refund details when required.",
    };
  }
  const { data, error } = await admin.rpc("admin_review_manual_customer_collection", {
    p_request_id: parsed.data.requestId,
    p_collection_id: parsed.data.collectionId,
    p_action: parsed.data.action,
    p_amount_paise: refundAmount?.success ? refundAmount.data : null,
    p_refund_reference: isRefund ? (parsed.data.refundReference ?? null) : null,
    p_reason: parsed.data.reason,
    p_bank_review_attested: parsed.data.bankReview === "on",
    p_post_payout_reviewed: parsed.data.postPayoutReview === "on",
    p_actor: userId,
  });
  if (error) {
    console.error("Unable to review customer collection:", error.code);
    return {
      status: "error",
      message: error.message.includes("post-payout review")
        ? "Review the existing payout and confirm that review before continuing."
        : "Could not update this collection. Refresh and check its status, remaining amount and reference.",
    };
  }
  if (data === "approval_required") {
    return {
      status: "error",
      message: "Financial approval is not active. This verification was not recorded.",
    };
  }
  if (data !== parsed.data.action) {
    console.error("Unexpected customer collection review result:", data);
    return { status: "error", message: "The review result could not be confirmed." };
  }
  revalidatePath("/admin/payments");
  return {
    status: "success",
    message: "Review recorded in the audit history.",
  };
}

const allocationSchema = z.object({
  requestId: z.uuid(),
  sourceId: z.uuid(),
  amount: money,
  reason: z.string().trim().min(10).max(500),
});

export async function allocateOccurrenceReceipt(
  _previous: CollectionActionState,
  formData: FormData,
): Promise<CollectionActionState> {
  const { admin, userId } = await requireAdminSession();
  const parsed = allocationSchema
    .extend({ occurrenceId: z.uuid() })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the visit, amount and allocation reason.",
    };
  }
  const { error } = await admin.rpc("admin_allocate_occurrence_receipt", {
    p_request_id: parsed.data.requestId,
    p_collection_id: parsed.data.sourceId,
    p_occurrence_id: parsed.data.occurrenceId,
    p_amount_paise: parsed.data.amount,
    p_reason: parsed.data.reason,
    p_actor: userId,
  });
  if (error) {
    console.error("Unable to allocate customer receipt:", error.code);
    return {
      status: "error",
      message:
        "Allocation failed. Check the verified balance, one-time quote and visit, then refresh.",
    };
  }
  revalidatePath("/admin/payments");
  return {
    status: "success",
    message:
      "Provisional gross reference recorded. It is not eligible funding or earnings.",
  };
}

export async function releaseOccurrenceReceipt(
  _previous: CollectionActionState,
  formData: FormData,
): Promise<CollectionActionState> {
  const { admin, userId } = await requireAdminSession();
  const parsed = allocationSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the amount and adjustment reason.",
    };
  }
  const { error } = await admin.rpc("admin_release_occurrence_receipt", {
    p_request_id: parsed.data.requestId,
    p_allocation_id: parsed.data.sourceId,
    p_amount_paise: parsed.data.amount,
    p_reason: parsed.data.reason,
    p_actor: userId,
  });
  if (error) {
    console.error("Unable to adjust customer receipt allocation:", error.code);
    return {
      status: "error",
      message: "Adjustment failed. Refresh and check the remaining allocation.",
    };
  }
  revalidatePath("/admin/payments");
  return { status: "success", message: "Allocation adjustment recorded." };
}

const breakdownSchema = z.object({
  requestId: z.uuid(),
  bookingId: z.uuid(),
  tax: nonnegativeMoney,
  discount: nonnegativeMoney,
  subsidy: nonnegativeMoney,
  sourceNote: z.string().trim().min(10).max(500),
});

export async function recordQuoteBreakdownObservation(
  _previous: CollectionActionState,
  formData: FormData,
): Promise<CollectionActionState> {
  const { admin, userId } = await requireAdminSession();
  const parsed = breakdownSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success || parsed.data.subsidy > parsed.data.discount) {
    return {
      status: "error",
      message:
        "Enter all reported amounts and a source note; subsidy cannot exceed the discount.",
    };
  }
  const { error } = await admin.rpc(
    "admin_record_quote_breakdown_observation",
    {
      p_request_id: parsed.data.requestId,
      p_booking_id: parsed.data.bookingId,
      p_tax_paise: parsed.data.tax,
      p_discount_paise: parsed.data.discount,
      p_subsidy_paise: parsed.data.subsidy,
      p_source_note: parsed.data.sourceNote,
      p_actor: userId,
    },
  );
  if (error) {
    console.error("Unable to record quote breakdown observation:", error.code);
    return {
      status: "error",
      message:
        "Could not record this report. Only one-time quotes created after breakdown capture was enabled are supported.",
    };
  }
  revalidatePath("/admin/payments");
  return {
    status: "success",
    message: "Unverified report recorded; earnings remain blocked.",
  };
}
