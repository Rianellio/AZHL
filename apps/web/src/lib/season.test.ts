import { describe, expect, it } from "vitest";
import type { GameDTO } from "@azhl/types";
import { formatSeasonLabel, regularSeasonState } from "./season";
import { formatPercentage } from "./stat-format";

const game = (startTime: string, status: GameDTO["status"] = "SCHEDULED"): GameDTO =>
  ({ startTime, status, stage: "REGULAR_SEASON" }) as GameDTO;

describe("season label and state (Production QA Patch 1)", () => {
  it("shows the season as 2026/27", () => {
    expect(formatSeasonLabel("2026-27")).toBe("2026/27");
    expect(formatSeasonLabel("Winter")).toBe("Winter");
  });

  const calendar = [
    game("2026-12-01T17:45:00Z", "FINAL"),
    game("2026-12-03T12:00:00Z"),
    game("2027-03-30T12:00:00Z"),
  ];

  it("is in progress once a result is published, with played/total from the calendar", () => {
    expect(regularSeasonState(calendar, new Date("2026-12-03T09:00:00Z"))).toEqual({
      phase: "inProgress",
      played: 1,
      total: 3,
      firstGame: "2026-12-01T17:45:00Z",
      lastGame: "2027-03-30T12:00:00Z",
    });
  });

  it("is upcoming before the first match day, in progress on it, complete when all are played", () => {
    const fresh = calendar.map((g) => ({ ...g, status: "SCHEDULED" as const }));
    expect(regularSeasonState(fresh, new Date("2026-11-30T12:00:00Z")).phase).toBe("upcoming");
    // 2026-12-01 00:30 Baku is already the first match day.
    expect(regularSeasonState(fresh, new Date("2026-11-30T20:30:00Z")).phase).toBe("inProgress");
    const done = calendar.map((g) => ({ ...g, status: "FINAL" as const }));
    expect(regularSeasonState(done).phase).toBe("complete");
    expect(regularSeasonState([]).phase).toBe("upcoming");
  });

  it("formats team ratios", () => {
    expect(formatPercentage(11 / 15)).toBe("73.33%");
    expect(formatPercentage(5 / 29)).toBe("17.24%");
    expect(formatPercentage(null)).toBe("—");
  });
});
