import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import { getCurrentSeasonStandings } from "@/lib/server/services/standings.service";
import { getCurrentSeasonSchedule } from "@/lib/server/services/schedule.service";
import { getCurrentSeason } from "@/lib/server/services/season.service";
import { formatSeasonLabel, regularSeasonState } from "@/lib/season";
import { SeasonStatus } from "@/components/league/season-calendar-notes";
import { StandingsTable } from "@/components/league/standings-table";
import { T } from "@/components/ui/t";
import { EmptyState } from "@/components/league/empty-state";

// Dynamic (AZHL-003-R2): results, standings and statistics change through CLI publications,
// which no cache could be invalidated by — every request reads the committed state.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: serverT("meta.standings"),
};

export default async function StandingsPage() {
  const [standings, games, season] = await Promise.all([
    getCurrentSeasonStandings(),
    getCurrentSeasonSchedule(),
    getCurrentSeason(),
  ]);
  // From the confirmed calendar and published results — never a hard-coded "not started".
  const state = regularSeasonState(games);
  const seasonLabel = season ? formatSeasonLabel(season.label) : "";

  return (
    <div className="mx-auto max-w-6xl px-6 py-16">
      <T
        k="standings.title"
        as="h1"
        className="font-display text-foreground-primary mb-2 text-4xl font-bold"
      />
      <T
        k="standings.subtitle"
        vars={{ season: seasonLabel }}
        as="p"
        className="text-foreground-secondary mb-1"
      />
      <SeasonStatus state={state} className="text-foreground-tertiary mb-8 text-sm" />
      {standings.length > 0 ? (
        <StandingsTable standings={standings} />
      ) : (
        <EmptyState textKey="standings.empty" />
      )}
    </div>
  );
}
