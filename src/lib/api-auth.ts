import { NextRequest, NextResponse } from "next/server";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { clientIdentifier, rateLimit, sweepRateLimits } from "./rate-limit";
import { initSharedRateLimitStore } from "./rate-limit-supabase";

// Opt-in shared rate-limit store (phase 7): a no-op unless the owner has run
// migration/phase7-rate-limit-store.sql AND set RATE_LIMIT_STORE=supabase.
initSharedRateLimitStore();

// Phase 4 (D8): shared auth + rate limiting for the API routes.
export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || key.includes("YOUR_")) return null;
  return createClient(url, key);
}

export interface ApiUserContext {
  supabaseAdmin: SupabaseClient;
  userId: string;
}

// Validates the bearer token and returns the authenticated user, or a 401
// response the route must return as-is.
export async function requireUser(
  request: NextRequest
): Promise<{ context: ApiUserContext } | { response: NextResponse }> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return { response: NextResponse.json({ error: "Service unavailable" }, { status: 503 }) };
  }
  const header = request.headers.get("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : null;
  if (!token) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  return { context: { supabaseAdmin, userId: data.user.id } };
}

// Rate limit by authenticated user id first, falling back to client IP for
// unauthenticated calls. Returns a 429 response the route must return as-is.
export async function enforceRateLimit(
  request: NextRequest,
  routeName: string,
  limit: number,
  windowMs: number,
  userId?: string
): Promise<NextResponse | null> {
  sweepRateLimits();
  const identity = userId ?? clientIdentifier(request);
  let result;
  try { result = await rateLimit(`${routeName}:${identity}`, limit, windowMs); }
  catch { return NextResponse.json({ error: "Safety rate limit service unavailable. Please retry later." }, { status: 503 }); }
  if (!result.ok) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(Math.ceil(result.resetInMs / 1000)) } }
    );
  }
  return null;
}

// Demo fallback on API routes is allowed only when the request itself carries
// the explicit guest-mode cookie. Otherwise never serve demo data.
export function isGuestRequest(request: NextRequest): boolean {
  return request.cookies.get("nomance_guest_mode")?.value === "true";
}

// Routing decision shared by the API routes (security review, 4 Dec 2026):
//   - The EXPLICIT guest-mode cookie is the only key to any demo path.
//     A missing admin configuration is never permission for demo data.
//   - No cookie and no admin config -> "unavailable": the route must return 503.
//   - Otherwise the route must run requireUser (503 / 401 handled there).
// Guest mode is unchanged by backend state: an explicit guest stays in demo
// even when Supabase is configured.
export type ApiRouteMode =
  | { kind: "guest" }
  | { kind: "authenticated" }
  | { kind: "unavailable" };

export function resolveApiRouteMode(
  request: NextRequest,
  supabaseConfigured: boolean
): ApiRouteMode {
  if (isGuestRequest(request)) return { kind: "guest" };
  if (!supabaseConfigured) return { kind: "unavailable" };
  return { kind: "authenticated" };
}

// Identity binding for any server-side context lookup (profile, own rows):
// the lookup is keyed to the AUTHENTICATED SESSION user only. A
// client-supplied user id (body.userId or similar) is deliberately ignored,
// so a caller can never read or redirect another user's context by passing a
// different id. Returns null for guest/demo calls, which have no session.
export function bindProfileUserId(
  sessionUserId: string | null,
  _requestedUserId?: unknown
): string | null {
  return sessionUserId ?? null;
}
