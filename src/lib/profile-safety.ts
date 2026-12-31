import type { ProfileRow } from "@/types/models";

export const MINIMUM_AGE = 18;
const DEMO_PROFILE_KEY = "nomance_demo_profile_v1";

/** Strict calendar-date handling; date-only values must not shift with timezone. */
export function ageFromBirthDate(value: unknown, today = new Date()): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  const currentYear = today.getUTCFullYear(), currentMonth = today.getUTCMonth() + 1, currentDay = today.getUTCDate();
  let age = currentYear - year;
  if (currentMonth < month || (currentMonth === month && currentDay < day)) age--;
  return age >= 0 && age <= 125 ? age : null;
}

export function isAdultBirthDate(value: unknown, today = new Date()): boolean {
  const age = ageFromBirthDate(value, today);
  return age !== null && age >= MINIMUM_AGE;
}

export function latestAdultBirthDate(today = new Date()): string {
  const year = today.getUTCFullYear() - MINIMUM_AGE;
  const month = today.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(today.getUTCDate(), lastDay))).toISOString().slice(0, 10);
}

/** Coarse 0.25-degree grid. This reduces precision, not a guarantee of anonymity. */
export function approximateLocation(latitude: unknown, longitude: unknown): {location_lat: number | null; location_lng: number | null} {
  if (typeof latitude !== "number" || typeof longitude !== "number" ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return {location_lat: null, location_lng: null};
  }
  return {location_lat: Math.round(latitude * 4) / 4 || 0, location_lng: Math.round(longitude * 4) / 4 || 0};
}

/** Read only the new explicit demo cache; never read legacy shared profile data. */
export function readDemoProfile(storage: Pick<Storage, "getItem">, userId: string): Partial<ProfileRow> | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(DEMO_PROFILE_KEY) ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value) || !("id" in value) || value.id !== userId) return null;
    return value as Partial<ProfileRow>;
  } catch {
    return null;
  }
}

export function writeDemoProfile(storage: Pick<Storage, "setItem">, profile: Record<string, unknown> & {id: string}) {
  // Demo identities are local fictional drafts, not substitutes for authenticated data.
  storage.setItem(DEMO_PROFILE_KEY, JSON.stringify({...profile, location_lat: null, location_lng: null}));
}
