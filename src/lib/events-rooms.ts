import type { EventRow, RoomRow } from '@/types/models'

// Phase 6 (Events + Interest Rooms wiring): shared join/leave decision
// helpers so the client-side guards on the events page are testable.
// The database remains authoritative; these are honest client guidance.

export type JoinDecision = { allowed: true } | { allowed: false; reason: string }

export function eventJoinDecision(
  event: EventRow | undefined,
  currentParticipants?: number | null
): JoinDecision {
  if (!event) return { allowed: true }
  const max = event.max_participants
  if (max != null && (currentParticipants ?? event.current_participants ?? 0) >= max) {
    return { allowed: false, reason: 'This event is full' }
  }
  return { allowed: true }
}

export function roomJoinDecision(
  room: RoomRow | undefined,
  userId: string,
  alreadyJoined: boolean
): JoinDecision {
  if (alreadyJoined) return { allowed: true }
  // Invite-only rooms are readable only by their creator and members
  // (phase 3 privacy policies); joining from the UI is creator/member only.
  if (room?.invite_only && room.created_by !== userId) {
    return { allowed: false, reason: 'This room is invite-only' }
  }
  return { allowed: true }
}

// DB error mapping for the event join path (Phase 6 review round): the UI
// reports what actually happened instead of one generic failure toast.
// - 23505 / duplicate key: the membership already exists (idempotent rejoin)
// - P0001 'EVENT_FULL': the guarded join_event RPC refused an overbooked join
// - anything else: an honest generic failure
export type MappedJoinError = {
  message: string;
  alreadyJoined?: boolean;
  eventFull?: boolean;
};

export function mapJoinEventError(error: unknown): MappedJoinError {
  const err = error as { code?: string; message?: string } | null;
  const code = err?.code ?? "";
  const message = err?.message ?? "";
  if (code === "23505" || /duplicate key/i.test(message)) {
    return { message: "You're already in this event", alreadyJoined: true };
  }
  if (code === "P0001" && /EVENT_FULL|full/i.test(message)) {
    return { message: "This event just filled up", eventFull: true };
  }
  return { message: "That didn't go through. Please try again." };
}

// True when the error means the guarded RPC itself is not deployed yet, so
// the caller can fall back to the direct insert (pre-migration behaviour).
export function isMissingRpcError(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (!err) return false;
  return err.code === "PGRST202" || /could not find the function/i.test(err.message ?? "");
}

// Phase 7 addendum (event_type audit): which tab an event renders in. The
// first tab ("events") is the DEFAULT tab: it shows meetup events plus any
// event whose event_type is not claimed by a dedicated tab. The schema
// documents 'online' alongside meetup/speed_dating/interest_room and defines
// no check constraint, so unknown values must stay visible, never silently
// dropped. Dedicated tabs stay exact-match.
export type EventTab = "events" | "speed" | "rooms";

export function eventMatchesTab(eventType: string, tab: EventTab): boolean {
  if (tab === "speed") return eventType === "speed_dating";
  if (tab === "rooms") return eventType === "interest_room";
  return eventType !== "speed_dating" && eventType !== "interest_room";
}

// The live project's events table carries the ownership column as host_id
// (migration/complete-realtime-setup.sql), while fresh installs and the
// owner-gated phase3 alignment use created_by. Shared helpers so the
// events page works against BOTH shapes instead of assuming one.
export type EventsHostColumn = 'created_by' | 'host_id'

// Postgres undefined-column (42703) and the PostgREST missing-column /
// missing-relationship shapes (PGRST204, and "Could not find ..." messages)
// cover what a select or insert against a column the schema does not have
// returns.
export function isUnknownColumnError(
  error: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!error) return false
  if (error.code === '42703' || error.code === 'PGRST204') return true
  return !!error.message && error.message.toLowerCase().includes('could not find')
}
