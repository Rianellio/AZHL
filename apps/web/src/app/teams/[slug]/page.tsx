import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import { notFound } from "next/navigation";
import { getTeamBySlug } from "@/lib/server/services/team.service";
import { getPlayersByTeamId } from "@/lib/server/services/player.service";
import { getCurrentSeasonStandings } from "@/lib/server/services/standings.service";
import { SectionHeader } from "@/components/league/section-header";
import { StatTile } from "@/components/league/stat-tile";
import { RinkRoster } from "@/components/league/rink-roster";
import { FullSquad } from "@/components/league/full-squad";
import { TeamLogo } from "@/components/league/team-logo";
import { EmptyState } from "@/components/league/empty-state";
import { StatLeaderboardCard } from "@/components/league/stat-leaderboard-card";
import { topGoaliesBy, topSkatersBy } from "@/lib/stat-leaders";
import { getCurrentSeasonTeamStats } from "@/lib/server/services/statistics.service";
import { teamShotMetrics } from "@azhl/database";
import { formatPlusMinus } from "@azhl/utils";
import { formatPercentage } from "@/lib/stat-format";
import { positionGroup } from "@/lib/roster";
import { rosterSectionState } from "@/lib/lineup";
import { RosterMaintenance } from "@/components/league/roster-maintenance";

// Roster data is read live on every request (no Data Cache, no prerender): a published roster
// change, an archival or a maintenance switch shows on the next request. See player.service.ts.
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const team = await getTeamBySlug(slug);
  return { title: team ? team.name : serverT("notFound.title") };
}

/** Deliberately minimal — logo, name, rink, squad, stats only. See .claude/roadmap.md for when club info/history returns with real data. */
export default async function TeamDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const team = await getTeamBySlug(slug);
  if (!team) notFound();

  const [roster, standings, teamStats] = await Promise.all([
    getPlayersByTeamId(team.id),
    getCurrentSeasonStandings(),
    getCurrentSeasonTeamStats(),
  ]);
  // Shots / PIM only when every regular-season game of the scope records them (AZHL-003).
  const totals = teamStats?.get(team.id) ?? null;
  // Team figures only (shots are shots on goal) — never attributed to a goaltender.
  const shots = totals ? teamShotMetrics(totals) : null;
  const players = roster.available ? roster.data : [];
  const rosterState = rosterSectionState(roster);

  const standing = standings.find((s) => s.team.id === team.id);
  const skaters = players.filter((player) => positionGroup(player.position) !== "goaltenders");
  const goalies = players.filter((player) => positionGroup(player.position) === "goaltenders");

  return (
    <div className="flex flex-col">
      {/* Hero — identity only: logo + name */}
      <section className="border-border-subtle bg-surface-base relative border-b">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-center gap-6 px-6 py-16 text-center">
          <TeamLogo teamSlug={team.slug} teamName={team.name} size={160} />
          <h1 className="font-display text-foreground-primary text-5xl font-bold uppercase tracking-wide">
            {team.name}
          </h1>
        </div>
      </section>

      <div className="mx-auto flex w-full max-w-7xl flex-col gap-14 px-6 py-14">
        {/* Official lines on the rink — persisted line data only, see RinkRoster / lib/lineup.ts */}
        <section>
          <SectionHeader titleKey="teamDetail.lineup" />
          {rosterState === "maintenance" ? (
            <RosterMaintenance />
          ) : rosterState === "ready" ? (
            <RinkRoster players={players} accent={team.colors.accent} />
          ) : (
            <EmptyState textKey="teamDetail.rosterNotAnnounced" />
          )}
        </section>

        {/* Team leaders — same nonzero-only rule as /stats, from published protocols only */}
        <section>
          <SectionHeader titleKey="teamDetail.teamLeaders" />
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            <StatLeaderboardCard
              titleKey="stats.points"
              abbreviationKey="playerDetail.colPts"
              entries={topSkatersBy(skaters, "points", 3)}
              emptyMessageKey="stats.emptyPoints"
            />
            <StatLeaderboardCard
              titleKey="stats.goals"
              abbreviationKey="playerDetail.colG"
              entries={topSkatersBy(skaters, "goals", 3)}
              emptyMessageKey="stats.emptyGoals"
            />
            <StatLeaderboardCard
              titleKey="stats.assists"
              abbreviationKey="playerDetail.colA"
              entries={topSkatersBy(skaters, "assists", 3)}
              emptyMessageKey="stats.emptyAssists"
            />
            <StatLeaderboardCard
              titleKey="stats.goalies"
              abbreviationKey="playerDetail.colSvPct"
              entries={topGoaliesBy(goalies, "savePercentage", 3)}
              emptyMessageKey="stats.emptyGoalies"
            />
          </div>
        </section>

        {/* Full squad, grouped by position */}
        <section>
          <SectionHeader titleKey="teamDetail.fullSquad" />
          {rosterState === "maintenance" ? (
            <RosterMaintenance />
          ) : rosterState === "ready" ? (
            <FullSquad players={players} />
          ) : (
            <EmptyState textKey="teamDetail.rosterNotAnnounced" />
          )}
        </section>

        {/* Season statistics */}
        <section>
          <SectionHeader
            titleKey="teamDetail.teamStatistics"
            action={{ labelKey: "teamDetail.fullStandings", href: "/standings" }}
          />
          {standing ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
              <StatTile labelKey="teamDetail.rank" value={standing.rank} />
              <StatTile labelKey="standings.colGP" value={standing.gamesPlayed} />
              <StatTile labelKey="standings.colW" value={standing.wins} />
              <StatTile labelKey="standings.colSOW" value={standing.shootoutWins} />
              <StatTile labelKey="standings.colSOL" value={standing.shootoutLosses} />
              <StatTile labelKey="standings.colL" value={standing.losses} />
              <StatTile labelKey="standings.colPTS" value={standing.points} />
              <StatTile
                labelKey="teamDetail.gfga"
                value={`${standing.goalsFor} / ${standing.goalsAgainst}`}
              />
              {shots && (
                <>
                  <StatTile
                    labelKey="teamDetail.shots"
                    value={`${shots.shotsOnGoal} / ${shots.shotsAgainst}`}
                  />
                  <StatTile labelKey="teamDetail.saves" value={shots.saves} />
                  <StatTile
                    labelKey="teamDetail.savePct"
                    value={formatPercentage(shots.savePercentage)}
                  />
                  <StatTile
                    labelKey="teamDetail.shootingPct"
                    value={formatPercentage(shots.shootingPercentage)}
                  />
                  <StatTile
                    labelKey="teamDetail.shotDiff"
                    value={formatPlusMinus(shots.shotDifferential)}
                  />
                </>
              )}
              {totals?.penaltyMinutes != null && (
                <StatTile labelKey="teamDetail.penaltyMinutes" value={totals.penaltyMinutes} />
              )}
            </div>
          ) : (
            <EmptyState textKey="teamDetail.standingsWillAppear" />
          )}
        </section>
      </div>
    </div>
  );
}
