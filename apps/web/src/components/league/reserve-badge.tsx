"use client";

import { useTranslation } from "@/lib/i18n/use-translation";

/** Shown alongside (never instead of) a player's position — reserve status is independent of it. */
export function ReserveBadge() {
  const { t } = useTranslation();
  return (
    <span className="border-border-subtle bg-surface-raised text-foreground-secondary rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
      {t("roster.reserve")}
    </span>
  );
}
