import { describe, expect, it } from "vitest";
import {
  SEASON_CALENDAR_2026_27 as CALENDAR,
  calendarDateQualification,
  fixtureKey,
  regularSeasonEnd,
  validateSeasonCalendar,
  type SeasonCalendar,
} from "./season-calendar";

describe("2026-27 regular-season calendar (Production QA Patch 1)", () => {
  it("is valid: 24 games, balanced home/away, every ordered pairing twice", () => {
    expect(validateSeasonCalendar(CALENDAR)).toEqual([]);
    expect(CALENDAR.fixtures).toHaveLength(24);
    for (const team of CALENDAR.teams) {
      expect(CALENDAR.fixtures.filter((f) => f.home === team)).toHaveLength(6);
      expect(CALENDAR.fixtures.filter((f) => f.away === team)).toHaveLength(6);
    }
  });

  it("keeps the published opener; every game faces off at the confirmed 21:45 Baku", () => {
    const keys = CALENDAR.fixtures.map((f) => fixtureKey(CALENDAR.season, f));
    expect(new Set(keys).size).toBe(24);
    expect(keys[0]).toBe("2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD");
    expect(CALENDAR.fixtures[0]!.start).toBe("2026-12-01T21:45:00+04:00");
    expect(CALENDAR.fixtures.every((f) => f.start === `${f.date}T21:45:00+04:00`)).toBe(true);
  });

  it("starts on 2026-12-01, ends the regular season on 2027-03-30, nothing in the winter break", () => {
    expect(CALENDAR.regularSeasonStart).toBe("2026-12-01");
    expect(regularSeasonEnd(CALENDAR)).toBe("2027-03-30");
    expect(
      CALENDAR.fixtures.filter((f) => f.date >= "2026-12-18" && f.date <= "2027-01-18"),
    ).toEqual([]);
    expect(CALENDAR.fixtures.filter((f) => f.date.startsWith("2026-12"))).toHaveLength(6);
    expect(CALENDAR.fixtures.filter((f) => f.date.startsWith("2027-01"))).toHaveLength(4);
    expect(CALENDAR.fixtures.filter((f) => f.date.startsWith("2027-02"))).toHaveLength(8);
    expect(CALENDAR.fixtures.filter((f) => f.date.startsWith("2027-03"))).toHaveLength(6);
  });

  it("qualifies March dates only (subject to holiday confirmation)", () => {
    expect(calendarDateQualification("REGULAR_SEASON", "2027-03-02")).toBe("HOLIDAY_CONFIRMATION");
    expect(calendarDateQualification("REGULAR_SEASON", "2027-03-30")).toBe("HOLIDAY_CONFIRMATION");
    expect(calendarDateQualification("REGULAR_SEASON", "2027-02-25")).toBeNull();
    expect(calendarDateQualification("PLAYOFF", "2027-03-30")).toBeNull();
  });

  it("rejects duplicates, swapped venues, double-booked teams and break dates", () => {
    const broken = (patch: (c: SeasonCalendar) => SeasonCalendar) =>
      validateSeasonCalendar(patch({ ...CALENDAR, fixtures: [...CALENDAR.fixtures] }));
    expect(broken((c) => ({ ...c, fixtures: [...c.fixtures, c.fixtures[1]!] })).join(" ")).toMatch(
      /listed twice/,
    );
    expect(
      broken((c) => {
        const f = [...c.fixtures];
        f[1] = { ...f[1]!, home: f[1]!.away, away: f[1]!.home };
        return { ...c, fixtures: f };
      }).join(" "),
    ).toMatch(/GAL hosts BUT 3 time/);
    expect(
      broken((c) => {
        const f = [...c.fixtures];
        f[2] = { ...f[2]!, date: "2026-12-03" };
        return { ...c, fixtures: f };
      }).join(" "),
    ).toMatch(/BUT already plays that day/);
    expect(
      broken((c) => {
        const f = [...c.fixtures];
        f[5] = { ...f[5]!, date: "2026-12-24" };
        return { ...c, fixtures: f };
      }).join(" "),
    ).toMatch(/break/);
    expect(
      broken((c) => {
        const f = [...c.fixtures];
        f[0] = { ...f[0]!, start: "2026-12-02T21:45:00+04:00" };
        return { ...c, fixtures: f };
      }).join(" "),
    ).toMatch(/not on the fixture date/);
  });
});
