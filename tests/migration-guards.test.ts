import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

// Static invariants for the live-schema migration guards (rounds 3-4,
// 5 Dec 2026). These read the migration SQL as text and pin the
// rerun-safety and hardening guarantees the live-schema audit depends on:
//   * phase1 creates the target service-role policies only when absent
//     (a rerun after a prior/partial application is a clean no-op, not
//     a duplicate-policy-name failure);
//   * phase1 aborts when an existing same-named target policy does NOT
//     match the intended shape (preflight 3c);
//   * phase1 still skips absent tables via to_regclass guards;
//   * phase8 applies the search_path pins ONLY behind an exact-signature
//     + audited-definition preflight (3a), after the live bodies were
//     directly verified schema-qualified on 5 Dec 2026.

const root = path.resolve(__dirname, "..");
const phase1 = readFileSync(path.join(root, "migration/phase1-security-hardening.sql"), "utf8");
const phase8 = readFileSync(path.join(root, "migration/phase8-live-schema-hardening.sql"), "utf8");

const TARGETS: Array<{ table: string; policy: string }> = [
  { table: "notifications", policy: "Service role can insert notifications" },
  { table: "quality_score_log", policy: "Service role can insert score log" },
];

describe("migration rerun-safety invariants (static)", () => {
  it.each(TARGETS)(
    "phase1 creates the $table target policy only under an absent-name guard",
    ({ table, policy }) => {
      const createIdx = phase1.indexOf(`CREATE POLICY "${policy}"`);
      expect(createIdx).toBeGreaterThan(-1);
      const guardIdx = phase1.indexOf(
        `SELECT 1 FROM pg_policies\n      WHERE schemaname = 'public' AND tablename = '${table}'\n        AND policyname = '${policy}'`
      );
      expect(guardIdx).toBeGreaterThan(-1);
      expect(guardIdx).toBeLessThan(createIdx);
    }
  );

  it("phase1 preflight 3c aborts on an unexpected same-named target policy", () => {
    expect(phase1).toContain("PREFLIGHT 3c");
    expect(phase1).toContain(
      "'Service role can insert notifications', 'Service role can insert score log'"
    );
    expect(phase1).toContain("unexpected definition");
    expect(phase1).toContain("service_role'::name");
  });

  it("phase1 still skips absent tables via to_regclass guards", () => {
    expect((phase1.match(/to_regclass\('public\.notifications'\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((phase1.match(/to_regclass\('public\.quality_score_log'\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("phase8 preflight 3a verifies exact signatures, audited definitions and the signup trigger", () => {
    expect(phase8).toContain("PREFLIGHT");
    expect(phase8).toContain("pg_get_function_arguments(p.oid) = ''");
    expect(phase8).toContain("pg_get_function_arguments(p.oid) = 'uuid'");
    expect(phase8).toContain("insert into public.profiles");
    expect(phase8).toContain("update public.posts");
    expect(phase8).toContain("on_auth_user_created");
    expect(phase8).toContain("SECURITY DEFINER");
    expect(phase8).toContain("no longer match the audited definitions");
  });

  it("phase8 applies the search_path pins only AFTER the guarded preflight", () => {
    const preflightIdx = phase8.indexOf("3a. PREFLIGHT");
    const pinHnu = phase8.indexOf("ALTER FUNCTION public.handle_new_user() SET search_path = '';");
    const pinIlc = phase8.indexOf("ALTER FUNCTION public.increment_likes_count(uuid) SET search_path = '';");
    expect(preflightIdx).toBeGreaterThan(-1);
    expect(pinHnu).toBeGreaterThan(preflightIdx);
    expect(pinIlc).toBeGreaterThan(pinHnu);
  });

  it("phase8 keeps the provably safe REVOKEs (authenticated kept on the like RPC)", () => {
    expect(phase8).toContain("REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated, public");
    expect(phase8).toContain("REVOKE EXECUTE ON FUNCTION public.increment_likes_count(uuid) FROM anon, public");
    expect(phase8).not.toMatch(/REVOKE EXECUTE ON FUNCTION public\.increment_likes_count\(uuid\) FROM [^;]*authenticated/);
  });

  it("phase8 documents the owner dashboard steps", () => {
    expect(phase8).toContain("Leaked password protection");
    expect(phase8).toContain("notifications and quality_score_log are ABSENT");
  });
});
