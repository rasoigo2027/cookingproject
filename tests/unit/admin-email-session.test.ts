import { beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock, createAdminClientMock, redirectMock, approvers } = vi.hoisted(
  () => ({
    createClientMock: vi.fn(),
    createAdminClientMock: vi.fn(),
    redirectMock: vi.fn((url: string): never => {
      throw new Error(url);
    }),
    approvers: { value: undefined as string | undefined },
  }),
);

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: createAdminClientMock,
}));
vi.mock("@/lib/validation/environment", () => ({
  validateEnvironment: () => ({
    ADMIN_EMAILS: "admin@example.test",
    FINANCIAL_APPROVER_EMAILS: approvers.value,
  }),
}));

import {
  isFinancialApproverEmail,
  requireAdminSession,
} from "@/lib/supabase/admin-session";

beforeEach(() => {
  vi.clearAllMocks();
  approvers.value = undefined;
});

describe("admin email session", () => {
  it.each([
    { email: "admin@example.test", email_confirmed_at: null },
    { email: "other@example.test", email_confirmed_at: "2026-01-01" },
  ])("rejects unconfirmed or non-allowlisted emails", async (user) => {
    createClientMock.mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user }, error: null }),
      },
    });

    await expect(requireAdminSession()).rejects.toThrow(
      "/admin/login?access=denied",
    );
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it("accepts a confirmed allowlisted email", async () => {
    createClientMock.mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: {
            user: {
              id: "admin-id",
              email: "admin@example.test",
              email_confirmed_at: "2026-01-01",
            },
          },
          error: null,
        }),
      },
    });
    expect(await requireAdminSession()).toMatchObject({
      userId: "admin-id",
      verifiedEmail: "admin@example.test",
    });
    expect(createAdminClientMock).toHaveBeenCalledOnce();
  });

  it("does not grant financial approval authority from the admin allowlist", () => {
    expect(isFinancialApproverEmail("admin@example.test")).toBe(false);
  });

  it("uses only the separately configured approver list", () => {
    approvers.value = " APPROVER@example.test, other@example.test ";
    expect(isFinancialApproverEmail("approver@example.test")).toBe(true);
    expect(isFinancialApproverEmail("admin@example.test")).toBe(false);
    expect(isFinancialApproverEmail(null)).toBe(false);
  });
});
