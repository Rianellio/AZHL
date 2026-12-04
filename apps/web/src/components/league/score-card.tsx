"use client";

import Link from "next/link";
import type { GameDTO } from "@azhl/types";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TeamLogo } from "./team-logo";
import { useTranslation } from "@/lib/i18n/use-translation";
import { isAwaitingResult } from "@/lib/game-status";
import type { TranslationKey } from "@/lib/i18n/dictionaries";

const STATUS_LABEL_KEY: Record<GameDTO["status"], TranslationKey> = {
  SCHEDULED: "status.upcoming",
  LIVE: "status.liveComingSoon",
  FINAL: "status.finished",
  POSTPONED: "status.postponed",
};

export function ScoreCard({ game }: { game: GameDTO }) {
  const { t, formatGameDate, formatGameTime } = useTranslation();

  return (
    <Link href={`/game/${game.id}`} className="block">
      <Card className="hover:border-accent transition-colors duration-150">
        <CardContent className="flex flex-col gap-4 p-5">
          <div className="flex items-center justify-between">
            {game.status === "LIVE" ? (
              // Real-time live tracking isn't built yet — labeled honestly rather than showing a
              // fabricated period/clock. See STATUS_LABEL_KEY above.
              <Badge variant="live">{t(STATUS_LABEL_KEY[game.status])}</Badge>
            ) : (
              <Badge variant="neutral">
                {t(
                  isAwaitingResult(game) ? "status.awaitingResult" : STATUS_LABEL_KEY[game.status],
                )}
              </Badge>
            )}
            {/* Compact: the date alone until the face-off time is announced ("Time TBA" lives on
                the schedule's date headings and the game page). */}
            <span className="text-foreground-secondary whitespace-nowrap text-xs">
              {formatGameDate(game.startTime)}
              {game.startTimeConfirmed && <> &middot; {formatGameTime(game.startTime)}</>}
            </span>
          </div>

          <div className="flex flex-col gap-3">
            <TeamRow team={game.awayTeam} score={game.awayScore} />
            <TeamRow team={game.homeTeam} score={game.homeScore} />
          </div>
          {game.dateQualification === "HOLIDAY_CONFIRMATION" && (
            <p className="text-foreground-tertiary text-xs">
              {t("game.dateSubjectToConfirmation")}
            </p>
          )}
        </CardContent>
      </Card>
    </Link>
  );
}

function TeamRow({ team, score }: { team: GameDTO["homeTeam"]; score: number | null }) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-3">
        <TeamLogo teamSlug={team.slug} teamName={team.name} size={32} />
        <span className="text-foreground-primary text-sm font-medium">{team.name}</span>
      </div>
      <span className="font-display text-foreground-primary text-xl font-bold">{score ?? "-"}</span>
    </div>
  );
}
