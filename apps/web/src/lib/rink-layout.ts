import type { RinkSlot } from "@/lib/roster";

/** Percentage-based coordinates within the rink diagram (components/league/rink-roster.tsx) —
 * defensive view: the team's own goal is at the top (goaltender there). */
export const RINK_SLOT_POSITION: Record<RinkSlot, { left: number; top: number }> = {
  G: { left: 50, top: 12 },
  LD: { left: 28, top: 32 },
  RD: { left: 72, top: 32 },
  LW: { left: 20, top: 62 },
  C: { left: 50, top: 68 },
  RW: { left: 80, top: 62 },
};
