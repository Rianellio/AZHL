import type { PlayerPosition } from "@azhl/types";
import type { RinkSlot } from "@/lib/roster";
import type { TranslationKey } from "./dictionaries";

/** Roster position → dictionary key. "F"/"D" are the honest "exact position unknown" labels;
 * an unconfirmed (null) position has its own key rather than a guessed one. */
const POSITION_KEY: Record<PlayerPosition, TranslationKey> = {
  LW: "position.leftWing",
  C: "position.center",
  RW: "position.rightWing",
  F: "position.forward",
  LD: "position.leftDefense",
  RD: "position.rightDefense",
  D: "position.defense",
  G: "position.goaltender",
};

export function positionTranslationKey(position: PlayerPosition | null): TranslationKey {
  return position === null ? "position.unknown" : POSITION_KEY[position];
}

/** Rink diagram slots — layout positions on the ice (see lib/rink-layout.ts). */
export function rinkSlotTranslationKey(slot: RinkSlot): TranslationKey {
  return POSITION_KEY[slot];
}
