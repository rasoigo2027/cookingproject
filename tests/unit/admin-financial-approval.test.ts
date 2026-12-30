import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const requireAdminSession = vi.hoisted(() => vi.fn());
const isFinancialApproverEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin-session", () => ({
  requireAdminSession,
  isFinancialApproverEmail,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { changeFinancialApproval } from "@/app/actions/admin-financial-approval";
import { AdminFinancialApproval } from "@/components/portals/admin-financial-approval";

const requestId = "d18a0000-0000-4000-8000-000000000001";

function form(action = "approve") {
  const data = new FormData();
  data.set("requestId", requestId);
  data.set("revision", "0");
  data.set("action", action);
  data.set("reason", "Documented review completed");
  if (action === "approve") {
    data.set("effectiveAt", "2026-12-29T10:00");
    data.set("approverIdentity", "Test approver");
    data.set("reference", "Test evidence reference");
  }
  return data;
}

describe("financial approval administration", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: "recorded", error: null });
    requireAdminSession.mockReset().mockResolvedValue({
      admin: { rpc },
      userId: "session-admin",
      verifiedEmail: "approver@example.test",
    });
    isFinancialApproverEmail.mockReset().mockReturnValue(true);
  });

  it("records evidence and uses the verified session actor", async () => {
    const data = form();
    data.set("actor", "untrusted");
    expect(await changeFinancialApproval({}, data)).toMatchObject({ status: "success" });
    expect(rpc).toHaveBeenCalledWith("admin_change_financial_approval", {
      p_request_id: requestId,
      p_action: "approve",
      p_expected_revision: 0,
      p_effective_at: "2026-12-29T10:00:00+05:30",
      p_approver_identity: "Test approver",
      p_reference: "Test evidence reference",
      p_reason: "Documented review completed",
      p_actor: "session-admin",
    });
  });

  it("audits and denies an admin outside the separate approver allowlist", async () => {
    isFinancialApproverEmail.mockReturnValue(false);
    expect(await changeFinancialApproval({}, form())).toMatchObject({ status: "error" });
    expect(rpc).toHaveBeenCalledWith("admin_record_financial_approval_denial", {
      p_actor: "session-admin",
    });
    expect(rpc).not.toHaveBeenCalledWith(
      "admin_change_financial_approval",
      expect.anything(),
    );
  });

  it("requires a verified admin session and complete evidence", async () => {
    requireAdminSession.mockRejectedValueOnce(new Error("not authorized"));
    await expect(changeFinancialApproval({}, form())).rejects.toThrow("not authorized");
    expect(rpc).not.toHaveBeenCalled();
    const missing = form();
    missing.delete("reference");
    expect(await changeFinancialApproval({}, missing)).toMatchObject({ status: "error" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("allows an authorized revocation with a reason", async () => {
    expect(await changeFinancialApproval({}, form("revoke"))).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith("admin_change_financial_approval", expect.objectContaining({
      p_action: "revoke",
      p_effective_at: null,
      p_approver_identity: null,
      p_reference: null,
      p_actor: "session-admin",
    }));
  });

  it("shows blocked status without exposing approval controls to other admins", () => {
    const html = renderToStaticMarkup(createElement(AdminFinancialApproval, {
      approval: { status: "NOT_APPROVED", effective_at: null, revision: 0, active: false },
      events: [],
      canManage: false,
      approveRequestId: requestId,
      revokeRequestId: requestId,
    }));
    expect(html).toContain("Not approved");
    expect(html).toContain("blocked");
    expect(html).not.toContain("Record documented approval");
  });
});
