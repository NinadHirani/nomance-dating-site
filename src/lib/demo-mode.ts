import { isSupabaseConfigured } from "@/lib/supabase";

/**
 * Demo mode is explicit only: Supabase is not configured, or the user entered
 * through the guest/demo entry on /auth (tracked as is_guest).
 *
 * Never key demo behavior off id strings (prefixes like "m" or "0000" are not
 * identities; real UUIDs can start with any hex character). Everywhere the app
 * needs to decide "am I allowed to show or write demo data", use this.
 */
export function isDemoContext(user?: unknown): boolean {
  return !isSupabaseConfigured() || (user !== null && user !== undefined && (user as { is_guest?: boolean }).is_guest === true);
}
