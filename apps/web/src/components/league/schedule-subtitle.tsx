"use client";

import { useTranslation } from "@/lib/i18n/use-translation";

/** Composes the "{season} — {suffix}" schedule subtitle client-side, since the translated word
 * for "Season" can't be resolved inside the Server Component page. The label is the stored
 * season's public form ("2026/27"). */
export function ScheduleSubtitle({ seasonLabel }: { seasonLabel?: string | undefined }) {
  const { t } = useTranslation();
  const season = seasonLabel
    ? `${seasonLabel} ${t("schedule.seasonWord")}`
    : t("schedule.seasonSchedule");

  return (
    <p className="text-foreground-secondary mb-8">
      {season} &mdash; {t("schedule.subtitleSuffix")}
    </p>
  );
}
