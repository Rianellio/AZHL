"use client";

import { CalendarRange } from "lucide-react";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { RegularSeasonState } from "@/lib/season";

const LONG_DATE = { day: "numeric", month: "long", year: "numeric" } as const;

/** A league date (YYYY-MM-DD) as an instant on that Baku day, for formatDate. */
const leagueDay = (date: string) => `${date}T12:00:00Z`;

/** Standings status line, from the confirmed calendar and published results. */
export function SeasonStatus({
  state,
  className,
}: {
  state: RegularSeasonState;
  className?: string;
}) {
  const { t, formatDate } = useTranslation();
  const text =
    state.phase === "complete"
      ? t("standings.statusComplete", { total: state.total })
      : state.phase === "inProgress"
        ? t("standings.statusInProgress", { played: state.played, total: state.total })
        : state.firstGame
          ? t("standings.statusUpcoming", { date: formatDate(state.firstGame, LONG_DATE) })
          : null;
  return text ? <p className={className}>{text}</p> : null;
}

/**
 * The calendar's published qualifications: regular-season range (from the confirmed fixtures),
 * the winter break, the March holiday-confirmation note and the "Time TBA" convention.
 */
export function ScheduleCalendarNotes({
  state,
  breaks,
  hasHolidayQualification,
  hasTimeTba,
}: {
  state: RegularSeasonState;
  breaks: readonly { from: string; to: string }[];
  hasHolidayQualification: boolean;
  hasTimeTba: boolean;
}) {
  const { t, formatDate } = useTranslation();
  const lines = [
    state.firstGame && state.lastGame
      ? t("schedule.regularSeason", {
          from: formatDate(state.firstGame, LONG_DATE),
          to: formatDate(state.lastGame, LONG_DATE),
          total: state.total,
        })
      : null,
    ...breaks.map((b) =>
      t("schedule.winterBreak", {
        from: formatDate(leagueDay(b.from), LONG_DATE),
        to: formatDate(leagueDay(b.to), LONG_DATE),
      }),
    ),
    hasHolidayQualification ? t("schedule.holidayNote") : null,
    hasTimeTba ? t("schedule.timeNote") : null,
  ].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;

  return (
    <div className="border-border-subtle bg-surface-raised mb-8 flex gap-3 rounded-lg border p-4 text-sm">
      <CalendarRange className="text-accent mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <ul className="text-foreground-secondary flex flex-col gap-1">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
