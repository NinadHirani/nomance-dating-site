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
