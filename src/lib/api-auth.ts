import { NextRequest, NextResponse } from "next/server";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { clientIdentifier, rateLimit, sweepRateLimits } from "./rate-limit";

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
  const token = request.headers.get("authorization")?.replace("Bearer ", "");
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
export function enforceRateLimit(
  request: NextRequest,
  routeName: string,
  limit: number,
  windowMs: number,
  userId?: string
): NextResponse | null {
  sweepRateLimits();
  const identity = userId ?? clientIdentifier(request);
  const result = rateLimit(`${routeName}:${identity}`, limit, windowMs);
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
