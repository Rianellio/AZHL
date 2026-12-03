/**
 * The league's official regular-season calendar (Production QA Patch 1, supplied by the league
 * operator on 2026-12-03) — reviewed public facts, no database access, so the seed, the tests and
 * the web app read the same source. See .claude/match-operations.md §Calendar.
 *
 * What is (and isn't) confirmed:
 * - every fixture's league date (Asia/Baku) and home/away assignment;
 * - the face-off time: 21:45 Asia/Baku for all 24 games (league confirmation at release
 *   approval, 2026-12-03); a fixture without `start` would be "Time TBA" (the seed stores it at
 *   12:00 UTC of its date with `startTimeConfirmed = false` — never an invented time);
 * - the venue: Heydar Aliyev Sports and Concert Complex for every game;
 * - official match numbers: none (matchNumber stays null);
 * - March 2027 dates are subject to holiday confirmation (shown with that qualification);
 * - playoffs and the season end: not confirmed — the regular-season end (the last fixture) is not
 *   the season end; more games and playoff dates will be announced.
 */

export type CalendarStage = "REGULAR_SEASON" | "PRESEASON" | "PLAYOFF";

export interface CalendarFixture {
  stage: CalendarStage;
  /** League calendar date (Asia/Baku), YYYY-MM-DD. */
  date: string;
  /** Team abbreviations. */
  home: string;
  away: string;
  /** Confirmed face-off, ISO with the Asia/Baku offset; absent = time TBA. */
  start?: string;
}

export interface DateRange {
  /** Inclusive league dates, YYYY-MM-DD. */
  from: string;
  to: string;
}

export type DateQualification = "HOLIDAY_CONFIRMATION";

export interface SeasonCalendar {
  /** Season label as stored (seasons.label). */
  season: string;
  teams: readonly string[];
  /** First day of the regular season (also the season start). */
  regularSeasonStart: string;
  /** Games every pair of teams plays against each other at each venue. */
  meetingsPerVenue: number;
  breaks: readonly (DateRange & { kind: "WINTER_BREAK" })[];
  /** Dates published with a qualification (still part of the confirmed calendar). */
  qualifications: readonly (DateRange & { stage: CalendarStage; reason: DateQualification })[];
  fixtures: readonly CalendarFixture[];
}

/** Confirmed face-off of every 2026-27 regular-season game (Asia/Baku). */
const FACE_OFF = "21:45:00+04:00";

const regular = (date: string, home: string, away: string): CalendarFixture => ({
  stage: "REGULAR_SEASON",
  date,
  home,
  away,
  start: `${date}T${FACE_OFF}`,
});

export const SEASON_CALENDAR_2026_27: SeasonCalendar = {
  season: "2026-27",
  teams: ["QAR", "ULD", "GAL", "BUT"],
  regularSeasonStart: "2026-12-01",
  meetingsPerVenue: 2,
  breaks: [{ kind: "WINTER_BREAK", from: "2026-12-18", to: "2027-01-18" }],
  qualifications: [
    {
      stage: "REGULAR_SEASON",
      from: "2027-03-01",
      to: "2027-03-31",
      reason: "HOLIDAY_CONFIRMATION",
    },
  ],
  fixtures: [
    // December 2026
    regular("2026-12-01", "QAR", "ULD"),
    regular("2026-12-03", "BUT", "GAL"),
    regular("2026-12-08", "QAR", "BUT"),
    regular("2026-12-10", "ULD", "GAL"),
    regular("2026-12-15", "GAL", "QAR"),
    regular("2026-12-17", "ULD", "BUT"),
    // January 2027
    regular("2027-01-19", "ULD", "QAR"),
    regular("2027-01-21", "GAL", "BUT"),
    regular("2027-01-26", "BUT", "QAR"),
    regular("2027-01-28", "GAL", "ULD"),
    // February 2027
    regular("2027-02-02", "QAR", "GAL"),
    regular("2027-02-04", "BUT", "ULD"),
    regular("2027-02-09", "BUT", "GAL"),
    regular("2027-02-11", "QAR", "ULD"),
    regular("2027-02-16", "ULD", "GAL"),
    regular("2027-02-18", "QAR", "BUT"),
    regular("2027-02-23", "ULD", "BUT"),
    regular("2027-02-25", "GAL", "QAR"),
    // March 2027 — subject to holiday confirmation
    regular("2027-03-02", "GAL", "BUT"),
    regular("2027-03-04", "ULD", "QAR"),
    regular("2027-03-11", "BUT", "QAR"),
    regular("2027-03-16", "BUT", "ULD"),
    regular("2027-03-18", "QAR", "GAL"),
    regular("2027-03-30", "GAL", "ULD"),
  ],
};

/** Every reviewed season calendar, by season label. */
export const SEASON_CALENDARS: Readonly<Record<string, SeasonCalendar>> = {
  [SEASON_CALENDAR_2026_27.season]: SEASON_CALENDAR_2026_27,
};

/** Stable fixture identity — the same key the seed has used since AZHL-003-R2. */
export function fixtureKey(season: string, fixture: CalendarFixture): string {
  return `${season}:${fixture.stage}:${fixture.date}:${fixture.home}-${fixture.away}`;
}

const inRange = (date: string, range: DateRange) => date >= range.from && date <= range.to;

/** The qualification published for a fixture date, or null when the date is unqualified. */
export function calendarDateQualification(
  stage: CalendarStage,
  leagueDate: string,
): DateQualification | null {
  for (const calendar of Object.values(SEASON_CALENDARS))
    for (const q of calendar.qualifications)
      if (q.stage === stage && inRange(leagueDate, q)) return q.reason;
  return null;
}

/** Last regular-season fixture date — the regular-season end, not the season end. */
export function regularSeasonEnd(calendar: SeasonCalendar): string | null {
  const dates = calendar.fixtures.filter((f) => f.stage === "REGULAR_SEASON").map((f) => f.date);
  return dates.length > 0 ? dates.reduce((a, b) => (b > a ? b : a)) : null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const START_RE = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}\+04:00$/;

function isRealDate(date: string): boolean {
  if (!DATE_RE.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/**
 * Structural validation of a season calendar. Returns every problem (empty = valid):
 * - dates are real, start times carry the Baku offset and fall on the fixture date;
 * - teams are league teams, never against themselves, at most one game per team per date;
 * - no fixture is listed twice (same stable key) and none falls in a break or before the start;
 * - regular season: a balanced round robin — every ordered pairing (home, away) exactly
 *   `meetingsPerVenue` times, so each team plays the same number of home and away games.
 */
export function validateSeasonCalendar(calendar: SeasonCalendar): string[] {
  const problems: string[] = [];
  const teams = new Set(calendar.teams);
  const keys = new Set<string>();
  const busy = new Set<string>();
  for (const [i, f] of calendar.fixtures.entries()) {
    const where = `fixture ${i + 1} (${f.date} ${f.home}–${f.away})`;
    if (!isRealDate(f.date)) problems.push(`${where}: invalid date`);
    if (!teams.has(f.home) || !teams.has(f.away)) problems.push(`${where}: unknown team`);
    if (f.home === f.away) problems.push(`${where}: a team can't play itself`);
    if (f.start !== undefined) {
      const match = START_RE.exec(f.start);
      if (!match) problems.push(`${where}: start must be ISO with the +04:00 (Baku) offset`);
      else if (match[1] !== f.date) problems.push(`${where}: start is not on the fixture date`);
    }
    const key = fixtureKey(calendar.season, f);
    if (keys.has(key)) problems.push(`${where}: listed twice`);
    keys.add(key);
    for (const team of [f.home, f.away]) {
      if (busy.has(`${f.date}:${team}`)) problems.push(`${where}: ${team} already plays that day`);
      busy.add(`${f.date}:${team}`);
    }
    if (f.stage === "REGULAR_SEASON" && f.date < calendar.regularSeasonStart)
      problems.push(`${where}: before the season start ${calendar.regularSeasonStart}`);
    for (const b of calendar.breaks)
      if (inRange(f.date, b)) problems.push(`${where}: inside the ${b.from}–${b.to} break`);
  }
  const regularFixtures = calendar.fixtures.filter((f) => f.stage === "REGULAR_SEASON");
  const meetings = new Map<string, number>();
  for (const f of regularFixtures)
    meetings.set(`${f.home}-${f.away}`, (meetings.get(`${f.home}-${f.away}`) ?? 0) + 1);
  for (const home of calendar.teams)
    for (const away of calendar.teams) {
      if (home === away) continue;
      const n = meetings.get(`${home}-${away}`) ?? 0;
      if (n !== calendar.meetingsPerVenue)
        problems.push(`${home} hosts ${away} ${n} time(s), expected ${calendar.meetingsPerVenue}`);
    }
  const expected = calendar.teams.length * (calendar.teams.length - 1) * calendar.meetingsPerVenue;
  if (regularFixtures.length !== expected)
    problems.push(`${regularFixtures.length} regular-season fixtures, expected ${expected}`);
  const opener = regularFixtures.map((f) => f.date).sort()[0];
  if (opener !== undefined && opener !== calendar.regularSeasonStart)
    problems.push(
      `the first fixture ${opener} is not the season start ${calendar.regularSeasonStart}`,
    );
  return problems;
}
