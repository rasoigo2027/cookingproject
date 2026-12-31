import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const requireAdminSession = vi.hoisted(() => vi.fn());
const listAvailableCooksForOccurrence = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin-session", () => ({ requireAdminSession }));
vi.mock("@/lib/database/occurrence-matcher", () => ({
  listAvailableCooksForOccurrence,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import {
  findOccurrenceCooks,
  reassignOccurrence,
  previewBookingOccurrences,
  materializeBookingOccurrences,
  previewOccurrenceReschedule,
  rescheduleOccurrence,
  previewLegacyOccurrenceReplacement,
} from "@/app/actions/admin-occurrence";
import { revalidatePath } from "next/cache";

const bookingId = "a4000000-0000-4000-8000-000000000008";
const cookId = "a4000000-0000-4000-8000-000000000004";

function form() {
  const data = new FormData();
  data.set("bookingId", bookingId);
  data.set("serviceDate", "2030-01-08");
  data.set("cookId", cookId);
  data.set("reason", "Coverage");
  return data;
}

const occurrenceId = "a4000000-0000-4000-8000-000000000009";
const signature = "01234567890123456789012345678901";
const materialization = {
  booking_id: bookingId,
  horizon_days: 28,
  signature,
  visits: [
    {
      date: "2030-01-08",
      start: "09:00:00",
      end: "10:00:00",
      cook_id: cookId,
      occurrence_id: null,
      status: "ready",
      reason: null,
    },
  ],
};
const capacity = {
  eligible: true,
  working_day: true,
  configured: true,
  capacity_minutes: 480,
  cooking_minutes: 60,
  travel_minutes: 0,
  buffer_minutes: 10,
  total_minutes: 70,
  within_capacity: true,
  workload_known: true,
  schedule_conflict: false,
};
function scheduleForm() {
  const request = form();
  request.set("occurrenceId", occurrenceId);
  request.set("date", "2030-01-09");
  request.set("start", "10:30");
  request.set("expectedDate", "2030-01-08");
  request.set("expectedStart", "09:00:00");
  request.set("expectedCookId", "a4000000-0000-4000-8000-000000000003");
  request.set("confirmed", "yes");
  return request;
}

describe("admin occurrence reassignment", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ error: null });
    requireAdminSession.mockReset().mockResolvedValue({
      admin: { rpc },
      userId: "admin-id",
    });
    listAvailableCooksForOccurrence.mockReset().mockResolvedValue({
      data: [{ id: cookId, display_name: "Eligible cook" }],
      error: null,
    });
  });

  it("uses the authenticated admin identity for the reassignment", async () => {
    expect((await reassignOccurrence({}, form())).status).toBe("success");
    expect(rpc).toHaveBeenCalledWith("reassign_booking_occurrence", {
      p_booking_id: bookingId,
      p_service_date: "2030-01-08",
      p_cook_id: cookId,
      p_admin_id: "admin-id",
      p_reason: "Coverage",
    });
  });

  it("rejects unauthorized users and invalid requests", async () => {
    requireAdminSession.mockRejectedValueOnce(new Error("not authorized"));
    await expect(reassignOccurrence({}, form())).rejects.toThrow(
      "not authorized",
    );
    const invalid = form();
    invalid.set("reason", " ");
    expect((await reassignOccurrence({}, invalid)).status).toBe("error");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports an ineligible replacement", async () => {
    rpc.mockResolvedValueOnce({
      error: { message: "The replacement cook is not eligible or available" },
    });
    expect(await reassignOccurrence({}, form())).toEqual({
      status: "error",
      message: "The replacement cook is not eligible or available",
    });
  });

  it("assigns an occurrence using the authenticated administrator", async () => {
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    request.set("adminId", "attacker-controlled-id");
    expect(await reassignOccurrence({}, request)).toEqual({
      status: "success",
      message: "Visit assigned.",
    });

    expect(rpc).toHaveBeenCalledWith("assign_booking_occurrence", {
      p_booking_id: bookingId,
      p_occurrence_id: "a4000000-0000-4000-8000-000000000009",
      p_service_date: "2030-01-08",
      p_cook_id: cookId,
      p_admin_id: "admin-id",
      p_reason: "Coverage",
    });
  });

  it("reassigns the exact occurrence only if the expected cook still matches", async () => {
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    request.set("expectedCookId", "a4000000-0000-4000-8000-000000000003");
    expect(await reassignOccurrence({}, request)).toEqual({
      status: "success",
      message: "Visit reassigned.",
    });
    expect(rpc).toHaveBeenCalledWith("reassign_assigned_booking_occurrence", {
      p_booking_id: bookingId,
      p_occurrence_id: "a4000000-0000-4000-8000-000000000009",
      p_service_date: "2030-01-08",
      p_expected_cook_id: "a4000000-0000-4000-8000-000000000003",
      p_cook_id: cookId,
      p_admin_id: "admin-id",
      p_reason: "Coverage",
    });
  });

  it("checks matches for the exact booking and occurrence", async () => {
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    expect(await findOccurrenceCooks({}, request)).toEqual({
      status: "success",
      cooks: [{ id: cookId, displayName: "Eligible cook" }],
      message: undefined,
    });
    expect(listAvailableCooksForOccurrence).toHaveBeenCalledWith(
      bookingId,
      "a4000000-0000-4000-8000-000000000009",
    );
  });

  it("does not return matches without an admin session", async () => {
    listAvailableCooksForOccurrence.mockRejectedValueOnce(
      new Error("not authorized"),
    );
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    await expect(findOccurrenceCooks({}, request)).rejects.toThrow(
      "not authorized",
    );
  });

  it("does not fall back when the matcher rejects the occurrence", async () => {
    listAvailableCooksForOccurrence.mockResolvedValueOnce({
      data: null,
      error: { message: "Occurrence not found or booking unavailable" },
    });
    const logger = vi.spyOn(console, "error").mockImplementation(() => {});
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    expect(await findOccurrenceCooks({}, request)).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
    logger.mockRestore();
  });

  it("rejects malformed occurrence requests instead of using the legacy action", async () => {
    const request = form();
    request.set("occurrenceId", "invalid");
    expect(await reassignOccurrence({}, request)).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not submit occurrence assignments without an authorized session", async () => {
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    requireAdminSession.mockRejectedValueOnce(new Error("not authorized"));
    await expect(reassignOccurrence({}, request)).rejects.toThrow(
      "not authorized",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports an unavailable occurrence cook", async () => {
    const request = form();
    request.set("occurrenceId", "a4000000-0000-4000-8000-000000000009");
    rpc.mockResolvedValueOnce({
      error: { message: "The selected cook is not eligible or available" },
    });
    expect(await reassignOccurrence({}, request)).toEqual({
      status: "error",
      message: "The selected cook is not eligible or available",
    });
  });

  it("authorizes every new scheduling action before reading or writing", async () => {
    requireAdminSession.mockRejectedValue(new Error("not authorized"));
    for (const action of [
      previewBookingOccurrences,
      materializeBookingOccurrences,
      previewOccurrenceReschedule,
      rescheduleOccurrence,
      previewLegacyOccurrenceReplacement,
    ])
      await expect(action({}, scheduleForm())).rejects.toThrow(
        "not authorized",
      );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("requires explicit materialization confirmation and a preview signature", async () => {
    expect((await materializeBookingOccurrences({}, form())).status).toBe(
      "error",
    );
    expect(rpc).not.toHaveBeenCalled();
    const request = form();
    request.set("confirmed", "yes");
    request.set("signature", signature);
    request.set("actor", "untrusted");
    rpc.mockResolvedValueOnce({
      data: {
        ...materialization,
        created: 1,
        visits: [
          {
            ...materialization.visits[0],
            status: "created",
            occurrence_id: occurrenceId,
          },
        ],
      },
      error: null,
    });
    expect((await materializeBookingOccurrences({}, request)).status).toBe(
      "success",
    );
    expect(rpc).toHaveBeenCalledWith("materialize_booking_occurrences", {
      p_booking_id: bookingId,
      p_actor: "admin-id",
      p_reason: "Coverage",
      p_signature: signature,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/workforce");
    expect(revalidatePath).toHaveBeenCalledWith("/customer/bookings");
  });

  it("retains explicit per-date conflicts rather than reporting full materialization success", async () => {
    const request = form();
    request.set("confirmed", "yes");
    request.set("signature", signature);
    rpc.mockResolvedValueOnce({
      data: {
        ...materialization,
        created: 0,
        visits: [
          {
            ...materialization.visits[0],
            status: "conflict",
            reason: "Approved leave overlaps this visit.",
          },
        ],
      },
      error: null,
    });
    expect(await materializeBookingOccurrences({}, request)).toMatchObject({
      status: "error",
      preview: {
        created: 0,
        visits: [
          {
            status: "conflict",
            reason: "Approved leave overlaps this visit.",
          },
        ],
      },
    });
  });

  it("rejects malformed materialization responses and reports the error", async () => {
    rpc.mockResolvedValueOnce({
      data: { ...materialization, signature: "invalid" },
      error: null,
    });
    const logger = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await previewBookingOccurrences({}, form())).status).toBe("error");
    expect(logger).toHaveBeenCalled();
    logger.mockRestore();
  });

  it("validates request-specific preview capacity and binds it to the requested date and time", async () => {
    rpc.mockResolvedValueOnce({
      data: {
        date: "2030-01-09",
        start: "10:30:00",
        end: "11:30:00",
        duration_minutes: 60,
        cooks: [{ id: cookId, display_name: "Eligible cook", capacity }],
        current_capacity: capacity,
        conflicts: [],
      },
      error: null,
    });
    expect(await previewOccurrenceReschedule({}, scheduleForm())).toMatchObject(
      {
        status: "success",
        previewKey: "2030-01-09|10:30",
        preview: { current_capacity: { total_minutes: 70 } },
      },
    );
    const request = scheduleForm();
    request.set("start", "25:00");
    expect((await previewOccurrenceReschedule({}, request)).status).toBe(
      "error",
    );
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("passes a trusted actor and the expected individual schedule to rescheduling", async () => {
    rpc.mockResolvedValueOnce({ data: occurrenceId, error: null });
    const request = scheduleForm();
    request.set("actor", "untrusted");
    expect((await rescheduleOccurrence({}, request)).status).toBe("success");
    expect(rpc).toHaveBeenCalledWith("reschedule_booking_occurrence", {
      p_booking_id: bookingId,
      p_occurrence_id: occurrenceId,
      p_expected_date: "2030-01-08",
      p_expected_start: "09:00:00",
      p_expected_cook_id: "a4000000-0000-4000-8000-000000000003",
      p_date: "2030-01-09",
      p_start: "10:30",
      p_cook_id: cookId,
      p_actor: "admin-id",
      p_reason: "Coverage",
    });
  });

  it("rejects invalid expected times, unconfirmed changes and success-shaped empty SQL responses", async () => {
    const request = scheduleForm();
    request.set("expectedStart", "invalid");
    expect((await rescheduleOccurrence({}, request)).status).toBe("error");
    request.set("expectedStart", "09:00:00");
    request.delete("confirmed");
    expect((await rescheduleOccurrence({}, request)).status).toBe("error");
    expect(rpc).not.toHaveBeenCalled();
    request.set("confirmed", "yes");
    rpc.mockResolvedValueOnce({ data: null, error: null });
    const logger = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await rescheduleOccurrence({}, request)).status).toBe("error");
    expect(logger).toHaveBeenCalled();
    logger.mockRestore();
  });

  it("previews retained legacy replacements and guards their expected cook", async () => {
    rpc.mockResolvedValueOnce({
      data: {
        booking_id: bookingId,
        service_date: "2030-01-08",
        current_cook_id: cookId,
        cooks: [],
        current_capacity: capacity,
        conflicts: [],
      },
      error: null,
    });
    expect(await previewLegacyOccurrenceReplacement({}, form())).toMatchObject({
      status: "success",
      previewKey: "2030-01-08",
    });
    const request = form();
    request.set("expectedCookId", cookId);
    expect((await reassignOccurrence({}, request)).status).toBe("error");
    request.set("confirmed", "yes");
    rpc.mockResolvedValueOnce({ error: null });
    expect((await reassignOccurrence({}, request)).status).toBe("success");
    expect(rpc).toHaveBeenLastCalledWith("reassign_booking_occurrence", {
      p_booking_id: bookingId,
      p_service_date: "2030-01-08",
      p_cook_id: cookId,
      p_admin_id: "admin-id",
      p_reason: "Coverage",
      p_expected_cook_id: cookId,
    });
  });
});
