// E2E (phase 7): AUTHENTICATED flows against an EXPLICITLY MOCKED local
// Supabase. This is NOT live integration coverage: a small in-repo mock
// (e2e/mock-supabase-server.mjs) stands in for GoTrue + PostgREST on
// 127.0.0.1:54321, and the app is BUILT with that mock URL baked in. It
// proves the app's live-mode code paths (middleware session verification,
// auth flow, events fetch/join, API auth gating) behave correctly end to end
// in a real browser. It proves nothing about real Supabase behaviour (RLS,
// migrations, realtime); those remain owner-side gates.
//
// Prereq: build once with the mock env, e.g.
//   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
//   NEXT_PUBLIC_SUPABASE_ANON_KEY=e2e-anon-key \
//   SUPABASE_SERVICE_ROLE_KEY=e2e-service-role-key npm run build
//   cp -r .next .next-e2e-mock
// The webServer then swaps that build into .next before `next start`.
import { defineConfig, devices } from "@playwright/test";

const PORT = 3120;
const MOCK_PORT = 54321;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.mocked.spec.ts",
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
      command: "node e2e/mock-supabase-server.mjs",
      port: MOCK_PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: "rm -rf .next && cp -r .next-e2e-mock .next && npx next start -p 3120",
      port: PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "e2e-anon-key",
        SUPABASE_SERVICE_ROLE_KEY: "e2e-service-role-key",
        // Keep the limiter deterministic and in-memory for E2E.
        RATE_LIMIT_STORE: "memory",
        OPENAI_API_KEY: "",
      },
    },
  ],
});
