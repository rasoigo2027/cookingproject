"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdminSession } from "@/lib/supabase/admin-session";

const reassignmentSchema = z.object({
  bookingId: z.uuid(),
  serviceDate: z.iso.date(),
  cookId: z.uuid(),
  reason: z.string().trim().min(1).max(500),
});

export type OccurrenceReassignmentState = {
  status?: "success" | "error";
  message?: string;
};

export async function reassignOccurrence(
  _previous: OccurrenceReassignmentState,
  formData: FormData,
): Promise<OccurrenceReassignmentState> {
  const { admin, userId } = await requireAdminSession();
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
  const { error } = await admin.rpc("reassign_booking_occurrence", {
    p_booking_id: parsed.data.bookingId,
    p_service_date: parsed.data.serviceDate,
    p_cook_id: parsed.data.cookId,
    p_admin_id: userId,
    p_reason: parsed.data.reason,
  });
  if (error) {
    const messages = new Set([
      "Choose a future scheduled recurring visit",
      "Cook is already assigned",
      "The visit has already started",
      "The replacement cook is not eligible or available",
      "The replacement cook cannot prepare non-vegetarian dishes",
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
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/subscriptions");
  revalidatePath("/cook/schedule");
  revalidatePath("/cook/dashboard");
  return { status: "success" as const, message: "Visit reassigned." };
}
