import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const requireAdminSession = vi.hoisted(() => vi.fn());
const isFinancialApproverEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/admin-session", () => ({
  requireAdminSession,
  isFinancialApproverEmail,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { updateCookPayoutPercentage } from "@/app/actions/admin-payout";

function form(value = "20") {
  const data = new FormData();
  data.set("percentage", value);
  return data;
}

describe("cook payout percentage authorization", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: 20, error: null });
    requireAdminSession.mockReset().mockResolvedValue({
      admin: { rpc },
      userId: "financial-admin",
      verifiedEmail: "approver@example.test",
    });
    isFinancialApproverEmail.mockReset().mockReturnValue(true);
  });

  it("allows an authorized financial approver to update the percentage", async () => {
    expect(await updateCookPayoutPercentage({}, form("20"))).toMatchObject({
      status: "success",
      percentage: 20,
    });
    expect(rpc).toHaveBeenCalledWith("update_cook_payout_percentage", {
      p_percentage: 20,
      p_updated_by: "financial-admin",
    });
  });

  it("denies general administrators and does not change payout settings", async () => {
    isFinancialApproverEmail.mockReturnValue(false);
    expect(await updateCookPayoutPercentage({}, form("25"))).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});
