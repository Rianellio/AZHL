import { describe, expect, it } from "vitest";
import { ageOnDate, leagueCalendarDate } from "./player-age";

// Fictional dates only.
describe("ageOnDate", () => {
  it.each([
    ["the day before the birthday", "2000-06-15", "2026-06-14", 25],
    ["the birthday", "2000-06-15", "2026-06-15", 26],
    ["the day after the birthday", "2000-06-15", "2026-06-16", 26],
    ["year end vs. year start", "2000-12-31", "2027-01-01", 26],
    ["leap-day birth, 28 Feb of a common year", "2004-02-29", "2027-02-28", 22],
    ["leap-day birth, 1 Mar of a common year", "2004-02-29", "2027-03-01", 23],
    ["leap-day birth, 29 Feb of a leap year", "2004-02-29", "2028-02-29", 24],
  ])("%s", (_label, birth, on, age) => {
    expect(ageOnDate(birth, on)).toBe(age);
  });

  it("never yields a negative age for a birth date after the reference date (AZHL-001-12)", () => {
    expect(ageOnDate("2199-01-01", "2026-11-26")).toBeNull();
    expect(ageOnDate("2026-11-27", "2026-11-26")).toBeNull();
    expect(ageOnDate("2026-11-26", "2026-11-26")).toBe(0);
  });
});

describe("leagueCalendarDate", () => {
  it("follows Asia/Baku (UTC+4), not UTC", () => {
    expect(leagueCalendarDate(new Date("2026-06-14T20:30:00Z"))).toBe("2026-06-15");
    expect(leagueCalendarDate(new Date("2026-06-14T19:30:00Z"))).toBe("2026-06-14");
  });
});
