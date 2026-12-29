// E2E (phase 7): real browser tests for the app's PUBLIC/GUEST flows.
//
// This config runs the app in its DEMO configuration: NEXT_PUBLIC_SUPABASE_*
// deliberately unset, so isSupabaseConfigured() is false and the app serves
// its explicit guest/demo experience. The flows tested here are real browser
// flows against the locally served app; there is no Supabase involved and no
// integration coverage is claimed.
//
// Prereq: `next build` must have been run WITHOUT Supabase env vars (the
// repo's default build). The webServer starts `next start` on port 3110.
import { defineConfig, devices } from "@playwright/test";

const PORT = 3110;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.demo.spec.ts",
  timeout: 45_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? "list" : "list",
  use: {
    ...devices[process.env.MOBILE_REVIEW === "1" ? "Pixel 5" : "Desktop Chrome"],
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "npx next start -p 3110",
      port: PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 90_000,
      env: {
        // Force the demo configuration regardless of ambient env.
        NEXT_PUBLIC_SUPABASE_URL: "",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
        SUPABASE_SERVICE_ROLE_KEY: "",
        OPENAI_API_KEY: "",
      },
    },
  ],
});
