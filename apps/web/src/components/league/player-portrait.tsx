"use client";

import { useState, type CSSProperties } from "react";
import Image from "next/image";
import { User } from "lucide-react";
import { isSafePortraitPath } from "@azhl/utils";
import { TeamLogo } from "@/components/league/team-logo";
import { legibleAccent } from "@/lib/rink-layout";
import { useTranslation } from "@/lib/i18n/use-translation";
import { cn } from "@/lib/utils";

export interface PortraitTeam {
  slug: string;
  name: string;
  /** Team accent colour (hex) — tints the placeholder. */
  accent: string;
}

/**
 * A player's official portrait (AZHL-004), or the team-themed placeholder when the player has
 * no photograph yet, the path is unsafe, or the image fails to load — never a broken image,
 * another player's photo or a generated face. The box always has its final aspect ratio, so
 * the image (or the placeholder) never shifts the layout.
 *
 * Pass `portraitUrl` (800×1000) for large portraits and `avatarUrl` (256×256) for compact ones.
 * `decorative` (alt="") is for places where the player's name is already the adjacent link
 * text, so screen readers don't hear it twice.
 */
export function PlayerPortrait({
  src,
  name,
  team,
  ratio,
  sizes,
  iconClassName,
  className,
  imageClassName,
  decorative = false,
  priority = false,
  showCrest = false,
}: {
  src: string | null;
  name: string;
  team?: PortraitTeam | undefined;
  ratio: string;
  sizes: string;
  iconClassName: string;
  className?: string;
  imageClassName?: string;
  decorative?: boolean;
  priority?: boolean;
  /** Large placeholders echo the official portrait layout with the team crest. */
  showCrest?: boolean;
}) {
  const { t } = useTranslation();
  // Keyed by src, so a new source after a failure gets a fresh attempt.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const background = teamBackground(team?.accent);

  if (!isSafePortraitPath(src) || failedSrc === src) {
    return (
      <PortraitPlaceholder
        team={team}
        ratio={ratio}
        iconClassName={iconClassName}
        className={className}
        showCrest={showCrest}
        label={decorative ? null : t("playerDetail.portraitUnavailable")}
      />
    );
  }
  return (
    <div
      className={cn("relative overflow-hidden", ratio, className)}
      style={background ? { background } : undefined}
    >
      <Image
        src={src}
        alt={decorative ? "" : t("playerDetail.portraitAlt", { name })}
        fill
        sizes={sizes}
        priority={priority}
        // Served as-is (pre-sized variants) straight from the publication-gated route, never
        // through the image optimizer's cache, so a withdrawal can't be outlived by a cached copy.
        unoptimized
        onError={() => setFailedSrc(src)}
        className={cn("object-cover", imageClassName)}
      />
    </div>
  );
}

function PortraitPlaceholder({
  team,
  ratio,
  iconClassName,
  className,
  showCrest,
  label,
}: {
  team: PortraitTeam | undefined;
  ratio: string;
  iconClassName: string;
  className: string | undefined;
  showCrest: boolean;
  /** Accessible name, or null when the placeholder is purely decorative. */
  label: string | null;
}) {
  const background = teamBackground(team?.accent);
  const iconColor = team ? legibleAccent(team.accent) : undefined;
  return (
    <div
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      className={cn(
        "from-surface-overlay via-surface-raised to-surface-base relative flex items-center justify-center overflow-hidden bg-gradient-to-br",
        ratio,
        className,
      )}
      style={background ? { background } : undefined}
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,0.06),transparent_60%)]" />
      {showCrest && team && (
        <TeamLogo
          teamSlug={team.slug}
          teamName={team.name}
          size={36}
          className="absolute right-[7%] top-[5%] opacity-80"
        />
      )}
      <User
        aria-hidden="true"
        className={cn("relative", !iconColor && "text-foreground-tertiary", iconClassName)}
        style={iconColor ? ({ color: iconColor, opacity: 0.75 } as CSSProperties) : undefined}
        strokeWidth={1.25}
      />
    </div>
  );
}

/** Team-tinted backdrop shared by the placeholder and the image's loading state. */
function teamBackground(accent: string | undefined): string | undefined {
  if (!accent) return undefined;
  return `linear-gradient(165deg, color-mix(in srgb, ${accent} 34%, var(--color-surface-raised)) 0%, var(--color-surface-raised) 55%, var(--color-surface-base) 100%)`;
}
