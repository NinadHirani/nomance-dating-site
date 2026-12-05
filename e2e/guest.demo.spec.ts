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
    // The conversation list is client-rendered: the list link is asserted to
    // exist, then the conversation is opened by direct navigation. Next's soft
    // navigation can silently no-op for a click in the hydration window (the
    // RSC payload loads but the list stays mounted), which flakes the chat
    // flow; a direct load of the same URL always renders it. The flow under
    // test is the demo chat itself, not the list click.
    // Wait for the client-rendered list itself rather than networkidle: the
    // idle signal can land before React paints the fetched conversations.
    const firstConversation = page.locator("a[href^='/messages/']").first();
    await firstConversation.waitFor({ state: "visible", timeout: 15000 });
    const href = await firstConversation.getAttribute("href");
    expect(href, "demo conversation link rendered in the list").toBeTruthy();
    await page.goto(href as string);
    const composer = page.locator("textarea, input[type='text']").first();
    await composer.waitFor({ state: "visible", timeout: 10000 });
    const input = page.locator("textarea, input[type='text']").last();
    await input.fill("Hey there!");
    await input.press("Enter");
    // The demo path replies with a canned line after ~2s.
    await expect(page.getByText("That sounds wonderful! I'd love that. What time works best for you?")).toBeVisible({ timeout: 8000 });
  });
});
