import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import { getAllPlayers } from "@/lib/server/services/player.service";
import { PlayerCard } from "@/components/league/player-card";
import { T } from "@/components/ui/t";
import { EmptyState } from "@/components/league/empty-state";
import { RosterMaintenance } from "@/components/league/roster-maintenance";

// Roster data is read live on every request (no Data Cache, no prerender): a published roster
// change, an archival or a maintenance switch shows on the next request. See player.service.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: serverT("meta.players"),
};

export default async function PlayersPage() {
  const roster = await getAllPlayers();

  return (
    <div className="mx-auto max-w-7xl px-6 py-16">
      <T
        k="players.title"
        as="h1"
        className="font-display text-foreground-primary mb-2 text-4xl font-bold uppercase"
      />
      <T k="players.subtitle" as="p" className="text-foreground-secondary mb-10" />

      {!roster.available ? (
        <RosterMaintenance />
      ) : roster.data.length > 0 ? (
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-5">
          {roster.data.map((player) => (
            <PlayerCard key={player.id} player={player} />
          ))}
        </div>
      ) : (
        <EmptyState textKey="players.empty" />
      )}
    </div>
  );
}
