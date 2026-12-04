import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getErrorMessage } from "@/lib/utils";
import { requireUser, enforceRateLimit, isGuestRequest, getSupabaseAdmin } from "@/lib/api-auth";

// Prevent Next.js from pre-rendering this route at build time
export const dynamic = "force-dynamic";

// getSupabaseAdmin now comes from @/lib/api-auth (Phase 4).

// GET: Fetch notifications for current user
export async function GET(request: NextRequest) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) {
      // Demo notifications only for explicit guest mode; otherwise never fake data.
      if (!isGuestRequest(request)) {
        return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
      }
      return NextResponse.json({
        notifications: [
          {
            id: "notif-1",
            user_id: "demo",
            type: "new_match",
            title: "New Match!",
            body: "You and Maya Chen liked each other.",
            read_at: null,
            created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
            metadata: {},
          },
          {
            id: "notif-2",
            user_id: "demo",
            type: "new_like",
            title: "Someone liked your profile",
            body: "Chloe Martinez sent you a spark ✨",
            read_at: null,
            created_at: new Date(Date.now() - 86400000).toISOString(),
            metadata: {},
          }
        ],
        unread_count: 2,
      });
    }

    const authHeader = request.headers.get("authorization");
    const token = authHeader?.replace("Bearer ", "");

    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const limited = enforceRateLimit(request, "notifications", 60, 60000, user.id);
    if (limited) return limited;

    const { data, error } = await supabaseAdmin
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) throw error;

    const { count: unreadCount } = await supabaseAdmin
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("user_id", user.id)
      .is("read_at", null);

    return NextResponse.json({
      notifications: data || [],
      unread_count: unreadCount || 0,
    });
  } catch (error: unknown) {
    console.error("Notifications fetch error:", error);
    return NextResponse.json(
      { error: getErrorMessage(error) || "Failed to fetch notifications" },
      { status: 500 }
    );
  }
}

// POST: Create a notification (internal/admin use)
export async function POST(request: NextRequest) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const body = await request.json();
    const { user_id, type, title, body: notifBody, metadata } = body;

    if (!user_id || !type || !title) {
      return NextResponse.json(
        { error: "Missing required fields: user_id, type, title" },
        { status: 400 }
      );
    }

    if (!supabaseAdmin) {
      if (!isGuestRequest(request)) {
        return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
      }
      return NextResponse.json({ success: true, notification: { id: `notif-${Date.now()}`, ...body } });
    }

    // Any authenticated client may notify only itself; server-side flows use
    // the service role directly. Prevents spoofed notifications.
    const auth = await requireUser(request);
    if ("response" in auth) return auth.response;
    if (user_id !== auth.context.userId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const limited = enforceRateLimit(request, "notifications-post", 10, 60000, auth.context.userId);
    if (limited) return limited;

    const { data, error } = await supabaseAdmin
      .from("notifications")
      .insert({
        user_id,
        type,
        title,
        body: notifBody || null,
        metadata: metadata || {},
      })
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, notification: data });
  } catch (error: unknown) {
    console.error("Notification create error:", error);
    return NextResponse.json(
      { error: getErrorMessage(error) || "Failed to create notification" },
      { status: 500 }
    );
  }
}

// PATCH: Mark notifications as read
export async function PATCH(request: NextRequest) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) {
      if (!isGuestRequest(request)) {
        return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
      }
      return NextResponse.json({ success: true, message: "Marked as read (demo mode)" });
    }

    const body = await request.json();
    const { notification_ids, mark_all } = body;

    const authHeader = request.headers.get("authorization");
    const token = authHeader?.replace("Bearer ", "");

    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const limited = enforceRateLimit(request, "notifications-patch", 60, 60000, user.id);
    if (limited) return limited;

    if (mark_all) {
      const { error } = await supabaseAdmin
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("user_id", user.id)
        .is("read_at", null);

      if (error) throw error;
      return NextResponse.json({ success: true, message: "All notifications marked as read" });
    }

    if (notification_ids && Array.isArray(notification_ids)) {
      const { error } = await supabaseAdmin
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .in("id", notification_ids)
        .eq("user_id", user.id);

      if (error) throw error;
      return NextResponse.json({ success: true, updated: notification_ids.length });
    }

    return NextResponse.json({ error: "Provide notification_ids or mark_all" }, { status: 400 });
  } catch (error: unknown) {
    console.error("Notification update error:", error);
    return NextResponse.json(
      { error: getErrorMessage(error) || "Failed to update notifications" },
      { status: 500 }
    );
  }
}
