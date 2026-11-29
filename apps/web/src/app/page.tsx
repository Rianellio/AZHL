import { getCurrentSeasonStandings } from "@/lib/server/services/standings.service";
import { getCurrentSeasonSchedule } from "@/lib/server/services/schedule.service";
import { listNewsArticles } from "@/lib/server/services/news.service";
import { getAllPlayers } from "@/lib/server/services/player.service";
import { getCurrentSeason } from "@/lib/server/services/season.service";
import { isUpcoming } from "@/lib/game-status";
import { getSkaterSeasonStats } from "@/lib/player-stats";
import { Hero } from "@/components/league/hero";
import { SectionHeader } from "@/components/league/section-header";
import { NextGameRow } from "@/components/league/next-game-row";
import { StandingsWidget } from "@/components/league/standings-widget";
import { TopPlayerRow } from "@/components/league/top-player-row";
import { ArticleCard } from "@/components/league/article-card";
import { PartnersStrip } from "@/components/league/partners-strip";
import { EmptyState } from "@/components/league/empty-state";

// Roster data is read live on every request (no Data Cache, no prerender): a published roster
// change, an archival or a maintenance switch shows on the next request. See player.service.ts.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [standings, schedule, articles, roster, season] = await Promise.all([
    getCurrentSeasonStandings(),
    getCurrentSeasonSchedule(),
    listNewsArticles(),
    getAllPlayers(),
    getCurrentSeason(),
  ]);

  const nextGames = [...schedule]
    .filter((game) => isUpcoming(game))
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
    .slice(0, 3);

  const topStandings = standings.slice(0, 4);
  // No statistics exist yet (lib/player-stats.ts returns "not available"), so this is an empty
  // state — never a leaderboard of real people ranked by invented numbers. Only players with
  // available stats and a nonzero point total qualify, exactly like /stats.
  // While rosters are in maintenance there is nobody to rank; games and news stay available.
  const players = roster.available ? roster.data : [];
  const topPlayers = players
    .flatMap((player) => {
      const stats = getSkaterSeasonStats(player);
      return stats && stats.points > 0 ? [{ player, stats }] : [];
    })
    .sort((a, b) => b.stats.points - a.stats.points)
    .slice(0, 3);
  const latestArticles = articles.slice(0, 4);

  // From the season record, not today's date — "2026-2027" must not flip to "2027-2028" in January.
  const seasonYearRange = season
    ? `${new Date(season.startDate).getUTCFullYear()}-${new Date(season.endDate).getUTCFullYear()}`
    : undefined;

  return (
    <div className="flex flex-col">
      <Hero
        seasonYearRange={seasonYearRange}
        titleKey="home.heroTitle"
        taglineKey="home.heroTagline"
        cta={{ labelKey: "nav.join", href: "/contacts" }}
      />

      <section className="mx-auto w-full max-w-7xl px-6 py-14">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <SectionHeader
              titleKey="home.nextGames"
              action={{ labelKey: "common.viewAll", href: "/schedule" }}
            />
            <div className="flex flex-col gap-3">
              {nextGames.length > 0 ? (
                nextGames.map((game) => <NextGameRow key={game.id} game={game} />)
              ) : (
                <EmptyState textKey="home.noUpcomingGames" />
              )}
            </div>
          </div>

          <div>
            <SectionHeader
              titleKey="home.standings"
              action={{ labelKey: "common.viewFullTable", href: "/standings" }}
            />
            <StandingsWidget standings={topStandings} />
          </div>

          <div>
            <SectionHeader
              titleKey="home.topPlayers"
              action={{ labelKey: "common.viewAll", href: "/stats" }}
            />
            <div className="flex flex-col gap-3">
              {topPlayers.length > 0 ? (
                topPlayers.map(({ player, stats }) => (
                  <TopPlayerRow key={player.id} player={player} stats={stats} />
                ))
              ) : (
                <EmptyState textKey="home.noTopPlayers" />
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-7xl px-6 pb-14">
        <SectionHeader
          titleKey="home.latestNews"
          action={{ labelKey: "common.viewAll", href: "/news" }}
        />
        {latestArticles.length > 0 ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {latestArticles.map((article) => (
              <ArticleCard key={article.id} article={article} />
            ))}
          </div>
        ) : (
          <EmptyState textKey="home.noArticles" />
        )}
      </section>

      <section className="mx-auto w-full max-w-7xl px-6 pb-16">
        <SectionHeader titleKey="home.partners" />
        <PartnersStrip />
      </section>
    </div>
  );
}
