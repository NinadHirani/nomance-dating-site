// Public/guest flows, real browser, demo configuration (no Supabase at all).
import { test, expect } from "@playwright/test";

const GUEST_COOKIE = { name: "nomance_guest_mode", value: "true", domain: "127.0.0.1", path: "/" };

test.describe("guest demo flows (real browser, demo build)", () => {
  test("home page renders without an app error", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("body")).toBeVisible();
    await expect(page.locator("text=Application error")).toHaveCount(0);
  });

  test("guest cookie reaches protected pages in demo mode", async ({ page }) => {
    await page.context().addCookies([GUEST_COOKIE]);
    for (const path of ["/social", "/matches", "/events", "/notifications", "/search", "/profile"]) {
      const response = await page.goto(path);
      expect(response?.status(), `${path} status`).toBeLessThan(400);
      await expect(page.locator("text=Application error")).toHaveCount(0);
    }
  });

  test("unauthenticated + unconfigured API returns 503 'unavailable', never demo data", async ({ request }) => {
    const res = await request.post("/api/coach", { data: { message: "hi" } });
    expect(res.status()).toBe(503);
  });

  test("demo chat: guest sends a message and the demo reply arrives", async ({ page }) => {
    await page.context().addCookies([GUEST_COOKIE]);
    await page.goto("/messages");
    await expect(page.locator("text=Application error")).toHaveCount(0);
    // Open the first demo conversation if the list is shown.
    const firstConversation = page.locator("a[href^='/messages/']").first();
    if (await firstConversation.count()) {
      await firstConversation.click();
    }
    const input = page.locator("textarea, input[type='text']").last();
    await input.fill("Hey there!");
    await input.press("Enter");
    // The demo path replies with a canned line after ~2s.
    await expect(page.getByText("That sounds wonderful! I'd love that. What time works best for you?")).toBeVisible({ timeout: 8000 });
  });
});
