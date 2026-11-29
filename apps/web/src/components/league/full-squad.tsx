"use client";

import Link from "next/link";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { getGoalieSeasonStats, getSkaterSeasonStats } from "@/lib/player-stats";
import { formatCount, formatGoalsAgainstAverage, formatSavePercentage } from "@/lib/stat-format";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { ReserveBadge } from "@/components/league/reserve-badge";
import {
  compareRosterOrder,
  permanentGoaltenders,
  positionGroup,
  type PositionGroup,
} from "@/lib/roster";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";

const GROUPS: { group: PositionGroup; titleKey: TranslationKey }[] = [
  { group: "goaltenders", titleKey: "fullSquad.goalkeepers" },
  { group: "defense", titleKey: "fullSquad.defensemen" },
  { group: "forwards", titleKey: "fullSquad.forwards" },
  { group: "unknown", titleKey: "fullSquad.unknownPosition" },
];

const UNAVAILABLE = "—";

/**
 * Roster tables grouped by position (G / D,LD,RD / F,LW,C,RW / not confirmed) — every player
 * appears in exactly one group, none are dropped. Reserves keep their real position and carry a
 * badge. Only confirmed jersey numbers are shown. Stat cells show "—" (not available) until a
 * statistics subsystem exists — see lib/player-stats.ts.
 */
export function FullSquad({ players }: { players: PlayerWithTeamDTO[] }) {
  const { t } = useTranslation();
  const hasPermanentGoalie = permanentGoaltenders(players).length > 0;

  return (
    <div className="flex flex-col gap-10">
      {GROUPS.map(({ group, titleKey }) => {
        const groupPlayers = players
          .filter((p) => positionGroup(p.position) === group)
          .sort(compareRosterOrder);
        const isGoalieGroup = group === "goaltenders";

        if (groupPlayers.length === 0) {
          if (!isGoalieGroup || hasPermanentGoalie) return null;
          return (
            <div key={group}>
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
          <div key={group}>
            <h3 className="font-display text-foreground-secondary mb-3 text-sm font-bold uppercase tracking-wide">
              {t(titleKey)}
            </h3>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t("fullSquad.colNum")}</TableHeaderCell>
                  <TableHeaderCell>{t("fullSquad.colPlayer")}</TableHeaderCell>
                  <TableHeaderCell>{t("fullSquad.colPos")}</TableHeaderCell>
                  {!isGoalieGroup && <TableHeaderCell>{t("fullSquad.colLine")}</TableHeaderCell>}
                  <TableHeaderCell>{t("standings.colGP")}</TableHeaderCell>
                  {isGoalieGroup ? (
                    <>
                      <TableHeaderCell>{t("standings.colW")}</TableHeaderCell>
                      <TableHeaderCell>{t("standings.colL")}</TableHeaderCell>
                      <TableHeaderCell>{t("playerDetail.colGaa")}</TableHeaderCell>
                      <TableHeaderCell>{t("playerDetail.colSvPct")}</TableHeaderCell>
                      <TableHeaderCell>{t("playerDetail.colSo")}</TableHeaderCell>
                    </>
                  ) : (
                    <>
                      <TableHeaderCell>{t("playerDetail.colG")}</TableHeaderCell>
                      <TableHeaderCell>{t("playerDetail.colA")}</TableHeaderCell>
                      <TableHeaderCell>{t("playerDetail.colPts")}</TableHeaderCell>
                      <TableHeaderCell>{t("playerDetail.colPim")}</TableHeaderCell>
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
                      <span className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/players/${player.id}`}
                          className="text-foreground-primary hover:text-accent font-medium"
                        >
                          {player.fullName}
                        </Link>
                        {player.rosterStatus === "RESERVE" && <ReserveBadge />}
                      </span>
                    </TableCell>
                    <TableCell>{t(positionTranslationKey(player.position))}</TableCell>
                    {!isGoalieGroup && <TableCell>{player.line ?? UNAVAILABLE}</TableCell>}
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
      <TableCell>{gp}</TableCell>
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
