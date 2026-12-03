import type { Metadata } from "next";
import type { ReactNode } from "react";
import { serverT } from "@/lib/i18n/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { getPlayerById } from "@/lib/server/services/player.service";
import { getCurrentSeasonSchedule } from "@/lib/server/services/schedule.service";
import { getGoalieSeasonStats, getSkaterSeasonStats } from "@/lib/player-stats";
import {
  formatCount,
  formatGamesPlayed,
  formatGoalsAgainstAverage,
  formatSavePercentage,
} from "@/lib/stat-format";
import { PlayerPortrait } from "@/components/league/player-portrait";
import { ReserveBadge } from "@/components/league/reserve-badge";
import { StatTile } from "@/components/league/stat-tile";
import { SectionHeader } from "@/components/league/section-header";
import { EmptyState } from "@/components/league/empty-state";
import { GameDate } from "@/components/league/game-date";
import { RosterMaintenance } from "@/components/league/roster-maintenance";
import { T } from "@/components/ui/t";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import { positionGroup } from "@/lib/roster";
import { portraitTeam } from "@/lib/portrait-team";

// Roster data is read live on every request (no Data Cache, no prerender): a published roster
// change, an archival or a maintenance switch shows on the next request. See player.service.ts.
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const result = await getPlayerById(id);
  // Missing, archived and maintenance responses are never indexable (the framework streams the
  // not-found UI with HTTP 200 — see the runbook's release checks).
  if (!result.available)
    return { title: serverT("roster.maintenanceTitle"), robots: { index: false, follow: false } };
  if (!result.data)
    return { title: serverT("notFound.title"), robots: { index: false, follow: false } };
  return { title: result.data.fullName };
}

/**
 * Public player profile. Renders only persisted, verified data: confirmed jersey number,
 * position (or "not confirmed"), official line and handedness when known. No age, birth date,
 * birth year, age category or citizenship — public age publication is disabled for this release
 * (AZHL-001-R1). Height and weight appear only when publication consent is recorded (AZHL-003:
 * the service reads them through the consent-gated view). Season statistics come from published
 * official match protocols (regular season).
 */
export default async function PlayerProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getPlayerById(id);
  if (!result.available)
    return (
      <div className="mx-auto max-w-7xl px-6 py-16">
        <RosterMaintenance />
      </div>
    );
  const player = result.data;
  if (!player) notFound();

  const schedule = await getCurrentSeasonSchedule();

  const isGoalie = positionGroup(player.position) === "goaltenders";
  const skaterStats = isGoalie ? null : getSkaterSeasonStats(player);
  const goalieStats = isGoalie ? getGoalieSeasonStats(player) : null;
  const posKey = positionTranslationKey(player.position);
  const measurements = player.measurements;
  const hasPublishedDetails =
    player.shoots !== null ||
    (measurements !== null && (measurements.heightCm !== null || measurements.weightKg !== null));

  const recentTeamGames = schedule
    .filter(
      (g) =>
        (g.homeTeam.id === player.teamId || g.awayTeam.id === player.teamId) &&
        g.status === "FINAL",
    )
    .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime())
    .slice(0, 4);

  return (
    <div className="mx-auto max-w-7xl px-6 py-16">
      <div className="mb-14 grid grid-cols-1 gap-8 sm:grid-cols-[220px_1fr]">
        {/* Official 800×1000 portrait at its native 4:5 ratio — the page's largest image. */}
        <PlayerPortrait
          src={player.portraitUrl}
          name={player.fullName}
          team={portraitTeam(player.team)}
          ratio="aspect-[4/5]"
          sizes="220px"
          iconClassName="h-16 w-16"
          className="border-border-subtle w-full max-w-[220px] border"
          priority
          showCrest
        />
        <div className="flex flex-col justify-end gap-3">
          <div className="flex items-center gap-2">
            <Link
              href={`/teams/${player.team.slug}`}
              className="text-accent hover:text-accent-hover w-fit text-xs font-semibold uppercase tracking-wide"
            >
              {player.team.name}
            </Link>
            {player.rosterStatus === "RESERVE" && <ReserveBadge />}
          </div>

          <h1 className="font-display text-foreground-primary text-5xl font-bold uppercase leading-none">
            {player.fullName}
          </h1>

          <p className="text-foreground-secondary text-sm font-medium uppercase tracking-wide">
            {player.jerseyNumber !== null && <>#{player.jerseyNumber} &middot; </>}
            <T k={posKey} />
          </p>

          <dl className="border-border-subtle mt-3 grid grid-cols-2 gap-3 border-t pt-4 sm:grid-cols-4 sm:gap-4">
            <BioItem labelKey="playerDetail.bioPosition">
              <T k={posKey} />
            </BioItem>
            {!isGoalie && (
              <BioItem labelKey="playerDetail.bioLine">
                {player.line !== null ? (
                  <T k="playerDetail.lineValue" vars={{ line: player.line }} />
                ) : (
                  <T k="playerDetail.lineUnassigned" />
                )}
              </BioItem>
            )}
            {player.shoots !== null && (
              <BioItem labelKey="playerDetail.bioShoots">
                <T
                  k={player.shoots === "L" ? "playerDetail.shootsLeft" : "playerDetail.shootsRight"}
                />
              </BioItem>
            )}
            {measurements?.heightCm != null && (
              <BioItem labelKey="playerDetail.height">
                <T k="playerDetail.heightValue" vars={{ value: measurements.heightCm }} />
              </BioItem>
            )}
            {measurements?.weightKg != null && (
              <BioItem labelKey="playerDetail.weight">
                <T k="playerDetail.weightValue" vars={{ value: measurements.weightKg }} />
              </BioItem>
            )}
          </dl>
          {!hasPublishedDetails && (
            <T
              k="playerDetail.infoUnavailable"
              as="p"
              className="text-foreground-tertiary text-xs"
            />
          )}
        </div>
      </div>

      <div className="flex flex-col gap-14">
        {/* Season stats — regular season, from published official protocols (lib/player-stats.ts) */}
        <section>
          <SectionHeader titleKey="playerDetail.seasonStatistics" />
          {goalieStats ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <StatTile labelKey="standings.colGP" value={goalieStats.gamesPlayed} />
              <StatTile
                labelKey="playerDetail.wins"
                value={formatCount(goalieStats.wins, goalieStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.losses"
                value={formatCount(goalieStats.losses, goalieStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.goalsAgainstAverage"
                value={formatGoalsAgainstAverage(
                  goalieStats.goalsAgainstAverage,
                  goalieStats.gamesPlayed,
                )}
              />
              <StatTile
                labelKey="playerDetail.savePercentage"
                value={formatSavePercentage(goalieStats.savePercentage, goalieStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.shutouts"
                value={formatCount(goalieStats.shutouts, goalieStats.gamesPlayed)}
              />
            </div>
          ) : skaterStats ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <StatTile
                labelKey="standings.colGP"
                value={formatGamesPlayed(skaterStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.goals"
                value={formatCount(skaterStats.goals, skaterStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.assists"
                value={formatCount(skaterStats.assists, skaterStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.points"
                value={formatCount(skaterStats.points, skaterStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.penaltyMinutes"
                value={formatCount(skaterStats.penaltyMinutes, skaterStats.gamesPlayed)}
              />
              <StatTile
                labelKey="playerDetail.powerPlayGoals"
                value={formatCount(skaterStats.powerPlayGoals, skaterStats.gamesPlayed)}
              />
            </div>
          ) : (
            <EmptyState textKey="playerDetail.statsUnavailable" />
          )}
          {skaterStats && !goalieStats && (
            <T
              k="playerDetail.statsSourceNote"
              as="p"
              className="text-foreground-tertiary mt-3 text-xs"
            />
          )}
        </section>

        {/* Career stats */}
        <section>
          <SectionHeader titleKey="playerDetail.careerStatistics" />
          <EmptyState textKey="playerDetail.noPriorSeasons" />
        </section>

        {/* Achievements */}
        <section>
          <SectionHeader titleKey="playerDetail.achievements" />
          <EmptyState textKey="playerDetail.noAchievements" />
        </section>

        {/* The team's recent results — explicitly not the player's own appearances, which aren't tracked yet */}
        <section>
          <SectionHeader titleKey="playerDetail.recentTeamGames" />
          <T
            k="playerDetail.recentTeamGamesNote"
            as="p"
            className="text-foreground-tertiary -mt-2 mb-4 text-xs"
          />
          {recentTeamGames.length > 0 ? (
            <div className="border-border-subtle w-full overflow-x-auto border">
              <table className="w-full border-collapse text-sm">
                <thead className="bg-surface-overlay text-foreground-secondary">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide">
                      <T k="playerDetail.colDate" />
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide">
                      <T k="playerDetail.colOpponent" />
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide">
                      <T k="playerDetail.colResult" />
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-border-subtle divide-y">
                  {recentTeamGames.map((game) => {
                    const isHome = game.homeTeam.id === player.teamId;
                    const opponent = isHome ? game.awayTeam : game.homeTeam;
                    const teamScore = (isHome ? game.homeScore : game.awayScore) ?? 0;
                    const opponentScore = (isHome ? game.awayScore : game.homeScore) ?? 0;
                    const won = teamScore > opponentScore;
                    return (
                      <tr key={game.id}>
                        <td className="text-foreground-secondary px-4 py-3">
                          <GameDate iso={game.startTime} />
                        </td>
                        <td className="text-foreground-primary px-4 py-3 font-medium">
                          <T
                            k={isHome ? "playerDetail.vsHome" : "playerDetail.vsAway"}
                            vars={{ team: opponent.name }}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={
                              won
                                ? "text-foreground-primary font-semibold"
                                : "text-foreground-secondary"
                            }
                          >
                            <T k={won ? "playerDetail.resultWin" : "playerDetail.resultLoss"} />
                          </span>{" "}
                          {teamScore} – {opponentScore}
                          {game.decidedBy === "SHOOTOUT" && (
                            <>
                              {" "}
                              <T k="game.shootoutAbbr" />
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState textKey="playerDetail.noGamesPlayed" />
          )}
        </section>
      </div>
    </div>
  );
}

function BioItem({ labelKey, children }: { labelKey: TranslationKey; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-foreground-secondary text-[11px] font-medium uppercase tracking-wider">
        <T k={labelKey} />
      </dt>
      <dd className="font-display text-foreground-primary text-base font-semibold">{children}</dd>
    </div>
  );
}
