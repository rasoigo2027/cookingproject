"use server";

import { revalidatePath } from "next/cache";
import { requireAdminSession } from "@/lib/supabase/admin-session";
import { getIndiaDateKey } from "@/lib/cook-schedule";
import {
  availabilityOverrideSchema,
  availabilityProposal,
  availabilitySaveResultSchema,
  type AvailabilityConflict,
} from "@/lib/validation/workforce-availability";

export type AvailabilityChangeState = {
  status?: "success" | "error";
  message?: string;
  checked?: boolean;
  conflicts?: AvailabilityConflict[];
};

async function changeAvailability(
  formData: FormData,
  save: boolean,
): Promise<AvailabilityChangeState> {
  const parsed = availabilityOverrideSchema.safeParse({
    cookId: formData.get("cookId"),
    replaceId: formData.get("replaceId") || null,
    remove: formData.get("remove") === "true",
    validFrom: formData.get("validFrom"),
    validUntil: formData.get("validUntil"),
    weekday: formData.get("weekday"),
    dayOff: formData.get("dayOff") === "on",
    morningFrom: formData.get("morningFrom") ?? "",
    morningTo: formData.get("morningTo") ?? "",
    eveningFrom: formData.get("eveningFrom") ?? "",
    eveningTo: formData.get("eveningTo") ?? "",
  });
  if (!parsed.success) {
    return {
      status: "error",
      message:
        parsed.error.issues[0]?.message ?? "Check the proposed availability.",
    };
  }
  if (
    !parsed.data.remove &&
    parsed.data.validFrom < getIndiaDateKey(new Date())
  ) {
    return {
      status: "error",
      message: "Past availability is retained. Choose today or a future date.",
    };
  }
  const { admin, userId } = await requireAdminSession();
  const args = {
    p_cook_id: parsed.data.cookId,
    p_replace_id: parsed.data.replaceId,
    p_proposed: availabilityProposal(parsed.data),
  };
  const result = save
    ? await admin.rpc("save_cook_availability_override", {
        ...args,
        p_actor_id: userId,
      })
    : await admin.rpc("preview_cook_availability_override", args);
  if (result.error) {
    console.error("workforce.availability_change_failed", {
      code: result.error.code,
      message: result.error.message,
    });
    return {
      status: "error",
      message:
        "Couldn't check or save this availability. Check for overlapping overrides, refresh and retry.",
    };
  }
  const decoded = availabilitySaveResultSchema.safeParse(
    save ? result.data : { saved: false, conflicts: result.data },
  );
  if (!decoded.success) {
    console.error(
      "workforce.availability_invalid_response",
      decoded.error.issues,
    );
    return {
      status: "error",
      message:
        "Couldn't confirm the availability response. Refresh to verify the current hours before retrying.",
    };
  }
  const response = decoded.data;
  if (response.conflicts.length > 0) {
    return {
      status: "error",
      checked: true,
      message: save
        ? "Availability was not changed. The rejected attempt was recorded. Adjust the proposal and check again."
        : "These confirmed visits would be affected. Availability cannot be saved; adjust the proposal and check again.",
      conflicts: response.conflicts,
    };
  }
  if (save && !response.saved) {
    console.error("workforce.availability_missing_outcome");
    return {
      status: "error",
      message:
        "Saving was not confirmed. Refresh to verify the current hours before retrying.",
    };
  }
  if (save) {
    revalidatePath("/admin/workforce");
    revalidatePath("/cook/availability");
    revalidatePath("/cook/schedule");
  }
  return {
    status: "success",
    checked: true,
    message: save
      ? "Dated availability saved. Confirmed bookings were not changed."
      : "No confirmed visits conflict. Saving will check again before applying the change.",
    conflicts: [],
  };
}

export async function previewWorkforceAvailability(
  _previous: AvailabilityChangeState,
  formData: FormData,
) {
  return changeAvailability(formData, false);
}

export async function saveWorkforceAvailability(
  _previous: AvailabilityChangeState,
  formData: FormData,
) {
  return changeAvailability(formData, true);
}
