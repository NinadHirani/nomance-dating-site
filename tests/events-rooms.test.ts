import { describe, it, expect } from "vitest";
import {
  eventMatchesTab,
  eventJoinDecision,
  roomJoinDecision,
  mapJoinEventError,
  isMissingRpcError,
  isUnknownColumnError,
} from "@/lib/events-rooms";
import type { EventRow, RoomRow } from "@/types/models";

const event = (over: Partial<EventRow> = {}): EventRow =>
  ({ id: "e1", title: "T", event_type: "meetup", event_date: new Date().toISOString(), ...over });

const room = (over: Partial<RoomRow> = {}): RoomRow =>
  ({ id: "r1", name: "R", ...over });

describe("eventJoinDecision", () => {
  it("blocks joining a full event", () => {
    const d = eventJoinDecision(event({ max_participants: 12, current_participants: 12 }));
    expect(d).toEqual({ allowed: false, reason: "This event is full" });
  });

  it("allows joining an event with space", () => {
    const d = eventJoinDecision(event({ max_participants: 12, current_participants: 11 }));
    expect(d).toEqual({ allowed: true });
  });

  it("allows joining when no capacity limit is set", () => {
    expect(eventJoinDecision(event({ max_participants: null }))).toEqual({ allowed: true });
    expect(eventJoinDecision(undefined)).toEqual({ allowed: true });
  });
});

describe("roomJoinDecision", () => {
  it("blocks joining an invite-only room the user did not create", () => {
    const d = roomJoinDecision(room({ invite_only: true, created_by: "creator" }), "someone-else", false);
    expect(d).toEqual({ allowed: false, reason: "This room is invite-only" });
  });

  it("lets the creator join their own invite-only room", () => {
    expect(roomJoinDecision(room({ invite_only: true, created_by: "me" }), "me", false)).toEqual({ allowed: true });
  });

  it("lets members join open rooms and leave any room they are in", () => {
    expect(roomJoinDecision(room(), "me", false)).toEqual({ allowed: true });
    expect(roomJoinDecision(room({ invite_only: true, created_by: "creator" }), "someone-else", true)).toEqual({ allowed: true });
  });
});

describe("mapJoinEventError (Phase 6 review round)", () => {
  it("maps a 23505 unique violation to an idempotent already-joined", () => {
    expect(mapJoinEventError({ code: "23505", message: "duplicate key value violates unique constraint" }))
      .toEqual({ message: "You're already in this event", alreadyJoined: true });
  });

  it("maps a duplicate-key message without a code the same way", () => {
    expect(mapJoinEventError({ message: "duplicate key value violates unique constraint" }))
      .toEqual({ message: "You're already in this event", alreadyJoined: true });
  });

  it("maps the guarded RPC's EVENT_FULL refusal", () => {
    expect(mapJoinEventError({ code: "P0001", message: "EVENT_FULL" }))
      .toEqual({ message: "This event just filled up", eventFull: true });
  });

  it("maps anything else to an honest generic failure", () => {
    expect(mapJoinEventError({ code: "42501", message: "row-level security violation" }))
      .toEqual({ message: "That didn't go through. Please try again." });
    expect(mapJoinEventError(null)).toEqual({ message: "That didn't go through. Please try again." });
  });
});

describe("isMissingRpcError (Phase 6 review round)", () => {
  it("recognises a not-yet-deployed function", () => {
    expect(isMissingRpcError({ code: "PGRST202", message: "Could not find the function public.join_event" })).toBe(true);
    expect(isMissingRpcError({ message: "Could not find the function public.join_event in the schema cache" })).toBe(true);
  });

  it("treats real failures as failures, not as a missing RPC", () => {
    expect(isMissingRpcError({ code: "P0001", message: "EVENT_FULL" })).toBe(false);
    expect(isMissingRpcError({ code: "42501", message: "row-level security violation" })).toBe(false);
    expect(isMissingRpcError(null)).toBe(false);
  });
});

describe("eventMatchesTab (Phase 7 addendum: unknown event_type stays visible)", () => {
  it("keeps the dedicated tabs exact-match", () => {
    expect(eventMatchesTab("speed_dating", "speed")).toBe(true);
    expect(eventMatchesTab("meetup", "speed")).toBe(false);
    expect(eventMatchesTab("interest_room", "rooms")).toBe(true);
    expect(eventMatchesTab("meetup", "rooms")).toBe(false);
  });

  it("renders meetup in the default tab", () => {
    expect(eventMatchesTab("meetup", "events")).toBe(true);
  });

  it("keeps the schema-documented 'online' type and unknown types visible in the default tab", () => {
    expect(eventMatchesTab("online", "events")).toBe(true);
    expect(eventMatchesTab("workshop", "events")).toBe(true);
    expect(eventMatchesTab("", "events")).toBe(true);
    expect(eventMatchesTab("online", "speed")).toBe(false);
    expect(eventMatchesTab("online", "rooms")).toBe(false);
  });
});

describe("isUnknownColumnError (live-schema host column probe)", () => {
  it("matches Postgres undefined-column and PostgREST missing-column shapes", () => {
    expect(isUnknownColumnError({ code: "42703", message: "column events.created_by does not exist" })).toBe(true);
    expect(isUnknownColumnError({ code: "PGRST204", message: "Could not find the 'created_by' column of 'events' in the schema cache" })).toBe(true);
  });

  it("does not match unrelated failures or empty errors", () => {
    expect(isUnknownColumnError(null)).toBe(false);
    expect(isUnknownColumnError({})).toBe(false);
    expect(isUnknownColumnError({ code: "23505", message: "duplicate key" })).toBe(false);
    expect(isUnknownColumnError({ code: "PGRST200", message: "Could not find a relationship between 'events' and 'profiles'" })).toBe(true);
  });
});
