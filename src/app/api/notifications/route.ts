import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getErrorMessage } from "@/lib/utils";
import { requireUser, enforceRateLimit, isGuestRequest, getSupabaseAdmin, resolveApiRouteMode } from "@/lib/api-auth";

// Prevent Next.js from pre-rendering this route at build time
export const dynamic = "force-dynamic";

// getSupabaseAdmin now comes from @/lib/api-auth (Phase 4).

// GET: Fetch notifications for current user
export async function GET(request: NextRequest) {
  try {
    // Demo branch requires the EXPLICIT guest cookie and is IP rate limited;
    // everything else goes through requireUser (503 without admin config,
    // 401 without a valid session).
    if (resolveApiRouteMode(request, Boolean(getSupabaseAdmin())).kind === "guest") {
      const limited = await enforceRateLimit(request, "notifications-demo-get", 30, 60000);
      if (limited) return limited;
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

    const auth = await requireUser(request);
    if ("response" in auth) return auth.response;
    const { supabaseAdmin: db, userId } = auth.context;

    const limited = await enforceRateLimit(request, "notifications", 60, 60000, userId);
    if (limited) return limited;

    const { data, error } = await db
      .from("notifications")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      // Live-schema audit (5 Dec 2026): notifications may not exist yet on a
      // given project (Postgres 42P01). Degrade to an empty list instead of a
      // 500 so authenticated users are not locked out of the app shell.
      if ((error as { code?: string }).code === "42P01") {
        console.warn("notifications table missing; returning empty list");
        return NextResponse.json({ notifications: [], unread_count: 0 });
      }
      throw error;
    }

    const { count: unreadCount } = await db
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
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
    // Demo branch requires the EXPLICIT guest cookie and is IP rate limited.
    if (resolveApiRouteMode(request, Boolean(getSupabaseAdmin())).kind === "guest") {
      const limited = await enforceRateLimit(request, "notifications-demo-post", 10, 60000);
      if (limited) return limited;
      const body = await request.json();
      const { user_id, type, title } = body;
      if (!user_id || !type || !title) {
        return NextResponse.json(
          { error: "Missing required fields: user_id, type, title" },
          { status: 400 }
        );
      }
      return NextResponse.json({ success: true, notification: { id: `notif-${Date.now()}`, ...body } });
    }

    // Any authenticated client may notify only itself; server-side flows use
    // the service role directly. Prevents spoofed notifications.
    const auth = await requireUser(request);
    if ("response" in auth) return auth.response;
    const { supabaseAdmin: db, userId } = auth.context;

    const body = await request.json();
    const { user_id, type, title, body: notifBody, metadata } = body;
    if (!user_id || !type || !title) {
      return NextResponse.json(
        { error: "Missing required fields: user_id, type, title" },
        { status: 400 }
      );
    }
    if (user_id !== userId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const limited = await enforceRateLimit(request, "notifications-post", 10, 60000, userId);
    if (limited) return limited;

    const { data, error } = await db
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

    if (error) {
      // Live-schema audit (5 Dec 2026): notifications may not exist yet on a
      // given project (Postgres 42P01). Report a clear 503 instead of a raw 500.
      if ((error as { code?: string }).code === "42P01") {
        return NextResponse.json(
          { error: "Notifications storage is not provisioned on this project yet" },
          { status: 503 }
        );
      }
      throw error;
    }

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
    // Demo branch requires the EXPLICIT guest cookie and is IP rate limited.
    if (resolveApiRouteMode(request, Boolean(getSupabaseAdmin())).kind === "guest") {
      const limited = await enforceRateLimit(request, "notifications-demo-patch", 30, 60000);
      if (limited) return limited;
      return NextResponse.json({ success: true, message: "Marked as read (demo mode)" });
    }

    const auth = await requireUser(request);
    if ("response" in auth) return auth.response;
    const { supabaseAdmin: db, userId } = auth.context;

    const body = await request.json();
    const { notification_ids, mark_all } = body;

    const limited = await enforceRateLimit(request, "notifications-patch", 60, 60000, userId);
    if (limited) return limited;

    if (mark_all) {
      const { error } = await db
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("user_id", userId)
        .is("read_at", null);

      if (error) {
        // Live-schema audit (5 Dec 2026): notifications may not exist yet on a
        // given project (Postgres 42P01). Report a clear 503 instead of a raw
        // 500; nothing can be marked read on a project without the table.
        if ((error as { code?: string }).code === "42P01") {
          return NextResponse.json(
            { error: "Notifications storage is not provisioned on this project yet" },
            { status: 503 }
          );
        }
        throw error;
      }
      return NextResponse.json({ success: true, message: "All notifications marked as read" });
    }

    if (notification_ids && Array.isArray(notification_ids)) {
      const { error } = await db
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .in("id", notification_ids)
        .eq("user_id", userId);

      if (error) {
        // Live-schema audit (5 Dec 2026): notifications may not exist yet on a
        // given project (Postgres 42P01). Report a clear 503 instead of a raw
        // 500; nothing can be marked read on a project without the table.
        if ((error as { code?: string }).code === "42P01") {
          return NextResponse.json(
            { error: "Notifications storage is not provisioned on this project yet" },
            { status: 503 }
          );
        }
        throw error;
      }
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
