import { Prisma } from "@prisma/client";

export type Db = Prisma.TransactionClient;

/** Every match-data write takes this advisory lock first (distinct from the roster lock). */
export const MATCH_LOCK_KEY = 0x415a484c0002n; // "AZHL" + 0002

export async function acquireMatchLock(tx: Db): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MATCH_LOCK_KEY})`;
}

export const MATCH_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 30_000,
  timeout: 120_000,
} as const;

export const STAGES = ["REGULAR_SEASON", "PRESEASON", "PLAYOFF"] as const;
export type Stage = (typeof STAGES)[number];

export type PlayerRef = {
  importKey: string;
  /** Jersey number worn in this game — must equal the player's CONFIRMED season number. */
  number: number;
  /** Human-readable reference exactly as the source wrote it (never used for matching). */
  ref?: string;
};

export type ProtocolGoal = {
  type: "GOAL";
  period: 1 | 2 | 3;
  /** Cumulative game clock "MM:SS", 00:00–60:00. */
  clock: string;
  team: string;
  player: PlayerRef;
  assists: PlayerRef[];
  strength: "EVEN" | "POWER_PLAY" | "SHORT_HANDED" | null;
};

export type ProtocolPenalty = {
  type: "PENALTY";
  period: 1 | 2 | 3;
  clock: string;
  team: string;
  /** null = bench penalty. */
  player: PlayerRef | null;
  minutes: number;
  infraction: string;
};

export type ProtocolEvent = ProtocolGoal | ProtocolPenalty;

export type ProtocolParticipant = PlayerRef & { team: string; role: "SKATER" | "GOALTENDER" };

/** The reviewed, repository-resident protocol file (public facts only). */
export type ProtocolFile = {
  version: string;
  league: string;
  season: string;
  game: { stage: Stage; home: string; away: string; start: string };
  source: string;
  correctionReason: string | null;
  result: {
    home: number;
    away: number;
    decidedBy: "REGULATION" | "SHOOTOUT";
    periods: { home: number[]; away: number[] };
    shootout: { home: number; away: number } | null;
    shots: { home: number; away: number } | null;
  };
  /** null = the source has no official lineup (games played stay unknown). */
  participants: ProtocolParticipant[] | null;
  events: ProtocolEvent[];
};

export class MatchValidationError extends Error {
  constructor(
    message: string,
    readonly problems: readonly string[],
  ) {
    super(`${message}\n  - ${problems.join("\n  - ")}`);
    this.name = "MatchValidationError";
  }
}

export class MatchPlanBlockedError extends Error {
  constructor(readonly blockers: readonly string[]) {
    super(`Match operation blocked:\n  - ${blockers.join("\n  - ")}`);
    this.name = "MatchPlanBlockedError";
  }
}
