import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Static guards for the 5 Dec 2026 owner-run production SQL:
 *  - migration/migration-2026-12-05-notifications.sql creates the absent
 *    public.notifications table with the exact shape the app API uses,
 *    guarded (no-op when present, abort on RLS drift) and non-destructive.
 *  - migration/rls-perf-rewrites.sql rewrites bare per-row auth.uid()
 *    policy expressions as (select auth.uid()) under an apply gate,
 *    never blanket-replacing.
 * These pin the invariants ChatGPT's review rounds established for
 * production SQL: guarded, rerunnable, abort-on-drift, no destructive
 * statements, and search_path pins stay commented in phase8.
 */

const readRaw = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const read = (p: string) =>
  readFileSync(join(process.cwd(), p), "utf8")
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");

const notifSql = read("migration/migration-2026-12-05-notifications.sql");
const rlsSql = read("migration/rls-perf-rewrites.sql");
const rlsSqlRaw = readRaw("migration/rls-perf-rewrites.sql");
const phase8Sql = read("migration/phase8-live-schema-hardening.sql");

describe("migration-2026-12-05-notifications.sql", () => {
  it("creates the table only when absent, guarded by to_regclass", () => {
    expect(notifSql).toContain("to_regclass('public.notifications')");
    expect(notifSql).toContain("CREATE TABLE public.notifications (");
    expect(notifSql).not.toContain("CREATE TABLE IF NOT EXISTS public.notifications");
  });

  it("matches the app-facing column set exactly", () => {
    for (const col of ["user_id", "type", "title", "body", "read_at", "metadata", "created_at"]) {
      expect(notifSql).toMatch(new RegExp(`\\b${col}\\b`));
    }
    expect(notifSql).toContain("REFERENCES public.profiles(id) ON DELETE CASCADE");
  });

  it("enables RLS and ships the three policies with the initplan-safe pattern", () => {
    expect(notifSql).toContain("ENABLE ROW LEVEL SECURITY");
    expect((notifSql.match(/CREATE POLICY /g) || []).length).toBe(3);
    const bare = notifSql.match(/USING \(auth\.uid\(\)\)|WITH CHECK \(auth\.uid\(\)\)/);
    expect(bare).toBeNull();
    expect(notifSql).toContain("(select auth.uid()) = user_id");
  });

  it("aborts on drift and contains no destructive statements", () => {
    expect(notifSql).toContain("RAISE EXCEPTION");
    expect(notifSql).toContain("relrowsecurity");
    expect(notifSql).not.toMatch(/\bDROP\b/i);
    expect(notifSql).not.toMatch(/\bDELETE\s+FROM\b|\bTRUNCATE\b/);
    expect(notifSql).not.toMatch(/\bUPDATE\s+\S+\s+SET\b/i);
  });

  it("phase8 still creates no tables", () => {
    expect(phase8Sql).not.toMatch(/CREATE TABLE/i);
  });
});

describe("rls-perf-rewrites.sql", () => {
  it("is report-first and gated before any change", () => {
    expect(rlsSqlRaw.indexOf("Step A")).toBeGreaterThan(-1);
    expect(rlsSqlRaw.indexOf("Step A")).toBeLessThan(rlsSqlRaw.indexOf("Step B"));
    expect(rlsSql).toContain("'app.rls_apply'");
    expect(rlsSql).toContain("RAISE EXCEPTION 'apply flag not set");
  });

  it("rewrites each clause separately via pg_get_expr, never blanket-replacing", () => {
    expect(rlsSql).toContain("pg_get_expr");
    expect(rlsSql).toContain("USING (%s)");
    expect(rlsSql).toContain("WITH CHECK (%s)");
    expect((rlsSql.match(/ALTER POLICY/g) || []).length).toBe(2);
    expect(rlsSql).toContain("NOT LIKE '%(select auth.uid())%'");
  });

  it("contains no destructive statements and leaves storage policies alone", () => {
    expect(rlsSql).not.toMatch(/\bDROP POLICY\b/i);
    expect(rlsSql).toContain("schemaname = 'public'");
  });
});
