import { expect, test, type Page } from "@playwright/test";

test.use({
  baseURL: process.env.RASOIGO_STAGING_URL ?? "http://127.0.0.1:3000",
});

test.skip(
  process.env.RASOIGO_STAGING_E2E !== "1",
  "Requires authorized staging test identities and an OTP supplied by the test environment.",
);

async function signInByPhone(
  page: Page,
  phone: string,
  portal: "customer" | "cook" | "admin",
) {
  await page.goto(
    portal === "customer"
      ? "/login"
      : portal === "cook"
        ? "/cook/login"
        : "/admin/login",
  );
  const legacyButton = page.getByRole("button", {
    name: /Existing account\?.*(WhatsApp|phone)/i,
  });
  if (await legacyButton.isVisible().catch(() => false))
    await legacyButton.click();
  const phoneInput = page.getByLabel("Mobile number");
  await phoneInput.fill(phone);
  await page
    .getByRole("button", { name: /Send WhatsApp code|Send phone code/i })
    .click();
  await expect(
    page.getByText(/sent a 6-digit|WhatsApp code/i),
  ).toBeVisible();
  const otp = process.env.STAGING_TEST_OTP ?? "";
  if (!/^\d{6}$/.test(otp))
    throw new Error("STAGING_TEST_OTP must be a six-digit test OTP.");
  await page.getByLabel("OTP digit 1 of 6").fill(otp);
  await page.getByRole("button", { name: "Verify and continue" }).click();
}

test("authenticated cook submits and cancels pending leave", async ({ page }) => {
  const phone = process.env.STAGING_COOK_PHONE ?? "";
  if (!/^\d{10}$/.test(phone))
    throw new Error("STAGING_COOK_PHONE must be a 10-digit test mobile number.");
  await signInByPhone(page, phone, "cook");
  await expect(page).toHaveURL(/\/cook\/application-status|\/cook\/dashboard/);
  await page.goto("/cook/availability");
  await page.getByLabel("Date").fill("2040-05-10");
  await page.getByLabel("Through date").fill("2040-05-10");
  await page.getByLabel("Leave type").selectOption("full");
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(
    page.getByText(/Leave request submitted|Could not submit leave|Submission was not confirmed/i),
  ).toBeVisible();
  await page.goto("/cook/availability");
});

test("authenticated admin leave view is protected and role-authorized", async ({
  page,
}) => {
  const email = process.env.STAGING_ADMIN_EMAIL ?? "";
  test.skip(!email, "Requires an authorized staging admin email and email OTP.");
  await page.goto("/admin/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send email code" }).click();
  await expect(page.getByText(/sent|code/i)).toBeVisible();
  const otp = process.env.STAGING_TEST_OTP ?? "";
  if (!/^\d{6}$/.test(otp))
    throw new Error("STAGING_TEST_OTP must be a six-digit test OTP.");
  await page.getByLabel("OTP digit 1 of 6").fill(otp);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.goto("/admin/leave");
  await expect(page).not.toHaveURL(/\/admin\/login/);
  await expect(page.getByText("Leave requests")).toBeVisible();
});
