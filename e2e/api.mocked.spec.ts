// API auth/rate-limit gating against the configured (mocked-Supabase) build.
// Mocked, not live.
import { test, expect } from "@playwright/test";

const GUEST_COOKIE = { name: "nomance_guest_mode", value: "true", domain: "127.0.0.1", path: "/" };

test.describe("API protections (configured build)", () => {
  test("unauthenticated API call is rejected with 401", async ({ request }) => {
    const res = await request.post("/api/coach", { data: { message: "hi" } });
    expect(res.status()).toBe(401);
  });

  test("guest demo path rate-limits after the documented cap", async ({ page, request }) => {
    // Set the guest cookie on a browser context, then reuse it for requests.
    await page.context().addCookies([GUEST_COOKIE]);
    await page.goto("/");
    const cookies = await page.context().cookies();
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    let last = 0;
    let saw429 = false;
    for (let i = 0; i < 12; i++) {
      const res = await request.post("/api/coach", {
        data: { message: "hi" },
        headers: { cookie: cookieHeader },
      });
      last = res.status();
      if (res.status() === 429) saw429 = true;
    }
    expect(last, "12th rapid guest call").toBe(429);
    expect(saw429, "429 appeared within the cap").toBe(true);
  });
});
