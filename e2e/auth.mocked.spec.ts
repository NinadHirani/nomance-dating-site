// Authenticated flows against the EXPLICITLY MOCKED local Supabase
// (e2e/mock-supabase-server.mjs). Mocked, not live: no production Supabase,
// RLS, or migration is exercised. See playwright.mocked.config.ts.
import { test, expect } from "@playwright/test";

const EMAIL = "e2e@example.com";
const PASSWORD = "e2e-password";

async function signIn(page: import("@playwright/test").Page) {
  await page.goto("/auth");
  await page.locator("input[type='email']").fill(EMAIL);
  await page.locator("input[type='password']").first().fill(PASSWORD);
  await page.locator("button[type='submit']").click();
  await page.waitForURL("**/social", { timeout: 15000 });
}

test.describe("auth against the mocked local Supabase", () => {
  test("auth page renders with sign-in controls", async ({ page }) => {
    await page.goto("/auth");
    await expect(page.locator("input[type='email']")).toBeVisible();
    await expect(page.locator("input[type='password']")).toBeVisible();
  });

  test("unauthenticated protected page redirects to /auth (middleware fail-closed)", async ({ page }) => {
    await page.goto("/social");
    await expect(page).toHaveURL(/\/auth/);
  });

  test("password sign-in succeeds against the mock and lands in the app", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("text=Application error")).toHaveCount(0);
    // The session cookie must exist and middleware must accept it on reload.
    await page.reload();
    await expect(page).not.toHaveURL(/\/auth/);
  });

  test("wrong password is rejected with an error, not a session", async ({ page }) => {
    await page.goto("/auth");
    await page.locator("input[type='email']").fill(EMAIL);
    await page.locator("input[type='password']").first().fill("wrong-password");
    await page.locator("button[type='submit']").click();
    // Still on /auth (no redirect into the app).
    await page.waitForTimeout(1500);
    await expect(page).toHaveURL(/\/auth/);
  });
});
