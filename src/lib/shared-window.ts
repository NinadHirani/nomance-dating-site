export function validatedRateWindow(data: unknown, now: number) {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") throw new Error("Shared rate limiter unavailable");
  const value = row as { count?: unknown; reset_at?: unknown };
  const count = typeof value.count === "number" || typeof value.count === "string" ? Number(value.count) : NaN;
  const resetAt = typeof value.reset_at === "number" ? value.reset_at :
    typeof value.reset_at === "string" ? new Date(value.reset_at).getTime() : NaN;
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(resetAt) || resetAt <= now) {
    throw new Error("Shared rate limiter unavailable");
  }
  return { count, resetAt };
}
