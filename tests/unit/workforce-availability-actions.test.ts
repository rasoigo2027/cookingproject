import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminSession: vi.fn(),
  requireCookSession: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/supabase/admin-session", () => ({
  requireAdminSession: mocks.requireAdminSession,
}));
vi.mock("@/lib/supabase/cook-session", () => ({
  requireCookSession: mocks.requireCookSession,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import {
  previewWorkforceAvailability,
  saveWorkforceAvailability,
} from "@/app/actions/workforce-availability";
import { updateCookAvailability } from "@/app/actions/cook-portal";

const cookId = "ee000000-0000-4000-8000-000000000002";
const actorId = "ee000000-0000-4000-8000-000000000004";
const conflicts = [
  {
    cook_id: cookId,
    cook_name: "Cook fixture",
    booking_id: "booking",
    occurrence_id: "visit-1",
    date: "2030-01-05",
    start: "09:00",
    end: "10:00",
    recurring_series: false,
    reason: "Confirmed visit would be on a day off",
  },
  {
    cook_id: cookId,
    cook_name: "Cook fixture",
    booking_id: "booking",
    occurrence_id: "visit-2",
    date: "2030-01-05",
    start: "17:00",
    end: "18:00",
    recurring_series: false,
    reason: "Confirmed visit would be on a day off",
  },
];

function datedForm() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    cookId,
    validFrom: "2030-01-05",
    validUntil: "2030-01-05",
    weekday: "6",
    dayOff: "on",
  }))
    form.set(key, value);
  return form;
}

function weeklyForm() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    servicePostalCodes: "411001",
    availableFrom: "08:00",
    availableTo: "12:00",
    eveningFrom: "16:00",
    eveningTo: "20:00",
  }))
    form.set(key, value);
  form.append("availableWeekdays", "6");
  return form;
}

describe("protected workforce availability actions", () => {
  beforeEach(() => vi.resetAllMocks());

  it("requires an admin session for a valid dated proposal", async () => {
    mocks.requireAdminSession.mockRejectedValue(new Error("not admin"));
    await expect(previewWorkforceAvailability({}, datedForm())).rejects.toThrow(
      "not admin",
    );
  });

  it("previews every conflicting individual visit without mutating availability", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: conflicts, error: null });
    mocks.requireAdminSession.mockResolvedValue({
      admin: { rpc },
      userId: actorId,
    });
    expect(await previewWorkforceAvailability({}, datedForm())).toMatchObject({
      status: "error",
      checked: true,
      conflicts,
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith(
      "preview_cook_availability_override",
      expect.objectContaining({ p_cook_id: cookId }),
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("saves through the locked recheck RPC with the verified administrator identity", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { saved: true, conflicts: [] }, error: null });
    mocks.requireAdminSession.mockResolvedValue({
      admin: { rpc },
      userId: actorId,
    });
    expect(await saveWorkforceAvailability({}, datedForm())).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith("save_cook_availability_override", {
      p_cook_id: cookId,
      p_actor_id: actorId,
      p_replace_id: null,
      p_proposed: {
        valid_from: "2030-01-05",
        valid_until: "2030-01-05",
        weekday: 6,
        is_day_off: true,
        morning_from: null,
        morning_to: null,
        evening_from: null,
        evening_to: null,
      },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/workforce");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/cook/availability");
  });

  it("does not claim success or refresh the view when a concurrent confirmed visit rejects saving", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { saved: false, conflicts }, error: null });
    mocks.requireAdminSession.mockResolvedValue({
      admin: { rpc },
      userId: actorId,
    });
    expect(await saveWorkforceAvailability({}, datedForm())).toMatchObject({
      status: "error",
      conflicts,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("uses the audited cook wrapper and returns rejected weekly conflicts", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { saved: false, conflicts }, error: null });
    mocks.requireCookSession.mockResolvedValue({ supabase: { rpc } });
    expect(await updateCookAvailability({}, weeklyForm())).toMatchObject({
      status: "error",
      conflicts,
    });
    expect(rpc).toHaveBeenCalledWith(
      "update_cook_workforce_availability",
      expect.objectContaining({
        p_available_from: "08:00",
        p_evening_to: "20:00",
        p_available_weekdays: [6],
      }),
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refreshes admin capacity after a successful weekly change", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { saved: true, conflicts: [] }, error: null });
    mocks.requireCookSession.mockResolvedValue({ supabase: { rpc } });
    expect(await updateCookAvailability({}, weeklyForm())).toMatchObject({
      status: "success",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/workforce");
  });
});
