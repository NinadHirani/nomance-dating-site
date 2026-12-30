/** Bounded JSON parsing for the coach endpoint; no provider or database calls. */
export const COACH_BODY_LIMIT = 64 * 1024;
type ChatTurn = { role: "user" | "assistant"; content: string };
type CoachInput = {
  requestType: "chat" | "analyze_bio" | "analyze_photos";
  bio: string;
  message: string;
  conversationHistory: ChatTurn[];
};
type InputResult = { ok: true; data: CoachInput } | { ok: false; error: string; status: 400 | 413 };
const invalid = (error: string, status: 400 | 413 = 400): InputResult => ({ ok: false, error, status });

export async function readCoachInput(request: Request): Promise<InputResult> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > COACH_BODY_LIMIT)) {
    return invalid("Request too large", 413);
  }
  if (!request.body) return invalid("Missing request body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > COACH_BODY_LIMIT) {
        await reader.cancel().catch(() => {});
        return invalid("Request too large", 413);
      }
      chunks.push(value);
    }
  } catch {
    return invalid("Invalid request body");
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  let body: unknown;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return invalid("Invalid JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("Invalid request");
  const record = body as Record<string, unknown>;
  const requestType = record.action ?? record.type;
  if (record.action !== undefined && record.type !== undefined && record.action !== record.type) return invalid("Conflicting request types");
  if (requestType !== "chat" && requestType !== "analyze_bio" && requestType !== "analyze_photos") return invalid("Invalid request type");
  const bio = record.bio ?? "";
  const message = record.message ?? "";
  if (typeof bio !== "string" || bio.length > 2000) return invalid("Bio must be text, max 2000 characters");
  if (typeof message !== "string" || message.length > 4000) return invalid("Message must be text, max 4000 characters");
  const history = record.conversationHistory ?? [];
  if (!Array.isArray(history) || history.length > 12) return invalid("Conversation history must have at most 12 turns");
  let total = message.length;
  const conversationHistory: ChatTurn[] = [];
  for (const turn of history) {
    if (!turn || typeof turn !== "object" || (turn.role !== "user" && turn.role !== "assistant") || typeof turn.content !== "string" || turn.content.length > 4000) {
      return invalid("Invalid conversation turn");
    }
    total += turn.content.length;
    if (total > 16000) return invalid("Conversation is too long");
    conversationHistory.push({ role: turn.role, content: turn.content });
  }
  return { ok: true, data: { requestType, bio, message, conversationHistory } };
}
