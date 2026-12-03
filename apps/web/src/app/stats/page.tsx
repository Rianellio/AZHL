import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import type { StandingDTO } from "@azhl/types";
import { getAllPlayers } from "@/lib/server/services/player.service";
import { getCurrentSeasonStandings } from "@/lib/server/services/standings.service";
import { topGoaliesBy, topSkatersBy } from "@/lib/stat-leaders";
import { positionGroup } from "@/lib/roster";
import { SectionHeader } from "@/components/league/section-header";
import {
  StatLeaderboardCard,
  type LeaderboardEntry,
} from "@/components/league/stat-leaderboard-card";
import { T } from "@/components/ui/t";
import { EmptyState } from "@/components/league/empty-state";
import { TeamShootingTable, type TeamShootingRow } from "@/components/league/team-shooting-table";
import { getCurrentSeasonTeamStats } from "@/lib/server/services/statistics.service";
import { teamShotMetrics } from "@azhl/database";

// Roster data is read live on every request (no Data Cache, no prerender): a published roster
// change, an archival or a maintenance switch shows on the next request. See player.service.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: serverT("meta.stats"),
};

function topTeamsBy(
  standings: StandingDTO[],
  statKey: "goalsFor" | "goalsAgainst",
  limit = 4,
): LeaderboardEntry[] {
  return standings
    .filter((standing) => standing[statKey] > 0)
    .sort((a, b) => b[statKey] - a[statKey])
    .slice(0, limit)
    .map((standing) => ({
      id: standing.team.id,
      teamSlug: standing.team.slug,
      teamName: standing.team.name,
      primary: standing.team.name,
      value: String(standing[statKey]),
    }));
}

export default async function StatsPage() {
  const [roster, standings, teamStats] = await Promise.all([
    getAllPlayers(),
    getCurrentSeasonStandings(),
    getCurrentSeasonTeamStats(),
  ]);
  // Team shots and saves: weighted regular-season totals, only for teams that have played and
  // only when every game in scope records shots (AZHL-003 engine; never per-goaltender).
  const shootingRows: TeamShootingRow[] = standings
    .flatMap((standing) => {
      const line = teamStats?.get(standing.team.id);
      const metrics = line ? teamShotMetrics(line) : null;
      return line && metrics
        ? [{ team: standing.team, gamesPlayed: line.gamesPlayed, metrics }]
        : [];
    })
    .sort((a, b) => b.metrics.shotDifferential - a.metrics.shotDifferential);
  // Maintenance or not, no verified player statistics exist yet, so player leaderboards are empty.
  const players = roster.available ? roster.data : [];
  // Unknown positions count as skaters for leaderboards; they're never treated as goaltenders.
  const skaters = players.filter((player) => positionGroup(player.position) !== "goaltenders");
  const goalies = players.filter((player) => positionGroup(player.position) === "goaltenders");

  return (
    <div className="mx-auto max-w-6xl px-6 py-16">
      <T
        k="stats.title"
        as="h1"
        className="font-display text-foreground-primary mb-2 text-4xl font-bold"
      />
      <T k="stats.subtitle" as="p" className="text-foreground-secondary mb-12" />

      <section className="mb-14">
        <SectionHeader titleKey="stats.players" />
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <StatLeaderboardCard
            titleKey="stats.goals"
            abbreviationKey="playerDetail.colG"
            entries={topSkatersBy(skaters, "goals")}
            emptyMessageKey="stats.emptyGoals"
          />
          <StatLeaderboardCard
            titleKey="stats.assists"
            abbreviationKey="playerDetail.colA"
            entries={topSkatersBy(skaters, "assists")}
            emptyMessageKey="stats.emptyAssists"
          />
          <StatLeaderboardCard
            titleKey="stats.points"
            abbreviationKey="playerDetail.colPts"
            entries={topSkatersBy(skaters, "points")}
            emptyMessageKey="stats.emptyPoints"
          />
          <StatLeaderboardCard
            titleKey="stats.goalies"
            abbreviationKey="standings.colW"
            entries={topGoaliesBy(goalies, "wins")}
            emptyMessageKey="stats.emptyGoalies"
          />
        </div>
      </section>

      <section>
        <SectionHeader titleKey="stats.teams" />
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <StatLeaderboardCard
            titleKey="stats.goalsFor"
            abbreviationKey="standings.colGF"
            entries={topTeamsBy(standings, "goalsFor")}
            emptyMessageKey="stats.emptyGoalsFor"
          />
          <StatLeaderboardCard
            titleKey="stats.goalsAgainst"
            abbreviationKey="standings.colGA"
            entries={topTeamsBy(standings, "goalsAgainst")}
            emptyMessageKey="stats.emptyGoalsAgainst"
          />
          <StatLeaderboardCard
            titleKey="stats.powerPlay"
            abbreviationKey="stats.abbrPP"
            entries={[]}
            emptyMessageKey="stats.emptyPowerPlay"
          />
          <StatLeaderboardCard
            titleKey="stats.penaltyKill"
            abbreviationKey="stats.abbrPK"
            entries={[]}
            emptyMessageKey="stats.emptyPenaltyKill"
          />
        </div>
      </section>

      <section className="mt-14">
        <SectionHeader titleKey="stats.teamShooting" />
        {shootingRows.length > 0 ? (
          <TeamShootingTable rows={shootingRows} />
        ) : (
          <EmptyState textKey="stats.emptyTeamShooting" />
        )}
      </section>
    </div>
  );
}
