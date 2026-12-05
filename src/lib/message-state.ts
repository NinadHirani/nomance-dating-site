// Phase 7 (coverage round): pure helpers for the optimistic message-send
// lifecycle, extracted from the chat page so the optimistic / realtime-echo /
// failure behaviour is unit-testable without a Supabase backend.
import type { MessageRow } from "@/types/models";

/** An optimistic row the page appends before the server confirms the insert. */
export function buildOptimisticMessage(
  matchId: string,
  senderId: string,
  content: string,
  nowIso: string = new Date().toISOString()
): MessageRow {
  return {
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    match_id: matchId,
    sender_id: senderId,
    content,
    created_at: nowIso,
    seen_at: null,
    _optimistic: true,
  };
}

/** Swap the optimistic row for the saved server row once the insert returns. */
export function applySendSuccess(
  prev: MessageRow[],
  optimisticId: string,
  saved: MessageRow
): MessageRow[] {
  return prev.map((m) => (m.id === optimisticId ? saved : m));
}

/**
 * Mark the optimistic row failed on a rejected insert. The row keeps its
 * content so the UI can offer a tap-to-retry; nothing is silently dropped.
 */
export function markSendFailed(prev: MessageRow[], optimisticId: string): MessageRow[] {
  return prev.map((m) => (m.id === optimisticId ? { ...m, _failed: true } : m));
}

/**
 * Merge a realtime INSERT echo into the list without duplicates:
 * - a row we already hold (same id) is ignored;
 * - a still-pending optimistic row with the same sender and content is
 *   replaced in place, so the echo racing the insert response never shows
 *   the message twice;
 * - anything else appends.
 */
export function dedupeRealtimeEcho(prev: MessageRow[], incoming: MessageRow): MessageRow[] {
  if (prev.some((m) => m.id === incoming.id)) return prev;
  const pendingIdx = prev.findIndex(
    (m) => m._optimistic && m.sender_id === incoming.sender_id && m.content === incoming.content
  );
  if (pendingIdx >= 0) {
    const next = [...prev];
    next[pendingIdx] = incoming;
    return next;
  }
  return [...prev, incoming];
}
