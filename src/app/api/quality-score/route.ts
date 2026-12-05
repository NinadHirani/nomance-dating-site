import type { ProfileRow } from "@/types/models";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getErrorMessage } from "@/lib/utils";
import { requireUser, enforceRateLimit, isGuestRequest, getSupabaseAdmin } from "@/lib/api-auth";

// Prevent Next.js from pre-rendering this route at build time
export const dynamic = "force-dynamic";

// getSupabaseAdmin now comes from @/lib/api-auth (Phase 4).

interface ScoreFactors {
  hasPhotos: boolean;
  hasBio: boolean;
  hasValues: boolean;
  hasIntent: boolean;
  hasLocation: boolean;
  matchCount: number;
  messagesCount: number;
  reportsCount: number;
  lastActive: string | null;
}

function calculateQualityScore(factors: ScoreFactors): number {
  let score = 50; // Base score

  // Profile completeness (+30 max)
  if (factors.hasPhotos) score += 8;
  if (factors.hasBio) score += 8;
  if (factors.hasValues) score += 6;
  if (factors.hasIntent) score += 4;
  if (factors.hasLocation) score += 4;

  // Activity bonus (+40 max)
  score += Math.min(15, factors.matchCount * 3);
  score += Math.min(15, factors.messagesCount * 0.5);

  // Recency bonus (+10 max)
  if (factors.lastActive) {
    const hoursSinceActive =
      (Date.now() - new Date(factors.lastActive).getTime()) / (1000 * 60 * 60);
    if (hoursSinceActive < 24) score += 10;
    else if (hoursSinceActive < 72) score += 7;
    else if (hoursSinceActive < 168) score += 3;
  }

  // Report penalty (-20 per report)
  score -= factors.reportsCount * 20;

  return Math.max(0, Math.min(200, Math.round(score)));
}

async function updateUserScore(supabaseAdmin: SupabaseClient, userId: string): Promise<number> {
  // Fetch profile
  const { data: profileData } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .single();

  const profile = profileData as ProfileRow | null;
  if (!profile) return 100;

  // Fetch match count
  const { count: matchCount } = await supabaseAdmin
    .from("matches")
    .select("*", { count: "exact", head: true })
    .eq("status", "accepted")
    .or(`user_1.eq.${userId},user_2.eq.${userId}`);

  // Fetch messages count
  const { count: messagesCount } = await supabaseAdmin
    .from("messages")
    .select("*", { count: "exact", head: true })
    .eq("sender_id", userId);

  // Fetch reports count
  const { count: reportsCount } = await supabaseAdmin
    .from("reports")
    .select("*", { count: "exact", head: true })
    .eq("reported_user_id", userId);

  const factors: ScoreFactors = {
    hasPhotos: !!(profile.photos && profile.photos.length > 0) || !!profile.avatar_url,
    hasBio: !!(profile.bio && profile.bio.length > 10),
    hasValues: !!(profile.values && profile.values.length > 0),
    hasIntent: !!profile.intent,
    hasLocation: !!(profile.location_lat && profile.location_lng),
    matchCount: matchCount || 0,
    messagesCount: messagesCount || 0,
    reportsCount: reportsCount || 0,
    lastActive: profile.last_active ?? null,
  };

  const newScore = calculateQualityScore(factors);

  // Update profile
  await supabaseAdmin
    .from("profiles")
    .update({ quality_score: newScore })
    .eq("id", userId);

  // Log the update
  const { error: logError } = await supabaseAdmin.from("quality_score_log").insert({
    user_id: userId,
    event_type: "scheduled_recalculation",
    score_change: newScore - (profile.quality_score || 100),
    new_score: newScore,
  });
  // Live-schema audit (5 Dec 2026): quality_score_log may not exist yet on a
  // given project (Postgres 42P01). The profile score update already
  // succeeded; surface the issue but never fail the request over the log.
  if (logError) {
    if ((logError as { code?: string }).code === "42P01") {
      console.warn("quality_score_log table missing; skipping score log entry");
    } else {
      console.error("quality_score_log insert failed:", logError);
    }
  }

  return newScore;
}

export async function POST(request: NextRequest) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) {
      if (!isGuestRequest(request)) {
        return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
      }
      return NextResponse.json({ success: true, user_id: "demo", score: 100, message: "Demo mode: default score applied" });
    }

    // Phase 4 (D8): authenticated callers may recalculate ONLY their own score;
    // batch recalculation is a server-side job, not a client endpoint.
    const auth = await requireUser(request);
    if ("response" in auth) return auth.response;
    const limited = await enforceRateLimit(request, "quality-score", 5, 60000, auth.context.userId);
    if (limited) return limited;

    const body = await request.json().catch(() => ({}));
    const userId = body.user_id;

    if (userId && userId !== auth.context.userId) {
      return NextResponse.json({ error: "Forbidden: you may only recalculate your own score" }, { status: 403 });
    }

    const newScore = await updateUserScore(supabaseAdmin, userId || auth.context.userId);
    return NextResponse.json({ success: true, user_id: userId || auth.context.userId, score: newScore });
  } catch (error: unknown) {
    console.error("Quality score update error:", error);
    return NextResponse.json(
      { error: getErrorMessage(error) || "Failed to update quality scores" },
      { status: 500 }
    );
  }
}

// GET handler for health check
export async function GET() {
  return NextResponse.json({
    status: "ok",
    description: "POST to this endpoint to recalculate your own quality score (authentication required)",
    params: {
      "user_id (optional)": "UUID - must match the authenticated user",
    },
  });
}
