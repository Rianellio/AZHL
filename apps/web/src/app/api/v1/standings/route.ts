import { getCurrentSeasonStandings } from "@/lib/server/services/standings.service";
import { respondWith } from "@/lib/server/api-response";

export const dynamic = "force-dynamic";

/** Thin wrapper — no business logic here. See .claude/api-guidelines.md. */
export async function GET() {
  return respondWith(getCurrentSeasonStandings);
}
