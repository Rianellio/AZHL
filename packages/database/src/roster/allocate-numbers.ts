import { JERSEY_MAX, JERSEY_MIN, type JerseyStatusValue, type ManifestJersey } from "./types";

/**
 * Deterministic jersey-number resolution for one team in one season. Pure: same input → same
 * output, regardless of input order (everything is ordered by import key).
 *
 * Precedence: confirmed assertions > numbers already held (kept, so a re-run never reshuffles) >
 * provisional hints > allocation of the lowest free number. A held PROVISIONAL number claimed by
 * someone else's confirmed number is displaced and reallocated, with the reason recorded; a held
 * CONFIRMED number claimed by someone else is a conflict — never silently resolved.
 *
 * `reserved` lists numbers held by memberships in the same team and season that this operation
 * does not position (archived or unkeyed holders, players outside the batch/manifest). The
 * database unique index counts them, so they are never allocated, and asserting one is an
 * explicit conflict — releasing a number held by a historical or archived membership is a
 * league decision, not an automatic one.
 */

export type NumberRequest = {
  /** Import key — the only ordering input, so results never depend on manifest order. */
  key: string;
  /** The number this player holds today in this team and season, if any. */
  current: { number: number; status: JerseyStatusValue } | null;
  /** What the manifest / update batch asserts. null = nothing asserted (TBD). */
  asserted: ManifestJersey | null;
};

export type NumberSource = "KEPT" | "CONFIRMED" | "HINT" | "ALLOCATED";

export type NumberResolution = {
  key: string;
  number: number;
  status: JerseyStatusValue;
  source: NumberSource;
  /** Set when the outcome needs explaining to an operator (displacement, unavailable hint). */
  reason: string | null;
};

export type TeamNumberResult = {
  resolutions: NumberResolution[];
  conflicts: string[];
};

export function resolveTeamNumbers(
  team: string,
  requests: readonly NumberRequest[],
  reserved: ReadonlyMap<number, string> = new Map(),
): TeamNumberResult {
  const sorted = [...requests].sort((a, b) => a.key.localeCompare(b.key));
  const conflicts: string[] = [];
  const resolved = new Map<string, NumberResolution>();
  const holderOf = new Map<number, string>(reserved);

  // 1. Confirmed assertions.
  for (const r of sorted) {
    if (r.asserted?.status !== "CONFIRMED") continue;
    const n = r.asserted.number;
    const other = holderOf.get(n);
    if (other && reserved.has(n)) {
      conflicts.push(
        `${team} #${n}: confirmed for ${r.key} but still held by ${other}, which this operation does not update`,
      );
      continue;
    }
    if (other) {
      conflicts.push(`${team} #${n}: confirmed for both ${other} and ${r.key}`);
      continue;
    }
    holderOf.set(n, r.key);
    const unchanged = r.current?.number === n && r.current.status === "CONFIRMED";
    resolved.set(r.key, {
      key: r.key,
      number: n,
      status: "CONFIRMED",
      source: unchanged ? "KEPT" : "CONFIRMED",
      reason: null,
    });
  }

  // 2. Numbers already held (not overridden by a confirmed assertion for the same player).
  const needsNumber: { request: NumberRequest; reason: string | null }[] = [];
  for (const r of sorted) {
    if (resolved.has(r.key) || r.asserted?.status === "CONFIRMED" || !r.current) continue;
    const n = r.current.number;
    const claimant = holderOf.get(n);
    if (!claimant) {
      holderOf.set(n, r.key);
      resolved.set(r.key, {
        key: r.key,
        number: n,
        status: r.current.status,
        source: "KEPT",
        reason: null,
      });
    } else if (r.current.status === "CONFIRMED") {
      conflicts.push(
        `${team} #${n}: newly confirmed for ${claimant} but already confirmed for ${r.key}`,
      );
    } else {
      needsNumber.push({
        request: r,
        reason: `provisional #${n} displaced by confirmed #${n} of ${claimant}`,
      });
    }
  }

  // 3. Provisional hints for players without a number.
  for (const r of sorted) {
    if (resolved.has(r.key) || r.current || r.asserted?.status !== "PROVISIONAL") continue;
    const n = r.asserted.number;
    const holder = holderOf.get(n);
    if (!holder) {
      holderOf.set(n, r.key);
      resolved.set(r.key, {
        key: r.key,
        number: n,
        status: "PROVISIONAL",
        source: "HINT",
        reason: null,
      });
    } else {
      needsNumber.push({
        request: r,
        reason: `provisional hint #${n} unavailable (held by ${holder})`,
      });
    }
  }

  // 4. Everyone else without a number.
  for (const r of sorted) {
    if (resolved.has(r.key) || r.current || r.asserted) continue;
    needsNumber.push({ request: r, reason: null });
  }

  // 5. Lowest free number, in import-key order.
  needsNumber.sort((a, b) => a.request.key.localeCompare(b.request.key));
  for (const { request, reason } of needsNumber) {
    let n = JERSEY_MIN;
    while (n <= JERSEY_MAX && holderOf.has(n)) n++;
    if (n > JERSEY_MAX) {
      conflicts.push(`${team}: no free number left for ${request.key}`);
      continue;
    }
    holderOf.set(n, request.key);
    resolved.set(request.key, {
      key: request.key,
      number: n,
      status: "PROVISIONAL",
      source: "ALLOCATED",
      reason,
    });
  }

  return {
    resolutions: sorted.flatMap((r) => {
      const resolution = resolved.get(r.key);
      return resolution ? [resolution] : [];
    }),
    conflicts,
  };
}
