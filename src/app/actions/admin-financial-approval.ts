"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  isFinancialApproverEmail,
  requireAdminSession,
} from "@/lib/supabase/admin-session";

export type FinancialApprovalActionState = {
  status?: "success" | "error";
  message?: string;
};

const commonSchema = z.object({
  requestId: z.uuid(),
  revision: z.coerce.number().int().min(0),
  action: z.enum(["approve", "revoke"]),
  reason: z.string().trim().min(10).max(500),
});

export async function changeFinancialApproval(
  _previous: FinancialApprovalActionState,
  formData: FormData,
): Promise<FinancialApprovalActionState> {
  const { admin, userId, verifiedEmail } = await requireAdminSession();
  if (!isFinancialApproverEmail(verifiedEmail)) {
    const { error } = await admin.rpc("admin_record_financial_approval_denial", {
      p_actor: userId,
    });
    if (error) {
      throw new Error("Unable to audit the denied financial approval request.", {
        cause: error,
      });
    }
    return {
      status: "error",
      message: "Only an authorized financial approver can change this status.",
    };
  }

  const parsed = commonSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Check the action and provide a reason." };
  }
  const isApproval = parsed.data.action === "approve";
  const approval = z
    .object({
      effectiveAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
      approverIdentity: z.string().trim().min(2).max(200),
      reference: z.string().trim().min(2).max(200),
    })
    .safeParse(Object.fromEntries(formData));
  if (isApproval && !approval.success) {
    return {
      status: "error",
      message: "Enter the effective time, approver and approval reference.",
    };
  }
  const effectiveAt =
    isApproval && approval.success
      ? `${approval.data.effectiveAt}:00+05:30`
      : null;
  if (effectiveAt && !z.iso.datetime({ offset: true }).safeParse(effectiveAt).success) {
    return { status: "error", message: "Enter a valid effective date and time." };
  }

  const { data, error } = await admin.rpc("admin_change_financial_approval", {
    p_request_id: parsed.data.requestId,
    p_action: parsed.data.action,
    p_expected_revision: parsed.data.revision,
    p_effective_at: effectiveAt,
    p_approver_identity: isApproval && approval.success ? approval.data.approverIdentity : null,
    p_reference: isApproval && approval.success ? approval.data.reference : null,
    p_reason: parsed.data.reason,
    p_actor: userId,
  });
  if (error || data !== "recorded") {
    console.error("Unable to change financial approval:", error?.code ?? "unexpected_result");
    return {
      status: "error",
      message: "Approval could not be changed. Refresh and check its current status.",
    };
  }
  revalidatePath("/admin/payments");
  return { status: "success", message: "Financial approval change recorded." };
}
