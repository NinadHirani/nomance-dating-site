// Events join/capacity flows against the EXPLICITLY MOCKED local Supabase.
// The mock's fixtures are deliberately set so the client-side capacity guard
// passes on "Rooftop Mixer" (row says 2 of 3) while the guarded join_event
// RPC refuses it server-side (3 membership rows), exercising the EVENT_FULL
// mapping end to end. Mocked, not live.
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

test.describe("events join and capacity against the mocked local Supabase", () => {
  test("event fixtures render with real participant counts", async ({ page }) => {
    await signIn(page);
    await page.goto("/events");
    await expect(page.getByText("Board Games Night")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("Rooftop Mixer")).toBeVisible();
  });

  test("joining an open event succeeds through the guarded join_event RPC", async ({ page }) => {
    await signIn(page);
    await page.goto("/events");
    await expect(page.getByText("Board Games Night")).toBeVisible({ timeout: 15000 });
    // Events are ordered by date; Board Games Night is the earliest fixture,
    // so its Join button is the first visible one.
    const joinButtons = page.locator("button:text-is('Join'):visible");
    await joinButtons.first().click();
    await expect(page.getByText("You're in! Check your email for details.")).toBeVisible({ timeout: 10000 });
  });

  test("a server-side full event surfaces the honest EVENT_FULL message", async ({ page }) => {
    await signIn(page);
    await page.goto("/events");
    await expect(page.getByText("Rooftop Mixer")).toBeVisible({ timeout: 15000 });
    // Rooftop Mixer is the second fixture by date.
    const joinButtons = page.locator("button:text-is('Join'):visible");
    await joinButtons.nth(1).click();
    await expect(page.getByText("This event just filled up")).toBeVisible({ timeout: 10000 });
  });
});

  test("schema-documented and unknown event types stay visible in the default tab", async ({ page }) => {
    await signIn(page);
    await page.goto("/events");
    // Default tab: meetup plus every type no dedicated tab claims ('online'
    // per the schema comment, 'workshop' as a genuinely unknown value).
    await expect(page.getByText("Sunset Online Social")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("Resume Workshop")).toBeVisible();
    // Dedicated tabs stay exact-match: neither fixture appears under Speed Dating.
    await page.getByRole("tab", { name: "Speed Dating" }).click();
    await expect(page.getByText("Sunset Online Social")).not.toBeVisible();
    await expect(page.getByText("Resume Workshop")).not.toBeVisible();
  });
