import { shortChecksum } from "./canonical";
import type { ImportPlan } from "./plan";

/** Human-review rendering of an import plan. Contains no private biography values by design
 * (the plan only ever carries presence flags for them). */
export function formatImportPlan(plan: ImportPlan, target: { database: string }): string {
  const out: string[] = [];
  const line = (s = "") => out.push(s);
  const section = (title: string) => {
    line();
    line(`== ${title}`);
  };

  line(`AZHL roster import — ${plan.status === "READY" ? "DRY-RUN PLAN" : plan.status}`);
  line(`Target database : ${target.database} (deployment target ${plan.deploymentTarget})`);
  line(
    `League / season : ${plan.target.league} / ${plan.target.season} (season id ${plan.target.seasonId})`,
  );
  line(`Dataset version : ${plan.datasetVersion}`);
  line(`Manifest sha256 : ${plan.manifestChecksum}`);
  line(`Reconciliation  : ${shortChecksum(plan.reconciliationChecksum)}`);
  line(`Attempt         : ${plan.attempt}`);
  line(`PLAN CHECKSUM   : ${plan.planChecksum}`);

  if (plan.blockers.length > 0) {
    section(`BLOCKERS (${plan.blockers.length}) — nothing can be applied until these are resolved`);
    for (const b of plan.blockers) line(`  ✗ ${b}`);
  }
  if (plan.warnings.length > 0) {
    section("Warnings");
    for (const w of plan.warnings) line(`  ! ${w}`);
  }

  if (plan.successorChanges.length > 0) {
    section(
      `Fields this version changes vs its previous approved version (${plan.successorChanges.length}) — everything else keeps its approved value`,
    );
    for (const c of plan.successorChanges) line(`  * ${c.importKey} ${c.field}`);
  }

  section("Roster counts (existing memberships / legacy active rows → expected)");
  for (const [team, expected] of Object.entries(plan.expectedCounts)) {
    const existing = plan.existingCounts[team] ?? { memberships: 0, legacyActivePlayers: 0 };
    line(
      `  ${team}: ${existing.memberships} / ${existing.legacyActivePlayers} → ${expected.players} players, ${expected.goaltenders} permanent goaltender(s)`,
    );
  }

  section(`Players to create (${plan.createPlayers.length})`);
  for (const p of plan.createPlayers) line(`  + ${p.importKey}  ${p.fullName}`);
  section(`Players to reconcile — existing row and profile URL kept (${plan.linkPlayers.length})`);
  for (const l of plan.linkPlayers)
    line(`  = ${l.importKey}  ${l.playerId}  "${l.fromName}" → "${l.toName}"  [${l.evidence}]`);
  section(`Players to update (${plan.updatePlayers.length})`);
  for (const u of plan.updatePlayers)
    line(
      `  ~ ${u.importKey}  ${u.changes.map((c) => `${c.field}: ${c.from ?? "∅"} → ${c.to ?? "∅"}`).join("; ")}`,
    );
  section(`Records to archive — never deleted (${plan.archivePlayers.length})`);
  for (const a of plan.archivePlayers) line(`  - ${a.playerId}  ${a.fullName}  [${a.reason}]`);

  section(`Memberships to create (${plan.createMemberships.length})`);
  for (const m of plan.createMemberships) {
    line(
      `  + ${m.importKey}  ${m.team}  #${m.jerseyNumber} ${m.jerseyNumberStatus}  ${m.position ?? "position?"}  line ${m.line ?? "—"}  ${m.rosterStatus}`,
    );
  }
  section(`Memberships to update (${plan.updateMemberships.length})`);
  for (const m of plan.updateMemberships)
    line(
      `  ~ ${m.importKey}  ${m.changes.map((c) => `${c.field}: ${c.from ?? "∅"} → ${c.to ?? "∅"}`).join("; ")}`,
    );

  section(
    `Number allocations (${plan.numberAllocations.length}) — PROVISIONAL numbers are never shown publicly`,
  );
  for (const n of plan.numberAllocations)
    line(
      `  ${n.team} #${String(n.number).padStart(2)}  ${n.importKey}  ${n.source}${n.reason ? `  (${n.reason})` : ""}`,
    );
  section(`Number conflicts (${plan.numberConflicts.length})`);
  for (const c of plan.numberConflicts) line(`  ✗ ${c}`);

  const byClass = (c: string) => plan.legacyInventory.filter((r) => r.classification === c);
  section(
    `Legacy inventory — pre-existing rows without an import key (${plan.legacyInventory.length})`,
  );
  for (const [label, cls] of [
    ["1. Explicitly identified real players (operator link)", "EXPLICIT_REAL"],
    ["2. Verified legacy demo records (operator archive)", "VERIFIED_DEMO"],
    ["3. Potential matches requiring review", "POTENTIAL_MATCH"],
    ["4. Unknown records", "UNKNOWN"],
  ] as const) {
    const rows = byClass(cls);
    line(`  ${label}: ${rows.length}`);
    for (const r of rows) {
      const legacy = `${r.legacyTeam ?? "?"} #${r.legacyJerseyNumber ?? "?"} ${r.legacyPosition ?? "?"}`;
      line(
        `     ${r.playerId}  ${r.fullName}  (${legacy}, ${r.status})${r.evidence.length ? `\n        evidence: ${r.evidence.join(" | ")}` : ""}`,
      );
    }
  }
  const dependent = plan.legacyInventory.filter(
    (r) =>
      r.dependents.otherSeasonMemberships > 0 ||
      r.dependents.hasPortrait ||
      r.dependents.hasBiography,
  );
  line(`  5. Records with dependent data: ${dependent.length}`);
  for (const r of dependent) {
    const flags = [
      r.dependents.otherSeasonMemberships > 0
        ? `${r.dependents.otherSeasonMemberships} other-season membership(s)`
        : null,
      r.dependents.hasPortrait ? "portrait" : null,
      r.dependents.hasBiography ? "biography data" : null,
    ].filter(Boolean);
    line(`     ${r.playerId}  ${r.fullName}  [${flags.join(", ")}]`);
  }

  section(`Unexpected existing records (${plan.unexpectedRecords.length})`);
  for (const u of plan.unexpectedRecords) line(`  ? ${u}`);
  section("Intentionally preserved");
  for (const p of plan.preserved) line(`  • ${p}`);

  if (plan.status === "ALREADY_APPLIED") {
    line();
    line(
      `Version ${plan.datasetVersion} is already applied with this exact manifest — nothing to do.`,
    );
  }
  return out.join("\n");
}
