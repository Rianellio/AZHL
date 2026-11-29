"use client";

import Link from "next/link";
import { Instagram } from "lucide-react";
import { Logo } from "@/components/ui/logo";
import { LEAGUE_CONTACT } from "@/lib/league-contact";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import { SHOW_REGULATIONS } from "@/lib/regulations";

const LEAGUE_LINKS: { href: string; labelKey: TranslationKey }[] = [
  { href: "/league", labelKey: "footer.aboutAzhl" },
  { href: "/teams", labelKey: "nav.teams" },
  { href: "/players", labelKey: "footer.players" },
  ...(SHOW_REGULATIONS
    ? [{ href: "/league#regulations", labelKey: "footer.regulations" as const }]
    : []),
];

const INFO_LINKS: { href: string; labelKey: TranslationKey }[] = [
  { href: "/news", labelKey: "nav.news" },
  { href: "/media", labelKey: "nav.media" },
  { href: "/league#partners", labelKey: "footer.partners" },
];

export function Footer() {
  const { t } = useTranslation();

  return (
    <footer className="border-border-subtle bg-surface-overlay/40 border-t">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-6 py-14 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col gap-3">
          <Logo className="h-9" />
          <p className="text-foreground-secondary text-sm">{t("footer.tagline")}</p>
        </div>

        <FooterColumn titleKey="footer.league" links={LEAGUE_LINKS} />
        <FooterColumn titleKey="footer.information" links={INFO_LINKS} />

        <div className="flex flex-col gap-3">
          <h3 className="text-foreground-primary text-xs font-bold uppercase tracking-wide">
            {t("footer.followUs")}
          </h3>
          <div className="flex items-center gap-3">
            <a
              href={LEAGUE_CONTACT.instagramUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Instagram"
              className="border-border-subtle text-foreground-secondary hover:border-accent hover:text-accent flex h-9 w-9 items-center justify-center border transition-colors duration-150"
            >
              <Instagram className="h-4 w-4" />
            </a>
          </div>
        </div>
      </div>

      <div className="border-border-subtle border-t">
        <div className="text-foreground-tertiary mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-6 py-6 text-xs sm:flex-row">
          <div>{t("footer.copyright", { year: new Date().getFullYear() })}</div>
        </div>
      </div>
    </footer>
  );
}

function FooterColumn({
  titleKey,
  links,
}: {
  titleKey: TranslationKey;
  links: { href: string; labelKey: TranslationKey }[];
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-foreground-primary text-xs font-bold uppercase tracking-wide">
        {t(titleKey)}
      </h3>
      <ul className="flex flex-col gap-2">
        {links.map((link) => (
          <li key={link.labelKey}>
            <Link
              href={link.href}
              className="text-foreground-secondary hover:text-foreground-primary text-sm transition-colors duration-150"
            >
              {t(link.labelKey)}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
