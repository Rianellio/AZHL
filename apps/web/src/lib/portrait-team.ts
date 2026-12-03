import type { TeamSummaryDTO } from "@azhl/types";
import type { PortraitTeam } from "@/components/league/player-portrait";

/** The team identity a player portrait placeholder is themed with. */
export function portraitTeam(team: TeamSummaryDTO): PortraitTeam {
  return { slug: team.slug, name: team.name, accent: team.colors.accent };
}
