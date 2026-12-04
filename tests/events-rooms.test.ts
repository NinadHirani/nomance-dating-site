import { describe, it, expect } from "vitest";
import { eventJoinDecision, roomJoinDecision } from "@/lib/events-rooms";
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
