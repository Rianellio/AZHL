"use client";

import Link from "next/link";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { Card, CardContent } from "@/components/ui/card";
import { PlayerPortrait } from "@/components/league/player-portrait";
import { ReserveBadge } from "@/components/league/reserve-badge";
import { portraitTeam } from "@/lib/portrait-team";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import { useTranslation } from "@/lib/i18n/use-translation";

export function PlayerCard({ player }: { player: PlayerWithTeamDTO }) {
  const { t } = useTranslation();

  return (
    <Link href={`/players/${player.id}`} className="block">
      <Card className="hover:border-accent h-full overflow-hidden transition-colors duration-150">
        {/* The large 4:5 portrait in the card's square frame, anchored to the top so the
            face and crests stay in view. The name is the card's text, so the image is decorative. */}
        <PlayerPortrait
          src={player.portraitUrl}
          name={player.fullName}
          team={portraitTeam(player.team)}
          ratio="aspect-square"
          sizes="(min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw"
          iconClassName="h-10 w-10"
          imageClassName="object-top"
          decorative
          showCrest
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
