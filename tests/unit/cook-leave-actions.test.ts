import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireCookSession: vi.fn(),
  requireAdminSession: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/supabase/cook-session", () => ({
  requireCookSession: mocks.requireCookSession,
}));
vi.mock("@/lib/supabase/admin-session", () => ({
  requireAdminSession: mocks.requireAdminSession,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import {
  cancelAdminLeave,
  cancelCookLeave,
  previewCookLeave,
  overrideCookLeave,
  reviewCookLeave,
  submitCookLeave,
} from "@/app/actions/cook-leave";

describe("cook leave actions", () => {
  beforeEach(() => vi.resetAllMocks());

  it("requires an admin session before reviewing leave", async () => {
    mocks.requireAdminSession.mockRejectedValue(new Error("not admin"));
    await expect(reviewCookLeave({}, new FormData())).rejects.toThrow(
      "not admin",
    );
  });

  it("requires a cook session before submitting leave", async () => {
    mocks.requireCookSession.mockRejectedValue(new Error("not cook"));
    await expect(submitCookLeave({}, new FormData())).rejects.toThrow(
      "not cook",
    );
  });

  it("rejects a partial interval ending before it starts", async () => {
    const rpc = vi.fn();
    mocks.requireCookSession.mockResolvedValue({ supabase: { rpc } });
    const form = new FormData();
    form.set("date", "2027-01-02");
    form.set("type", "partial");
    form.set("start", "15:00");
    form.set("end", "14:00");
    form.set("reason", "Appointment");
    expect(await submitCookLeave({}, form)).toMatchObject({ status: "error" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not claim success without the persisted submission id", async () => {
    const rpc = vi.fn().mockResolvedValue({ error: null, data: null });
    mocks.requireCookSession.mockResolvedValue({ supabase: { rpc } });
    const form = new FormData();
    form.set("date", "2027-01-02");
    form.set("type", "full");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await submitCookLeave({}, form);
    log.mockRestore();
    expect(result.status).toBe("error");
    expect(result.message).toContain("Submission was not confirmed");
  });

  it("sends a full-day request without partial times", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({
        error: null,
        data: "ed300000-0000-4000-8000-000000000002",
      });
    mocks.requireCookSession.mockResolvedValue({ supabase: { rpc } });
    const form = new FormData();
    form.set("date", "2027-01-02");
    form.set("type", "full");
    form.set("reason", "Appointment");
    expect(await submitCookLeave({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith("submit_cook_leave_range", {
      p_from: "2027-01-02",
      p_until: "2027-01-02",
      p_start: null,
      p_end: null,
      p_full_day: true,
      p_reason: "Appointment",
    });
  });
  it("accepts an optional reason and bounded full-day date range", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({
        error: null,
        data: "ed300000-0000-4000-8000-000000000002",
      });
    mocks.requireCookSession.mockResolvedValue({ supabase: { rpc } });
    const form = new FormData();
    form.set("date", "2027-01-01");
    form.set("until", "2027-01-31");
    form.set("type", "full");
    expect(await submitCookLeave({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith(
      "submit_cook_leave_range",
      expect.objectContaining({ p_reason: null, p_until: "2027-01-31" }),
    );
    form.set("until", "2027-02-01");
    expect(await submitCookLeave({}, form)).toMatchObject({ status: "error" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("requires authorized sessions for cancellation and preview", async () => {
    mocks.requireCookSession.mockRejectedValue(new Error("not cook"));
    mocks.requireAdminSession.mockRejectedValue(new Error("not admin"));
    await expect(cancelCookLeave({}, new FormData())).rejects.toThrow(
      "not cook",
    );
    await expect(cancelAdminLeave({}, new FormData())).rejects.toThrow(
      "not admin",
    );
    await expect(previewCookLeave({}, new FormData())).rejects.toThrow(
      "not admin",
    );
  });
  it("returns current SQL conflicts instead of reporting a blocked approval as success", async () => {
    const preview = { conflicts: [], impact: [], entitlement: [] };
    const rpc = vi
      .fn()
      .mockResolvedValue({ error: null, data: { saved: false, preview } });
    mocks.requireAdminSession.mockResolvedValue({
      admin: { rpc },
      userId: "admin",
    });
    const form = new FormData();
    form.set("id", "ed300000-0000-4000-8000-000000000002");
    form.set("decision", "approved");
    expect(await reviewCookLeave({}, form)).toMatchObject({
      status: "error",
      preview,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it("refreshes workforce capacity after authorized cancellation", async () => {
    const rpc = vi.fn().mockResolvedValue({ error: null });
    mocks.requireAdminSession.mockResolvedValue({
      admin: { rpc },
      userId: "admin",
    });
    const form = new FormData();
    form.set("id", "ed300000-0000-4000-8000-000000000002");
    expect(await cancelAdminLeave({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith("cancel_cook_leave", {
      p_leave_id: "ed300000-0000-4000-8000-000000000002",
      p_admin_actor: "admin",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/workforce");
  });
  it("requires a reason and records an audited capacity override", async () => {
    const rpc = vi.fn().mockResolvedValue({
      error: null,
      data: { saved: true, preview: { conflicts: [], impact: [], entitlement: [] } },
    });
    mocks.requireAdminSession.mockResolvedValue({
      admin: { rpc },
      userId: "admin",
    });
    const missing = new FormData();
    missing.set("id", "ed300000-0000-4000-8000-000000000002");
    missing.set("overrideReason", "short");
    expect(await overrideCookLeave({}, missing)).toMatchObject({ status: "error" });
    expect(rpc).not.toHaveBeenCalled();

    missing.set("overrideReason", "Documented shortage approved by operations");
    expect(await overrideCookLeave({}, missing)).toMatchObject({ status: "success" });
    expect(rpc).toHaveBeenCalledWith("override_cook_leave", {
      p_leave_id: "ed300000-0000-4000-8000-000000000002",
      p_actor: "admin",
      p_reason: "Documented shortage approved by operations",
      p_capacity_snapshot: expect.objectContaining({
        source: "admin_leave_preview",
      }),
    });
  });
});
