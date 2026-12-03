import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import { getCurrentSeasonSchedule } from "@/lib/server/services/schedule.service";
import { SEASON_CALENDARS } from "@azhl/database";
import { getCurrentSeason } from "@/lib/server/services/season.service";
import { formatSeasonLabel, regularSeasonState } from "@/lib/season";
import { ScheduleCalendarNotes } from "@/components/league/season-calendar-notes";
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
  const [games, season, { team }] = await Promise.all([
    getCurrentSeasonSchedule(),
    getCurrentSeason(),
    searchParams,
  ]);
  // The reviewed calendar's published qualifications (packages/database/src/season-calendar.ts);
  // the season range and game count come from the confirmed fixtures themselves.
  const calendar = season ? SEASON_CALENDARS[season.label] : undefined;
  const breaks = calendar?.breaks ?? [];

  return (
    <div className="mx-auto max-w-6xl px-6 py-16">
      <T
        k="schedule.title"
        as="h1"
        className="font-display text-foreground-primary mb-2 text-4xl font-bold"
      />
      <ScheduleSubtitle seasonLabel={season ? formatSeasonLabel(season.label) : undefined} />
      <ScheduleCalendarNotes
        state={regularSeasonState(games)}
        breaks={breaks}
        hasHolidayQualification={games.some((game) => game.dateQualification !== null)}
        hasTimeTba={games.some((game) => game.status !== "FINAL" && !game.startTimeConfirmed)}
      />
      <ScheduleList games={games} initialTeamSlug={team} breaks={breaks} />
    </div>
  );
}
