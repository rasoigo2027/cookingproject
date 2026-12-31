"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdminSession } from "@/lib/supabase/admin-session";
import { listAvailableCooksForOccurrence } from "@/lib/database/occurrence-matcher";
import {
  materializationPreviewSchema,
  materializationResultSchema,
  occurrenceScheduleRequestSchema,
  reschedulePreviewSchema,
  scheduleTimeSchema,
  legacyReassignmentPreviewSchema,
  type LegacyReassignmentPreview,
  type MaterializationPreview,
  type ReschedulePreview,
} from "@/lib/validation/occurrence-scheduling";

const reassignmentSchema = z.object({
  bookingId: z.uuid(),
  serviceDate: z.iso.date(),
  cookId: z.uuid(),
  reason: z.string().trim().min(1).max(500),
});

const assignmentSchema = reassignmentSchema.extend({
  occurrenceId: z.uuid(),
});

export type OccurrenceReassignmentState = {
  status?: "success" | "error";
  message?: string;
};

export type OccurrenceCookMatches = {
  status?: "success" | "error";
  message?: string;
  cooks?: { id: string; displayName: string }[];
};

export async function findOccurrenceCooks(
  _previous: OccurrenceCookMatches,
  formData: FormData,
): Promise<OccurrenceCookMatches> {
  const parsed = z
    .object({ bookingId: z.uuid(), occurrenceId: z.uuid() })
    .safeParse({
      bookingId: formData.get("bookingId"),
      occurrenceId: formData.get("occurrenceId"),
    });
  if (!parsed.success) {
    await requireAdminSession();
    return { status: "error", message: "This visit could not be found." };
  }
  const { data, error } = await listAvailableCooksForOccurrence(
    parsed.data.bookingId,
    parsed.data.occurrenceId,
  );
  if (error || !data) {
    console.error("Unable to find occurrence cooks:", error);
    return {
      status: "error",
      message: "Unable to check availability. Refresh and try again.",
    };
  }
  return {
    status: "success",
    cooks: data.map(({ id, display_name }) => ({
      id,
      displayName: display_name,
    })),
    message:
      data.length === 0
        ? "No eligible cooks are available. Check coverage, documents, leave and travel, then try again."
        : undefined,
  };
}

export async function reassignOccurrence(
  _previous: OccurrenceReassignmentState,
  formData: FormData,
): Promise<OccurrenceReassignmentState> {
  const { admin, userId } = await requireAdminSession();
  if (formData.has("occurrenceId")) {
    const parsed = assignmentSchema.safeParse({
      bookingId: formData.get("bookingId"),
      occurrenceId: formData.get("occurrenceId"),
      serviceDate: formData.get("serviceDate"),
      cookId: formData.get("cookId"),
      reason: formData.get("reason"),
    });
    if (!parsed.success) {
      return {
        status: "error",
        message: "Choose a visit and cook, and provide a reason.",
      };
    }
    const expectedCook = formData.has("expectedCookId")
      ? z.uuid().safeParse(formData.get("expectedCookId"))
      : null;
    if (expectedCook && !expectedCook.success) {
      return {
        status: "error",
        message: "Refresh this visit before reassigning.",
      };
    }
    const args = {
      p_booking_id: parsed.data.bookingId,
      p_occurrence_id: parsed.data.occurrenceId,
      p_service_date: parsed.data.serviceDate,
      p_cook_id: parsed.data.cookId,
      p_admin_id: userId,
      p_reason: parsed.data.reason,
    };
    const { error } = expectedCook?.success
      ? await admin.rpc("reassign_assigned_booking_occurrence", {
          ...args,
          p_expected_cook_id: expectedCook.data,
        })
      : await admin.rpc("assign_booking_occurrence", args);
    if (error) {
      const messages = new Set([
        "Occurrence not found or booking unavailable",
        "The occurrence is already assigned or unavailable",
        "Choose a future occurrence",
        "The selected cook is not eligible or available",
        "The occurrence assignment changed; refresh and try again",
        "Cook is already assigned",
        "Visit execution requires admin review before reassignment",
        "An active visit requires admin review before changing its assignment",
      ]);
      if (!messages.has(error.message))
        console.error("Unable to assign occurrence:", error);
      return {
        status: "error",
        message: messages.has(error.message)
          ? error.message
          : "Unable to assign this visit. Refresh and try again.",
      };
    }
    refreshScheduling();
    return {
      status: "success",
      message: expectedCook ? "Visit reassigned." : "Visit assigned.",
    };
  }
  const parsed = reassignmentSchema.safeParse({
    bookingId: formData.get("bookingId"),
    serviceDate: formData.get("serviceDate"),
    cookId: formData.get("cookId"),
    reason: formData.get("reason"),
  });
  if (!parsed.success) {
    return {
      status: "error" as const,
      message: "Choose a visit date and cook, and provide a reason.",
    };
  }
  const expectedLegacyCook = formData.has("expectedCookId")
    ? z.object({ cook: z.uuid(), confirmed: z.literal("yes") }).safeParse({
        cook: formData.get("expectedCookId"),
        confirmed: formData.get("confirmed"),
      })
    : null;
  if (expectedLegacyCook && !expectedLegacyCook.success)
    return {
      status: "error",
      message: "Refresh the replacement preview and confirm the change.",
    };
  const { error } = await admin.rpc("reassign_booking_occurrence", {
    p_booking_id: parsed.data.bookingId,
    p_service_date: parsed.data.serviceDate,
    p_cook_id: parsed.data.cookId,
    p_admin_id: userId,
    p_reason: parsed.data.reason,
    ...(expectedLegacyCook?.success
      ? { p_expected_cook_id: expectedLegacyCook.data.cook }
      : {}),
  });
  if (error) {
    const messages = new Set([
      "Choose a future scheduled recurring visit",
      "Cook is already assigned",
      "The visit has already started",
      "The replacement cook is not eligible or available",
      "The replacement cook cannot prepare non-vegetarian dishes",
      "Individual visits exist for this booking; use occurrence assignment",
      "The occurrence assignment changed; refresh and try again",
    ]);
    if (!messages.has(error.message)) {
      console.error("Unable to reassign occurrence:", error);
    }
    return {
      status: "error" as const,
      message: messages.has(error.message)
        ? error.message
        : "Unable to reassign this visit. Refresh and try again.",
    };
  }
  refreshScheduling();
  return { status: "success" as const, message: "Visit reassigned." };
}

export type MaterializationState = OccurrenceReassignmentState & {
  preview?: MaterializationPreview;
};
export type RescheduleState = OccurrenceReassignmentState & {
  preview?: ReschedulePreview;
  previewKey?: string;
};
export type LegacyReassignmentState = OccurrenceReassignmentState & {
  preview?: LegacyReassignmentPreview;
  previewKey?: string;
};
export async function previewLegacyOccurrenceReplacement(
  _previous: LegacyReassignmentState,
  form: FormData,
): Promise<LegacyReassignmentState> {
  const { admin } = await requireAdminSession();
  const request = z
    .object({ bookingId: z.uuid(), date: z.iso.date() })
    .safeParse({
      bookingId: form.get("bookingId"),
      date: form.get("serviceDate"),
    });
  if (!request.success)
    return { status: "error", message: "Choose a valid legacy visit date." };
  const result = await admin.rpc("preview_legacy_occurrence_reassignment", {
    p_booking_id: request.data.bookingId,
    p_service_date: request.data.date,
  });
  const parsed = legacyReassignmentPreviewSchema.safeParse(result.data);
  if (result.error || !parsed.success) {
    console.error(
      "scheduling.legacy_replacement_preview_failed",
      result.error ?? parsed.error,
    );
    return {
      status: "error",
      message:
        result.error?.message ??
        "Unable to preview replacements. Refresh and try again.",
    };
  }
  return {
    status: "success",
    preview: parsed.data,
    previewKey: request.data.date,
  };
}

function refreshScheduling() {
  for (const path of [
    "/admin/bookings",
    "/admin/subscriptions",
    "/admin/workforce",
    "/cook/schedule",
    "/cook/dashboard",
    "/customer/bookings",
    "/customer/subscriptions",
  ])
    revalidatePath(path);
}

export async function previewBookingOccurrences(
  _previous: MaterializationState,
  form: FormData,
): Promise<MaterializationState> {
  const { admin } = await requireAdminSession();
  const id = z.uuid().safeParse(form.get("bookingId"));
  if (!id.success)
    return { status: "error", message: "Choose a valid booking." };
  const result = await admin.rpc("preview_booking_occurrences", {
    p_booking_id: id.data,
  });
  const parsed = materializationPreviewSchema.safeParse(result.data);
  if (result.error || !parsed.success) {
    console.error(
      "scheduling.materialization_preview_failed",
      result.error ?? parsed.error,
    );
    return {
      status: "error",
      message: "Unable to preview future visits. Refresh and try again.",
    };
  }
  return { status: "success", preview: parsed.data };
}

export async function materializeBookingOccurrences(
  _previous: MaterializationState,
  form: FormData,
): Promise<MaterializationState> {
  const { admin, userId } = await requireAdminSession();
  const request = z
    .object({
      bookingId: z.uuid(),
      reason: z.string().trim().min(1).max(500),
      confirmed: z.literal("yes"),
      signature: z.string().regex(/^[a-f0-9]{32}$/),
    })
    .safeParse({
      bookingId: form.get("bookingId"),
      reason: form.get("reason"),
      confirmed: form.get("confirmed"),
      signature: form.get("signature"),
    });
  if (!request.success)
    return {
      status: "error",
      message:
        "Preview the visits, provide a reason and confirm materialization.",
    };
  const result = await admin.rpc("materialize_booking_occurrences", {
    p_booking_id: request.data.bookingId,
    p_actor: userId,
    p_reason: request.data.reason,
    p_signature: request.data.signature,
  });
  const parsed = materializationResultSchema.safeParse(result.data);
  if (result.error || !parsed.success) {
    console.error(
      "scheduling.materialization_failed",
      result.error ?? parsed.error,
    );
    return {
      status: "error",
      message:
        "Materialization was not confirmed. Refresh before retrying; existing reservations remain protected.",
    };
  }
  refreshScheduling();
  const conflicts = parsed.data.visits.filter(
    (visit) => visit.status === "conflict",
  ).length;
  return {
    status: conflicts ? "error" : "success",
    preview: parsed.data,
    message: `${parsed.data.created} visits created. ${conflicts} blocked; legacy reservations retained. Safe retries skip existing visits.`,
  };
}

export async function previewOccurrenceReschedule(
  _previous: RescheduleState,
  form: FormData,
): Promise<RescheduleState> {
  const { admin } = await requireAdminSession();
  const request = occurrenceScheduleRequestSchema.safeParse({
    bookingId: form.get("bookingId"),
    occurrenceId: form.get("occurrenceId"),
    date: form.get("date"),
    start: form.get("start"),
  });
  if (!request.success)
    return {
      status: "error",
      message: "Choose a valid visit date and start time.",
    };
  const result = await admin.rpc("preview_occurrence_reschedule", {
    p_booking_id: request.data.bookingId,
    p_occurrence_id: request.data.occurrenceId,
    p_date: request.data.date,
    p_start: request.data.start,
  });
  const parsed = reschedulePreviewSchema.safeParse(result.data);
  if (result.error || !parsed.success) {
    console.error(
      "scheduling.reschedule_preview_failed",
      result.error ?? parsed.error,
    );
    return {
      status: "error",
      message:
        result.error?.message ??
        "Unable to confirm replacement availability. Refresh and retry.",
    };
  }
  return {
    status: "success",
    preview: parsed.data,
    previewKey: `${request.data.date}|${request.data.start}`,
  };
}

export async function rescheduleOccurrence(
  _previous: RescheduleState,
  form: FormData,
): Promise<RescheduleState> {
  const { admin, userId } = await requireAdminSession();
  const request = occurrenceScheduleRequestSchema
    .extend({
      expectedDate: z.iso.date(),
      expectedStart: scheduleTimeSchema,
      expectedCookId: z.uuid().nullable(),
      cookId: z.uuid(),
      reason: z.string().trim().min(1).max(500),
      confirmed: z.literal("yes"),
    })
    .safeParse({
      bookingId: form.get("bookingId"),
      occurrenceId: form.get("occurrenceId"),
      date: form.get("date"),
      start: form.get("start"),
      expectedDate: form.get("expectedDate"),
      expectedStart: form.get("expectedStart"),
      expectedCookId: form.get("expectedCookId") || null,
      cookId: form.get("cookId"),
      reason: form.get("reason"),
      confirmed: form.get("confirmed"),
    });
  if (!request.success)
    return {
      status: "error",
      message:
        "Preview a replacement, choose an eligible cook and confirm the change with a reason.",
    };
  const data = request.data;
  const result = await admin.rpc("reschedule_booking_occurrence", {
    p_booking_id: data.bookingId,
    p_occurrence_id: data.occurrenceId,
    p_expected_date: data.expectedDate,
    p_expected_start: data.expectedStart,
    p_expected_cook_id: data.expectedCookId,
    p_date: data.date,
    p_start: data.start,
    p_cook_id: data.cookId,
    p_actor: userId,
    p_reason: data.reason,
  });
  if (result.error || !z.uuid().safeParse(result.data).success) {
    console.error("scheduling.reschedule_failed", result.error);
    return {
      status: "error",
      message:
        result.error?.message ??
        "Schedule change was not confirmed. Refresh before retrying.",
    };
  }
  refreshScheduling();
  return {
    status: "success",
    message:
      "Individual visit rescheduled. The parent booking and other visits are unchanged.",
  };
}
