import { describe, expect, it } from "vitest";
import {
  aggregateStatistics,
  teamShotMetrics,
  type StatsEvent,
  type StatsGame,
} from "./statistics";

const goal = (
  teamId: string,
  playerId: string,
  a1: string | null = null,
  a2: string | null = null,
  strength: StatsEvent["strength"] = null,
): StatsEvent => ({
  type: "GOAL",
  teamId,
  playerId,
  assist1PlayerId: a1,
  assist2PlayerId: a2,
  strength,
  penaltyMinutes: null,
});
const penalty = (teamId: string, playerId: string, minutes: number): StatsEvent => ({
  type: "PENALTY",
  teamId,
  playerId,
  assist1PlayerId: null,
  assist2PlayerId: null,
  strength: null,
  penaltyMinutes: minutes,
});

function game(
  id: string,
  stage: StatsGame["stage"],
  home: number,
  away: number,
  events: StatsEvent[],
  extra: Partial<StatsGame> = {},
): StatsGame {
  return {
    id,
    stage,
    homeTeamId: "H",
    awayTeamId: "A",
    homeScore: home,
    awayScore: away,
    decidedBy: "REGULATION",
    protocol: {
      homeShots: 30,
      awayShots: 20,
      participantsVerified: false,
      participants: [],
      events,
    },
    ...extra,
  };
}

describe("AZHL-003 statistics engine", () => {
  const regular = game("g1", "REGULAR_SEASON", 2, 1, [
    goal("H", "h1", "h2", "h3"),
    penalty("A", "a1", 2),
    goal("H", "h2", "h1", null, "POWER_PLAY"),
    goal("A", "a1"),
  ]);
  const friendly = game("g2", "PRESEASON", 0, 3, [
    goal("A", "a1"),
    goal("A", "a1"),
    goal("A", "a2", "a1"),
  ]);

  it("keeps competitions separate", () => {
    const reg = aggregateStatistics([regular, friendly], "REGULAR_SEASON");
    const pre = aggregateStatistics([regular, friendly], "PRESEASON");
    expect(reg.players!.get("a1")).toMatchObject({
      goals: 1,
      assists: 0,
      penalties: 1,
      penaltyMinutes: 2,
    });
    expect(pre.players!.get("a1")).toMatchObject({ goals: 2, assists: 1, points: 3, penalties: 0 });
    expect(reg.teams.get("H")).toMatchObject({ gamesPlayed: 1, wins: 1, points: 2, goalsFor: 2 });
    // Friendlies never produce standings points.
    expect(pre.teams.get("A")).toMatchObject({ gamesPlayed: 1, wins: 1, points: null });
  });

  it("aggregates goals, assists, points, penalties and power-play goals", () => {
    const reg = aggregateStatistics([regular], "REGULAR_SEASON");
    expect(reg.players!.get("h1")).toEqual({
      gamesPlayed: null,
      goals: 1,
      assists: 1,
      points: 2,
      penalties: 0,
      penaltyMinutes: 0,
      powerPlayGoals: 0,
    });
    expect(reg.players!.get("h2")).toMatchObject({
      goals: 1,
      assists: 1,
      points: 2,
      powerPlayGoals: 1,
    });
    expect(reg.players!.get("h3")).toMatchObject({ goals: 0, assists: 1, points: 1 });
    expect(reg.teams.get("A")).toMatchObject({
      penalties: 1,
      penaltyMinutes: 2,
      shotsFor: 20,
      shotsAgainst: 30,
      losses: 1,
      points: 0,
    });
  });

  it("never infers games played from scoring events or rosters", () => {
    const reg = aggregateStatistics([regular], "REGULAR_SEASON");
    for (const line of reg.players!.values()) expect(line.gamesPlayed).toBeNull();
  });

  it("derives games played only from verified lineups for every game", () => {
    const withLineup = game("g3", "REGULAR_SEASON", 1, 0, [goal("H", "h1")], {
      protocol: {
        homeShots: 10,
        awayShots: 8,
        participantsVerified: true,
        participants: [
          { playerId: "h1", teamId: "H" },
          { playerId: "h9", teamId: "H" },
          { playerId: "a1", teamId: "A" },
        ],
        events: [goal("H", "h1")],
      },
    });
    const all = aggregateStatistics([withLineup], "REGULAR_SEASON");
    expect(all.players!.get("h9")).toMatchObject({ gamesPlayed: 1, goals: 0 });
    expect(all.players!.get("h1")).toMatchObject({ gamesPlayed: 1, goals: 1 });
    // One game in scope without a lineup → games played unknown for everyone.
    const mixed = aggregateStatistics([withLineup, regular], "REGULAR_SEASON");
    expect(mixed.players!.get("h1")!.gamesPlayed).toBeNull();
  });

  it("withholds player statistics when a FINAL game in scope has no published protocol", () => {
    const bare = game("g4", "REGULAR_SEASON", 3, 2, [], { protocol: null });
    const result = aggregateStatistics([regular, bare], "REGULAR_SEASON");
    expect(result.players).toBeNull();
    expect(result.teams.get("H")).toMatchObject({
      gamesPlayed: 2,
      goalsFor: 5,
      shotsFor: null,
      penaltyMinutes: null,
    });
  });

  it("has no player statistics before any game (unavailable, not zero)", () => {
    expect(aggregateStatistics([], "REGULAR_SEASON").players).toBeNull();
    expect(aggregateStatistics([friendly], "REGULAR_SEASON").players).toBeNull();
  });

  it("awards shootout points by the verified regulation", () => {
    const so = game(
      "g5",
      "REGULAR_SEASON",
      3,
      2,
      [goal("H", "h1"), goal("H", "h1"), goal("A", "a1"), goal("A", "a1")],
      { decidedBy: "SHOOTOUT" },
    );
    const result = aggregateStatistics([so], "REGULAR_SEASON");
    expect(result.teams.get("H")).toMatchObject({ shootoutWins: 1, wins: 0, points: 2 });
    expect(result.teams.get("A")).toMatchObject({ shootoutLosses: 1, losses: 0, points: 1 });
  });

  it("is deterministic — input order never changes the result", () => {
    const games = [regular, friendly, game("g6", "REGULAR_SEASON", 0, 1, [goal("A", "a2", "a1")])];
    const a = aggregateStatistics(games, "REGULAR_SEASON");
    const b = aggregateStatistics([...games].reverse(), "REGULAR_SEASON");
    const sorted = (m: Map<string, unknown> | null) =>
      [...(m ?? new Map()).entries()].sort(([x], [y]) => x.localeCompare(y));
    expect(sorted(a.players)).toEqual(sorted(b.players));
    expect(sorted(a.teams)).toEqual(sorted(b.teams));
  });

  describe("team shot metrics (Production QA Patch 1)", () => {
    // 2026-12-01 QAR 5–4 ULD: periods 2–2, 3–1, 0–1, shots on goal 29–15, one ULD minor.
    const opener = game("dec1", "REGULAR_SEASON", 5, 4, [penalty("A", "u1", 2)], {
      homeTeamId: "QAR",
      awayTeamId: "ULD",
      protocol: {
        homeShots: 29,
        awayShots: 15,
        participantsVerified: false,
        participants: [],
        events: [penalty("ULD", "u1", 2)],
      },
    });

    it("reproduces the verified December 1 team figures", () => {
      const teams = aggregateStatistics([opener], "REGULAR_SEASON").teams;
      const qar = teamShotMetrics(teams.get("QAR")!)!;
      const uld = teamShotMetrics(teams.get("ULD")!)!;
      expect(qar).toMatchObject({
        shotsOnGoal: 29,
        shotsAgainst: 15,
        goalsFor: 5,
        goalsAgainst: 4,
        saves: 11,
        shotDifferential: 14,
        penaltyMinutes: 0,
      });
      expect(qar.savePercentage).toBeCloseTo(0.7333, 4);
      expect(qar.shootingPercentage).toBeCloseTo(0.1724, 4);
      expect(uld).toMatchObject({
        shotsOnGoal: 15,
        shotsAgainst: 29,
        goalsFor: 4,
        goalsAgainst: 5,
        saves: 24,
        shotDifferential: -14,
        penaltyMinutes: 2,
      });
      expect(uld.savePercentage).toBeCloseTo(0.8276, 4);
      expect(uld.shootingPercentage).toBeCloseTo(0.2667, 4);
    });

    it("weights season totals instead of averaging per-game percentages", () => {
      // H: 1 goal on 2 shots (50%), then 1 goal on 18 shots (5.6%) → 2/20 = 10%, not 27.8%.
      const g1 = game("w1", "REGULAR_SEASON", 1, 0, [], {
        protocol: {
          homeShots: 2,
          awayShots: 10,
          participantsVerified: false,
          participants: [],
          events: [],
        },
      });
      const g2 = game("w2", "REGULAR_SEASON", 1, 3, [], {
        protocol: {
          homeShots: 18,
          awayShots: 30,
          participantsVerified: false,
          participants: [],
          events: [],
        },
      });
      const h = teamShotMetrics(aggregateStatistics([g1, g2], "REGULAR_SEASON").teams.get("H")!)!;
      expect(h.shootingPercentage).toBeCloseTo(0.1, 10);
      expect(h.saves).toBe(37);
      expect(h.savePercentage).toBeCloseTo(37 / 40, 10);
    });

    it("excludes the shootout winner's bonus goal from goals on shots", () => {
      const so = game("so", "REGULAR_SEASON", 3, 2, [], { decidedBy: "SHOOTOUT" });
      const teams = aggregateStatistics([so], "REGULAR_SEASON").teams;
      expect(teams.get("H")).toMatchObject({ goalsFor: 3, regulationGoalsFor: 2 });
      expect(teamShotMetrics(teams.get("H")!)).toMatchObject({
        goalsFor: 2,
        goalsAgainst: 2,
        saves: 18,
      });
      expect(teamShotMetrics(teams.get("A")!)).toMatchObject({
        goalsFor: 2,
        goalsAgainst: 2,
        saves: 28,
      });
    });

    it("handles zero denominators and incomplete or inconsistent data", () => {
      const noShots = game("z", "REGULAR_SEASON", 0, 0, [], {
        decidedBy: "SHOOTOUT",
        homeScore: 1,
        protocol: {
          homeShots: 0,
          awayShots: 0,
          participantsVerified: false,
          participants: [],
          events: [],
        },
      });
      const z = teamShotMetrics(aggregateStatistics([noShots], "REGULAR_SEASON").teams.get("H")!)!;
      expect(z).toMatchObject({ saves: 0, savePercentage: null, shootingPercentage: null });
      const bare = game("b", "REGULAR_SEASON", 3, 2, [], { protocol: null });
      expect(
        teamShotMetrics(aggregateStatistics([opener, bare], "REGULAR_SEASON").teams.get("H")!),
      ).toBeNull();
      const impossible = game("i", "REGULAR_SEASON", 6, 0, [], {
        protocol: {
          homeShots: 5,
          awayShots: 9,
          participantsVerified: false,
          participants: [],
          events: [],
        },
      });
      expect(
        teamShotMetrics(aggregateStatistics([impossible], "REGULAR_SEASON").teams.get("H")!),
      ).toBeNull();
    });
  });
});
