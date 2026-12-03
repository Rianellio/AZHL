/** The league's calendar date ("YYYY-MM-DD") — AZHL plays in Baku, so ages turn over on the
 * Asia/Baku date, not the server's or the visitor's. */
export function leagueCalendarDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baku",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Completed years between two calendar dates (both "YYYY-MM-DD", compared as dates — no time
 * zones, no milliseconds). Leap-day convention: someone born on 29 February has their birthday
 * on 1 March in non-leap years (the 28th is still "before the birthday"). Only ever called with a
 * verified full birth date — a birth year alone never produces an exact age. A birth date after
 * `onDate` (invalid data) yields null, never a negative age.
 *
 * Not used by any public surface: public age display is disabled for the initial release
 * (AZHL-001-R1) and kept here for a future authorized surface with consent revocation.
 */
export function ageOnDate(birthDate: string, onDate: string): number | null {
  if (birthDate > onDate) return null;
  const [by, bm, bd] = birthDate.split("-").map(Number) as [number, number, number];
  const [y, m, d] = onDate.split("-").map(Number) as [number, number, number];
  const hadBirthday = m > bm || (m === bm && d >= bd);
  return y - by - (hadBirthday ? 0 : 1);
}
