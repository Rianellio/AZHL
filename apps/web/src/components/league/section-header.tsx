"use client";

import Link from "next/link";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";

export function SectionHeader({
  titleKey,
  action,
}: {
  titleKey: TranslationKey;
  action?: { labelKey: TranslationKey; href: string };
}) {
  const { t } = useTranslation();
  return (
    <div className="border-border-subtle mb-4 flex items-center justify-between border-b pb-3">
      <h2 className="font-display text-foreground-primary text-xl font-bold uppercase tracking-wide">
        {t(titleKey)}
      </h2>
      {action && (
        <Link
          href={action.href}
          className="text-accent hover:text-accent-hover text-xs font-semibold uppercase tracking-wide transition-colors duration-150"
        >
          {t(action.labelKey)}
        </Link>
      )}
    </div>
  );
}
