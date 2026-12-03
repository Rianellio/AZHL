import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import { getCurrentSeasonSchedule } from "@/lib/server/services/schedule.service";
import { getLeagueDateParts } from "@/lib/i18n/format-date";
import { ScheduleList } from "@/components/league/schedule-list";
import { ScheduleSubtitle } from "@/components/league/schedule-subtitle";
import { T } from "@/components/ui/t";

// Dynamic (AZHL-003-R2): results, standings and statistics change through CLI publications,
// which no cache could be invalidated by — every request reads the committed state.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: serverT("meta.schedule"),
};

export default async function SchedulePage({
  searchParams,
}: {
  searchParams: Promise<{ team?: string }>;
}) {
  const [games, { team }] = await Promise.all([getCurrentSeasonSchedule(), searchParams]);

  const years = games.map((game) => getLeagueDateParts(game.startTime).year);
  const minYear = years.length > 0 ? Math.min(...years) : undefined;
  const maxYear = years.length > 0 ? Math.max(...years) : undefined;

  return (
    <div className="mx-auto max-w-6xl px-6 py-16">
      <T
        k="schedule.title"
        as="h1"
        className="font-display text-foreground-primary mb-2 text-4xl font-bold"
      />
      <ScheduleSubtitle minYear={minYear} maxYear={maxYear} />
      <ScheduleList games={games} initialTeamSlug={team} />
    </div>
  );
}
