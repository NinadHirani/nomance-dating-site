// Same-origin redirect target normalization for the OAuth callback's `next`
// parameter (Phase 6 review round).
// - Missing or non-relative -> /social
// - Protocol-relative ("//evil.com"), scheme URLs ("javascript:..."),
//   absolute http(s) URLs, or anything whose resolved origin differs from
//   the request's origin -> /social
// - Backslashes and NUL bytes are rejected outright (some parsers treat
//   backslashes as slashes, enabling bypass tricks).
export function resolveNextUrl(next: string | null | undefined, origin: string): string {
  const fallback = '/social'
  if (!next) return fallback
  const trimmed = next.trim()
  if (!trimmed.startsWith('/')) return fallback
  if (trimmed.includes('\\') || trimmed.includes('\u0000')) return fallback
  try {
    const resolved = new URL(trimmed, origin)
    if (resolved.origin !== origin) return fallback
    if (!resolved.pathname.startsWith('/')) return fallback
    return resolved.pathname + resolved.search + resolved.hash
  } catch {
    return fallback
  }
}
