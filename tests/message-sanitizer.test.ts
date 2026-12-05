import { describe, it, expect } from "vitest";
import { sanitizeMessageContent, MAX_MESSAGE_LENGTH } from "@/lib/message-sanitizer";

describe("sanitizeMessageContent", () => {
  it("keeps normal text intact", () => {
    expect(sanitizeMessageContent("Hello there! \u263A")).toBe("Hello there! \u263A");
  });

  it("strips control characters", () => {
    expect(sanitizeMessageContent("a\u0000b\u0007c\u001F")).toBe("abc");
  });

  it("keeps tabs and newlines", () => {
    expect(sanitizeMessageContent("line1\nline2\tend")).toBe("line1\nline2\tend");
  });

  it("caps at 4000 chars", () => {
    const long = "x".repeat(MAX_MESSAGE_LENGTH + 500);
    expect(sanitizeMessageContent(long).length).toBe(MAX_MESSAGE_LENGTH);
  });

  it("trims whitespace", () => {
    expect(sanitizeMessageContent("   hi   ")).toBe("hi");
  });

  it("handles empty and null input", () => {
    expect(sanitizeMessageContent("")).toBe("");
    expect(sanitizeMessageContent(null)).toBe("");
  });
});
