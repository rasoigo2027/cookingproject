"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdminSession } from "@/lib/supabase/admin-session";
import { requireCookSession } from "@/lib/supabase/cook-session";
import {
  leaveRequestSchema,
  leavePreviewSchema,
  type LeavePreview,
} from "@/lib/validation/leave";

export type LeaveState = {
  status?: "success" | "error";
  message?: string;
  preview?: LeavePreview;
};
type State = LeaveState;

function refreshLeave() {
  for (const path of [
    "/cook/availability",
    "/cook/schedule",
    "/admin/leave",
    "/admin/workforce",
    "/admin/bookings",
  ])
    revalidatePath(path);
}

export async function submitCookLeave(
  _previous: State,
  form: FormData,
): Promise<State> {
  const { supabase } = await requireCookSession();
  const parsed = leaveRequestSchema.safeParse({
    date: form.get("date"),
    until: form.get("until") || form.get("date"),
    type: form.get("type"),
    start: form.get("start") ?? "",
    end: form.get("end") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Check the dates and times.",
    };
  }
  const { data, error } = await supabase.rpc("submit_cook_leave_range", {
    p_from: parsed.data.date,
    p_until: parsed.data.until,
    p_start: parsed.data.type === "partial" ? parsed.data.start : null,
    p_end: parsed.data.type === "partial" ? parsed.data.end : null,
    p_full_day: parsed.data.type === "full",
    p_reason: parsed.data.reason || null,
  });
  if (error) {
    console.error("leave.submit_failed", {
      code: error.code,
      message: error.message,
    });
    return {
      status: "error",
      message:
        "Could not submit leave. Use future dates, saved working hours and no overlap with pending or approved requests, then retry.",
    };
  }
  if (!z.uuid().safeParse(data).success) {
    console.error("leave.invalid_submission_response");
    return {
      status: "error",
      message:
        "Submission was not confirmed. Refresh your requests before retrying.",
    };
  }
  refreshLeave();
  return { status: "success", message: "Leave request submitted for review." };
}

export async function reviewCookLeave(
  _previous: State,
  form: FormData,
): Promise<State> {
  const { admin, userId } = await requireAdminSession();
  const parsed = z
    .object({
      id: z.uuid(),
      decision: z.enum(["approved", "rejected"]),
      note: z.string().trim().max(500),
    })
    .safeParse({
      id: form.get("id"),
      decision: form.get("decision"),
      note: form.get("note") ?? "",
    });
  if (!parsed.success)
    return {
      status: "error",
      message: "Check the review details and try again.",
    };
  const { data, error } = await admin.rpc("decide_cook_leave", {
    p_leave_id: parsed.data.id,
    p_actor: userId,
    p_decision: parsed.data.decision,
    p_note: parsed.data.note || null,
  });
  if (error) {
    console.error("leave.review_failed", {
      code: error.code,
      message: error.message,
    });
    return {
      status: "error",
      message: "Could not save the decision. Refresh and try again.",
    };
  }
  const result = z
    .object({ saved: z.boolean(), preview: leavePreviewSchema.optional() })
    .safeParse(data);
  if (!result.success) {
    console.error("leave.invalid_decision_response", result.error.issues);
    return {
      status: "error",
      message:
        "The decision was not confirmed. Refresh to verify the current status.",
    };
  }
  if (!result.data.saved)
    return {
      status: "error",
      message:
        "Approval was blocked and audited. Confirmed visits and bookings were not changed.",
      preview: result.data.preview,
    };
  refreshLeave();
  return { status: "success", message: "Leave decision saved." };
}

export async function previewCookLeave(
  _previous: State,
  form: FormData,
): Promise<State> {
  const { admin } = await requireAdminSession();
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success)
    return { status: "error", message: "Choose a leave request." };
  const { data, error } = await admin.rpc("preview_cook_leave", {
    p_leave_id: id.data,
  });
  const parsed = leavePreviewSchema.safeParse(data);
  if (error || !parsed.success) {
    console.error("leave.preview_failed", error ?? parsed.error);
    return {
      status: "error",
      message: "Could not check staffing and entitlement. Refresh and retry.",
    };
  }
  return {
    status: "success",
    preview: parsed.data,
    message:
      "Preview ready. Approval will recheck bookings and paid entitlement.",
  };
}

async function cancelLeave(form: FormData, asAdmin: boolean): Promise<State> {
  const session = asAdmin
    ? await requireAdminSession()
    : await requireCookSession();
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success)
    return { status: "error", message: "Choose a leave request." };
  const client = "admin" in session ? session.admin : session.supabase;
  const { error } = await client.rpc("cancel_cook_leave", {
    p_leave_id: id.data,
    p_admin_actor: "admin" in session ? session.userId : null,
  });
  if (error) {
    console.error("leave.cancel_failed", {
      code: error.code,
      message: error.message,
    });
    return {
      status: "error",
      message:
        "Cancellation was not saved. Cooks can cancel pending leave; only admins can cancel approved leave before the entire period starts. Refresh and retry.",
    };
  }
  refreshLeave();
  return {
    status: "success",
    message:
      "Leave cancelled. Capacity is restored where applicable; bookings and history were not changed.",
  };
}

export async function cancelCookLeave(_previous: State, form: FormData) {
  return cancelLeave(form, false);
}
export async function cancelAdminLeave(_previous: State, form: FormData) {
  return cancelLeave(form, true);
}

export async function overrideCookLeave(
  _previous: State,
  form: FormData,
): Promise<State> {
  const { admin, userId } = await requireAdminSession();
  const parsed = z
    .object({
      id: z.uuid(),
      reason: z.string().trim().min(10).max(500),
    })
    .safeParse({
      id: form.get("id"),
      reason: form.get("overrideReason"),
    });
  if (!parsed.success)
    return {
      status: "error",
      message:
        "Provide a documented capacity-shortage override reason of at least 10 characters.",
    };
  const { data, error } = await admin.rpc("override_cook_leave", {
    p_leave_id: parsed.data.id,
    p_actor: userId,
    p_reason: parsed.data.reason,
    p_capacity_snapshot: {
      submitted_at: new Date().toISOString(),
      source: "admin_leave_preview",
      leave_id: parsed.data.id,
    },
  });
  if (error) {
    console.error("leave.capacity_override_failed", {
      code: error.code,
      message: error.message,
    });
    return {
      status: "error",
      message:
        "Capacity override was not saved. Confirmed booking conflicts cannot be overridden.",
    };
  }
  const result = z
    .object({
      saved: z.boolean(),
      reason: z.string().optional(),
      preview: leavePreviewSchema.optional(),
    })
    .safeParse(data);
  if (!result.success)
    return {
      status: "error",
      message: "Override response was not confirmed. Refresh and review the leave.",
    };
  if (!result.data.saved)
    return {
      status: "error",
      message:
        result.data.reason ??
        "Override was blocked. Confirmed visits and bookings were not changed.",
      preview: result.data.preview,
    };
  refreshLeave();
  return {
    status: "success",
    message: "Capacity shortage was overridden and audited.",
  };
}
