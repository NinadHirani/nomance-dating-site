import { describe, it, expect } from "vitest";
import {
  buildOptimisticMessage,
  applySendSuccess,
  markSendFailed,
  dedupeRealtimeEcho,
} from "../src/lib/message-state";
import type { MessageRow } from "../src/types/models";

const row = (over: Partial<MessageRow> = {}): MessageRow => ({
  id: "srv-1",
  match_id: "match-1",
  sender_id: "user-a",
  content: "hello",
  created_at: "2026-12-04T10:00:00Z",
  seen_at: null,
  ...over,
});

describe("buildOptimisticMessage", () => {
  it("builds a pending row keyed to the authenticated sender", () => {
    const m = buildOptimisticMessage("match-1", "user-a", "hi", "2026-12-04T10:00:00Z");
    expect(m.match_id).toBe("match-1");
    expect(m.sender_id).toBe("user-a");
    expect(m.content).toBe("hi");
    expect(m.created_at).toBe("2026-12-04T10:00:00Z");
    expect(m.seen_at).toBeNull();
    expect(m._optimistic).toBe(true);
    expect(m._failed).toBeUndefined();
    expect(m.id).toMatch(/^msg-/);
  });
  it("never reuses an id, even for two sends in the same millisecond", () => {
    const a = buildOptimisticMessage("match-1", "user-a", "one");
    const b = buildOptimisticMessage("match-1", "user-a", "two");
    expect(a.id).not.toBe(b.id);
  });
});

describe("applySendSuccess", () => {
  it("replaces only the optimistic row with the saved server row", () => {
    const pending = buildOptimisticMessage("match-1", "user-a", "hi");
    const other = row({ id: "srv-0", content: "earlier" });
    const saved = row({ id: "srv-1", content: "hi" });
    const next = applySendSuccess([other, pending], pending.id, saved);
    expect(next).toEqual([other, saved]);
  });
  it("leaves the list unchanged when the optimistic row is already gone (retried away)", () => {
    const saved = row({ id: "srv-1" });
    expect(applySendSuccess([], "msg-gone", saved)).toEqual([]);
  });
});

describe("markSendFailed", () => {
  it("marks only the target row failed and keeps its content for retry", () => {
    const pending = buildOptimisticMessage("match-1", "user-a", "hi");
    const other = row({ id: "srv-0" });
    const next = markSendFailed([other, pending], pending.id);
    expect(next[0]).toEqual(other);
    expect(next[1]._failed).toBe(true);
    expect(next[1]._optimistic).toBe(true);
    expect(next[1].content).toBe("hi");
  });
  it("leaves other rows untouched", () => {
    const a = buildOptimisticMessage("match-1", "user-a", "one");
    const b = buildOptimisticMessage("match-1", "user-a", "two");
    const next = markSendFailed([a, b], a.id);
    expect(next[1]._failed).toBeUndefined();
  });
});

describe("dedupeRealtimeEcho", () => {
  it("appends a genuinely new incoming row", () => {
    const next = dedupeRealtimeEcho([row()], row({ id: "srv-2", content: "later" }));
    expect(next).toHaveLength(2);
  });
  it("ignores an echo for a row we already hold by id", () => {
    const existing = row({ id: "srv-1" });
    expect(dedupeRealtimeEcho([existing], row({ id: "srv-1" }))).toHaveLength(1);
  });
  it("replaces the matching still-pending optimistic row in place (echo races the insert response)", () => {
    const pending = buildOptimisticMessage("match-1", "user-a", "hi");
    const confirmed = row({ id: "srv-1", content: "hi" });
    const next = dedupeRealtimeEcho([pending], confirmed);
    expect(next).toHaveLength(1);
    expect(next[0]).toEqual(confirmed);
  });
  it("never replaces a confirmed row even when sender and content match", () => {
    const confirmed = row({ id: "srv-1", content: "hi", _optimistic: false });
    const incoming = row({ id: "srv-9", content: "hi" });
    const next = dedupeRealtimeEcho([confirmed], incoming);
    expect(next).toHaveLength(2);
    expect(next[0].id).toBe("srv-1");
  });
  it("does not match an optimistic row from a different sender or content", () => {
    const pending = buildOptimisticMessage("match-1", "user-a", "hi");
    const incoming = row({ id: "srv-2", sender_id: "user-b", content: "hi" });
    const next = dedupeRealtimeEcho([pending], incoming);
    expect(next).toHaveLength(2);
    expect(next[0]._optimistic).toBe(true);
  });
});
