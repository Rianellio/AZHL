"use client";

import type { StandingDTO } from "@azhl/types";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { TeamLogo } from "./team-logo";
import { useTranslation } from "@/lib/i18n/use-translation";

/** Compact, non-interactive standings snapshot for Home — the full sortable table lives at /standings. */
export function StandingsWidget({ standings }: { standings: StandingDTO[] }) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell>{t("standings.colTeam")}</TableHeaderCell>
          <TableHeaderCell>{t("standings.colGP")}</TableHeaderCell>
          <TableHeaderCell>{t("standings.colW")}</TableHeaderCell>
          <TableHeaderCell>{t("standings.colSOW")}</TableHeaderCell>
          <TableHeaderCell>{t("standings.colSOL")}</TableHeaderCell>
          <TableHeaderCell>{t("standings.colL")}</TableHeaderCell>
          <TableHeaderCell>{t("standings.colPTS")}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {standings.map((standing) => (
          <TableRow key={standing.team.id}>
            <TableCell>
              <div className="text-foreground-primary flex items-center gap-2 font-medium">
                <span className="text-foreground-tertiary w-4 text-xs">{standing.rank}</span>
                <TeamLogo teamSlug={standing.team.slug} teamName={standing.team.name} size={24} />
                <span className="uppercase">{standing.team.name}</span>
              </div>
            </TableCell>
            <TableCell>{standing.gamesPlayed}</TableCell>
            <TableCell>{standing.wins}</TableCell>
            <TableCell>{standing.shootoutWins}</TableCell>
            <TableCell>{standing.shootoutLosses}</TableCell>
            <TableCell>{standing.losses}</TableCell>
            <TableCell className="text-foreground-primary font-semibold">
              {standing.points}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
