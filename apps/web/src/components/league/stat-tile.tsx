"use client";

import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";

export function StatTile({
  labelKey,
  value,
  className,
}: {
  labelKey: TranslationKey;
  value: string | number;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn("border-border-subtle bg-surface-raised rounded-lg border p-4", className)}>
      <p className="text-foreground-secondary text-xs font-medium uppercase tracking-wide">
        {t(labelKey)}
      </p>
      <p className="font-display text-foreground-primary mt-1 text-2xl font-bold">{value}</p>
    </div>
  );
}
