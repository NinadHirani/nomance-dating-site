// Phase 6 route availability smoke: boots the Next.js server and checks every
// primary route answers (redirects allowed, 5xx not). HTTP status only: it
// does NOT exercise authenticated behaviour, realtime, or interactions, so it
// is a route availability check, not end-to-end coverage. Playwright was
// skipped deliberately (no browser-download dependency on this repo, disk-
// constrained workspace); the owner step for real browser E2E is in
// docs/AUDIT_AND_PLAN.md.
import { spawn } from "node:child_process";

const PORT = 3123;
const BASE = `http://localhost:${PORT}`;
const ROUTES = ["/", "/auth", "/onboarding", "/social", "/matches", "/messages", "/events", "/notifications", "/search", "/profile"];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${BASE}/`, { redirect: "manual" });
      if (res.status < 500) return true;
    } catch {}
    await wait(1000);
  }
  return false;
}

const server = spawn("npx", ["next", "start", "-p", String(PORT)], {
  stdio: "ignore",
  detached: true,
});

try {
  const up = await waitForServer();
  if (!up) {
    console.error("smoke: server did not come up");
    process.exit(1);
  }
  let failures = 0;
  for (const route of ROUTES) {
    const res = await fetch(`${BASE}${route}`, { redirect: "manual" });
    const ok = res.status < 500;
    console.log(`${ok ? "ok " : "FAIL"} ${res.status} ${route}`);
    if (!ok) failures++;
  }
  console.log(failures === 0 ? "smoke: all routes answered" : `smoke: ${failures} failing routes`);
  process.exit(failures === 0 ? 0 : 1);
} finally {
  try { process.kill(-server.pid); } catch {}
}
