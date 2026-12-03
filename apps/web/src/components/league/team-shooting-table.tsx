"use client";

import Link from "next/link";
import type { TeamSummaryDTO } from "@azhl/types";
import type { TeamShotMetrics } from "@azhl/database";
import { formatPlusMinus } from "@azhl/utils";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { TeamLogo } from "./team-logo";
import { formatPercentage } from "@/lib/stat-format";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";

export interface TeamShootingRow {
  team: TeamSummaryDTO;
  gamesPlayed: number;
  metrics: TeamShotMetrics;
}

const COLUMNS: { labelKey: TranslationKey; value: (row: TeamShootingRow) => string | number }[] = [
  { labelKey: "standings.colGP", value: (r) => r.gamesPlayed },
  { labelKey: "stats.colSOG", value: (r) => r.metrics.shotsOnGoal },
  { labelKey: "stats.colSA", value: (r) => r.metrics.shotsAgainst },
  { labelKey: "standings.colGF", value: (r) => r.metrics.goalsFor },
  { labelKey: "standings.colGA", value: (r) => r.metrics.goalsAgainst },
  { labelKey: "stats.colSaves", value: (r) => r.metrics.saves },
  { labelKey: "stats.colSavePct", value: (r) => formatPercentage(r.metrics.savePercentage) },
  {
    labelKey: "stats.colShootingPct",
    value: (r) => formatPercentage(r.metrics.shootingPercentage),
  },
  { labelKey: "stats.colShotDiff", value: (r) => formatPlusMinus(r.metrics.shotDifferential) },
  { labelKey: "stats.colPIM", value: (r) => r.metrics.penaltyMinutes ?? "—" },
];

/** Team shots on goal and shot-stopping — weighted season totals from published protocols. */
export function TeamShootingTable({ rows }: { rows: TeamShootingRow[] }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3">
      <Table>
        <TableHead>
          <TableRow>
            <TableHeaderCell>{t("standings.colTeam")}</TableHeaderCell>
            {COLUMNS.map((column) => (
              <TableHeaderCell key={column.labelKey}>{t(column.labelKey)}</TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.team.id}>
              <TableCell>
                <Link
                  href={`/teams/${row.team.slug}`}
                  className="text-foreground-primary hover:text-accent flex items-center gap-3 whitespace-nowrap font-medium"
                >
                  <TeamLogo teamSlug={row.team.slug} teamName={row.team.name} size={28} />
                  {row.team.name}
                </Link>
              </TableCell>
              {COLUMNS.map((column) => (
                <TableCell key={column.labelKey} className="whitespace-nowrap tabular-nums">
                  {column.value(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-foreground-tertiary text-xs">{t("stats.legend")}</p>
      <p className="text-foreground-tertiary text-xs">{t("stats.teamShootingNote")}</p>
    </div>
  );
}
