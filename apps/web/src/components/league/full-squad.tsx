"use client";

import Link from "next/link";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { getGoalieSeasonStats, getSkaterSeasonStats } from "@/lib/player-stats";
import {
  formatCount,
  formatGamesPlayed,
  formatGoalsAgainstAverage,
  formatSavePercentage,
} from "@/lib/stat-format";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { ReserveBadge } from "@/components/league/reserve-badge";
import { PlayerPortrait } from "@/components/league/player-portrait";
import { portraitTeam } from "@/lib/portrait-team";
import { permanentGoaltenders } from "@/lib/roster";
import { playerHref, squadSections, type SquadSection } from "@/lib/lineup";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";

const SECTION_TITLE: Record<SquadSection, TranslationKey> = {
  forwards: "fullSquad.forwards",
  defense: "fullSquad.defensemen",
  goaltenders: "fullSquad.goalkeepers",
  reserves: "fullSquad.reserves",
  awaiting: "fullSquad.awaitingPosition",
};

const UNAVAILABLE = "—";
/** Goalie tables have no Line column (w-36) but one more stat column than skater tables (5 × w-16):
 * their six stat columns share that same 29rem, so every section's columns line up. */
const GOALIE_STAT = "lg:w-[calc(29rem/6)]";

/**
 * Roster tables by section (lib/lineup.ts squadSections): forwards, defencemen, goalkeepers, the
 * league's designated reserves, and active players still awaiting a confirmed position (never
 * reclassified as reserves). Every player appears in exactly one section, none are dropped; a
 * reserve's position is still shown. A missing line reads "not assigned", never a guess. Only
 * confirmed jersey numbers are shown. Stat cells show "—" (not available) until a statistics
 * subsystem exists — see lib/player-stats.ts.
 */
export function FullSquad({ players }: { players: PlayerWithTeamDTO[] }) {
  const { t } = useTranslation();
  const hasPermanentGoalie = permanentGoaltenders(players).length > 0;

  return (
    <div className="flex flex-col gap-10">
      {squadSections(players).map(({ section, players: groupPlayers }) => {
        const titleKey = SECTION_TITLE[section];
        const isGoalieGroup = section === "goaltenders";

        if (groupPlayers.length === 0) {
          if (!isGoalieGroup || hasPermanentGoalie) return null;
          return (
            <div key={section}>
              <h3 className="font-display text-foreground-secondary mb-3 text-sm font-bold uppercase tracking-wide">
                {t(titleKey)}
              </h3>
              <p className="border-border-subtle bg-surface-raised text-foreground-secondary border p-4 text-sm leading-relaxed">
                {t("teamDetail.noPermanentGoalie")}
              </p>
            </div>
          );
        }

        return (
          <div key={section}>
            <h3 className="font-display text-foreground-secondary mb-3 text-sm font-bold uppercase tracking-wide">
              {t(titleKey)}
            </h3>
            {/* On wide screens every section uses the same fixed column widths, so #, player and
                position line up; narrower screens keep the natural (scrollable) table layout. */}
            <Table className="lg:table-fixed">
              <TableHead>
                <TableRow>
                  <TableHeaderCell className="lg:w-16">{t("fullSquad.colNum")}</TableHeaderCell>
                  <TableHeaderCell>{t("fullSquad.colPlayer")}</TableHeaderCell>
                  <TableHeaderCell className="lg:w-48">{t("fullSquad.colPos")}</TableHeaderCell>
                  {!isGoalieGroup && (
                    <TableHeaderCell className="lg:w-36">{t("fullSquad.colLine")}</TableHeaderCell>
                  )}
                  <TableHeaderCell className={isGoalieGroup ? GOALIE_STAT : "lg:w-16"}>
                    {t("standings.colGP")}
                  </TableHeaderCell>
                  {isGoalieGroup ? (
                    <>
                      <TableHeaderCell className={GOALIE_STAT}>
                        {t("standings.colW")}
                      </TableHeaderCell>
                      <TableHeaderCell className={GOALIE_STAT}>
                        {t("standings.colL")}
                      </TableHeaderCell>
                      <TableHeaderCell className={GOALIE_STAT}>
                        {t("playerDetail.colGaa")}
                      </TableHeaderCell>
                      <TableHeaderCell className={GOALIE_STAT}>
                        {t("playerDetail.colSvPct")}
                      </TableHeaderCell>
                      <TableHeaderCell className={GOALIE_STAT}>
                        {t("playerDetail.colSo")}
                      </TableHeaderCell>
                    </>
                  ) : (
                    <>
                      <TableHeaderCell className="lg:w-16">
                        {t("playerDetail.colG")}
                      </TableHeaderCell>
                      <TableHeaderCell className="lg:w-16">
                        {t("playerDetail.colA")}
                      </TableHeaderCell>
                      <TableHeaderCell className="lg:w-16">
                        {t("playerDetail.colPts")}
                      </TableHeaderCell>
                      <TableHeaderCell className="lg:w-16">
                        {t("playerDetail.colPim")}
                      </TableHeaderCell>
                    </>
                  )}
                </TableRow>
              </TableHead>
              <TableBody>
                {groupPlayers.map((player) => (
                  <TableRow key={player.id}>
                    <TableCell className="font-display text-foreground-primary font-semibold">
                      {player.jerseyNumber ?? UNAVAILABLE}
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-3">
                        {/* Compact 256×256 avatar; the adjacent name link labels it. */}
                        <PlayerPortrait
                          src={player.avatarUrl}
                          name={player.fullName}
                          team={portraitTeam(player.team)}
                          ratio="aspect-square"
                          sizes="32px"
                          iconClassName="h-4 w-4"
                          className="h-8 w-8 shrink-0 rounded-full"
                          decorative
                        />
                        <span className="flex flex-wrap items-center gap-2">
                          <Link
                            href={playerHref(player)}
                            className="text-foreground-primary hover:text-accent font-medium"
                          >
                            {player.fullName}
                          </Link>
                          {player.rosterStatus === "RESERVE" && <ReserveBadge />}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {t(positionTranslationKey(player.position))}
                    </TableCell>
                    {!isGoalieGroup && (
                      <TableCell
                        className={
                          player.line === null
                            ? "text-foreground-tertiary whitespace-normal"
                            : undefined
                        }
                      >
                        {player.line ?? t("teamDetail.notAssigned")}
                      </TableCell>
                    )}
                    {isGoalieGroup ? (
                      <GoalieCells player={player} />
                    ) : (
                      <SkaterCells player={player} />
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        );
      })}
      <p className="text-foreground-tertiary text-xs">{t("fullSquad.statsNote")}</p>
    </div>
  );
}

function SkaterCells({ player }: { player: PlayerWithTeamDTO }) {
  const stats = getSkaterSeasonStats(player);
  if (!stats) return <UnavailableCells count={5} />;
  const gp = stats.gamesPlayed;
  return (
    <>
      <TableCell>{formatGamesPlayed(gp)}</TableCell>
      <TableCell>{formatCount(stats.goals, gp)}</TableCell>
      <TableCell>{formatCount(stats.assists, gp)}</TableCell>
      <TableCell className="text-foreground-primary font-semibold">
        {formatCount(stats.points, gp)}
      </TableCell>
      <TableCell>{formatCount(stats.penaltyMinutes, gp)}</TableCell>
    </>
  );
}

function GoalieCells({ player }: { player: PlayerWithTeamDTO }) {
  const stats = getGoalieSeasonStats(player);
  if (!stats) return <UnavailableCells count={6} />;
  const gp = stats.gamesPlayed;
  return (
    <>
      <TableCell>{gp}</TableCell>
      <TableCell>{formatCount(stats.wins, gp)}</TableCell>
      <TableCell>{formatCount(stats.losses, gp)}</TableCell>
      <TableCell>{formatGoalsAgainstAverage(stats.goalsAgainstAverage, gp)}</TableCell>
      <TableCell className="text-foreground-primary font-semibold">
        {formatSavePercentage(stats.savePercentage, gp)}
      </TableCell>
      <TableCell>{formatCount(stats.shutouts, gp)}</TableCell>
    </>
  );
}

function UnavailableCells({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <TableCell key={i} className="text-foreground-tertiary">
          {UNAVAILABLE}
        </TableCell>
      ))}
    </>
  );
}
