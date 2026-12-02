import { describe, expect, it } from "vitest";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { isSafePortraitPath } from "@azhl/utils";
import { DICTIONARIES } from "./i18n/dictionaries";
import { getGoalieSeasonStats, getSkaterSeasonStats } from "./player-stats";
import { topGoaliesBy, topSkatersBy } from "./stat-leaders";

const team = {
  id: "t",
  name: "Fictional Team",
  slug: "fictional",
  abbreviation: "FIC",
  colors: { primary: "#000", secondary: "#fff", accent: "#f00" },
  logoUrl: null,
};
const skater: PlayerWithTeamDTO = {
  id: "p1",
  fullName: "Fictional Skater",
  teamId: "t",
  jerseyNumber: null,
  position: "C",
  line: 1,
  rosterStatus: "ACTIVE",
  shoots: "L",
  portraitUrl: null,
  avatarUrl: null,
  team,
  seasonStats: null,
};
const goalie: PlayerWithTeamDTO = { ...skater, id: "p2", position: "G", line: null };

/** AZHL-001-16 — leaderboards are empty because player statistics aren't tracked, not because
 * the season hasn't started (it has: the league already has FINAL matches). */
describe("player leaderboards without verified statistics", () => {
  // A league state with a completed match: standings/results exist, player statistics don't.
  const finalGame = { status: "FINAL" as const, homeScore: 4, awayScore: 2 };

  it("ranks nobody even when a match is FINAL", () => {
    expect(finalGame.status).toBe("FINAL");
    expect(getSkaterSeasonStats(skater)).toBeNull();
    expect(getGoalieSeasonStats(goalie)).toBeNull();
    for (const stat of ["points", "goals", "assists"] as const)
      expect(topSkatersBy([skater], stat, 3)).toEqual([]);
    expect(topGoaliesBy([goalie], "savePercentage", 3)).toEqual([]);
  });

  it.each(Object.entries(DICTIONARIES))(
    "%s copy says statistics are unavailable, never that the season hasn't started",
    (_locale, dictionary) => {
      for (const key of [
        "stats.emptyGoals",
        "stats.emptyAssists",
        "stats.emptyPoints",
        "stats.emptyGoalies",
      ] as const) {
        const text = dictionary[key];
        expect(text).toMatch(
          /verified player statistics|təsdiqlənmiş oyunçu statistikası|проверенная статистика игроков/,
        );
        expect(text).not.toMatch(/season hasn't started|mövsüm başlamayıb|сезон ещё не начался/);
      }
      expect(dictionary).not.toHaveProperty("playerDetail.bioAge");
      expect(dictionary["roster.maintenance"]).toBeTruthy();
    },
  );
});

/** AZHL-001-12 — the renderer accepts exactly what the players_portrait_path_chk accepts. */
describe("isSafePortraitPath", () => {
  it.each([
    "//evil.example/face.jpg",
    "https://evil.example/face.jpg",
    "/players/../secret",
    "/players/./a.webp",
    "/players\\a.webp",
    "/players//a.webp",
    "/.hidden",
    "players/a.webp",
    "/players/a.webp?x=1",
    "/",
    "",
  ])("rejects %s", (value) => {
    expect(isSafePortraitPath(value)).toBe(false);
  });

  it("accepts a site-relative asset path and rejects null", () => {
    expect(isSafePortraitPath("/players/azhl-p0001.webp")).toBe(true);
    expect(isSafePortraitPath(null)).toBe(false);
  });
});
