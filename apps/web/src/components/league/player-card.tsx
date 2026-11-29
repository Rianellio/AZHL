"use client";

import Link from "next/link";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { Card, CardContent } from "@/components/ui/card";
import { PlayerPortrait } from "@/components/league/player-portrait";
import { ReserveBadge } from "@/components/league/reserve-badge";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import { useTranslation } from "@/lib/i18n/use-translation";

export function PlayerCard({ player }: { player: PlayerWithTeamDTO }) {
  const { t } = useTranslation();

  return (
    <Link href={`/players/${player.id}`} className="block">
      <Card className="hover:border-accent h-full overflow-hidden transition-colors duration-150">
        <PlayerPortrait
          portraitUrl={player.portraitUrl}
          name={player.fullName}
          ratio="aspect-square"
          sizes="(min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw"
          iconClassName="h-10 w-10"
        />
        <CardContent className="flex flex-col gap-1 p-4">
          <span className="text-foreground-tertiary text-xs font-semibold uppercase tracking-wide">
            {player.jerseyNumber !== null && <>#{player.jerseyNumber} &middot; </>}
            {t(positionTranslationKey(player.position))}
          </span>
          <h3 className="font-display text-foreground-primary text-base font-bold uppercase">
            {player.fullName}
          </h3>
          <span className="text-foreground-secondary flex flex-wrap items-center gap-2 text-xs">
            {player.team.name}
            {player.rosterStatus === "RESERVE" && <ReserveBadge />}
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}
