// Phase 1: input sanitization for chat messages, extracted for unit testing.
export const MAX_MESSAGE_LENGTH = 4000;

// Strips control characters (except tab/newline), trims, and caps length.
export function sanitizeMessageContent(raw: string | null | undefined): string {
  return (raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
}
