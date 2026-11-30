"use client";

import Link from "next/link";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import type { SkaterStatLine } from "@/lib/player-stats";
import { PlayerPortrait } from "@/components/league/player-portrait";
import { portraitTeam } from "@/lib/portrait-team";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import { useTranslation } from "@/lib/i18n/use-translation";

/** Home "Top Players" row — only ever rendered for a player with real, available statistics. */
export function TopPlayerRow({
  player,
  stats,
}: {
  player: PlayerWithTeamDTO;
  stats: SkaterStatLine;
}) {
  const { t } = useTranslation();

  return (
    <Link
      href={`/players/${player.id}`}
      className="border-border-subtle bg-surface-raised hover:border-accent flex items-center gap-3 border p-3 transition-colors duration-150"
    >
      <PlayerPortrait
        src={player.avatarUrl}
        name={player.fullName}
        team={portraitTeam(player.team)}
        decorative
        ratio="aspect-square"
        sizes="44px"
        iconClassName="h-4 w-4"
        className="h-11 w-11 shrink-0 rounded-full"
      />
      <div className="flex flex-1 flex-col leading-tight">
        <span className="text-foreground-primary text-sm font-semibold">{player.fullName}</span>
        <span className="text-foreground-secondary text-xs uppercase tracking-wide">
          {player.jerseyNumber !== null && <>#{player.jerseyNumber} &middot; </>}
          {t(positionTranslationKey(player.position))} &middot; {player.team.name}
        </span>
      </div>
      <span className="font-display text-accent text-sm font-bold">
        {stats.points} {t("standings.colPTS")}
      </span>
    </Link>
  );
}
