import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const requireAdminSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin-session", () => ({ requireAdminSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { reassignOccurrence } from "@/app/actions/admin-occurrence";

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

describe("admin occurrence reassignment", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ error: null });
    requireAdminSession.mockReset().mockResolvedValue({
      admin: { rpc },
      userId: "admin-id",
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
});
