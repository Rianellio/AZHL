import { describe, expect, it } from "vitest";
import type { PlayerSummaryDTO } from "@azhl/types";
import {
  compactName,
  compactNames,
  lineupView,
  officialLines,
  playerHref,
  publicNumber,
  rosterSectionState,
  squadSection,
  squadSections,
} from "./lineup";

let seq = 0;
function player(fields: Partial<PlayerSummaryDTO>): PlayerSummaryDTO {
  seq++;
  return {
    id: `p${seq}`,
    fullName: `Fictional Player${seq}`,
    teamId: "t",
    jerseyNumber: null,
    position: null,
    line: null,
    rosterStatus: "ACTIVE",
    shoots: null,
    portraitUrl: null,
    avatarUrl: null,
    ...fields,
  };
}

/** A team shaped like the official rosters: two full lines, one goaltender, a reserve, a
 * defenceman without a line and two new players awaiting a position. Fictional names. */
function team() {
  const line = (n: number, base: number) =>
    (["LW", "C", "RW", "LD", "RD"] as const).map((position, i) =>
      player({ position, line: n, jerseyNumber: base + i, fullName: `Skater L${n}${position}` }),
    );
  const l1 = line(1, 10);
  const l2 = line(2, 20);
  const goalie = player({ position: "G", jerseyNumber: 30, fullName: "Goalie Keeper" });
  const reserve = player({ position: "F", rosterStatus: "RESERVE", fullName: "Reserve Forward" });
  const noLineD = player({ position: "D", jerseyNumber: 44, fullName: "Spare Defender" });
  const awaitingA = player({ fullName: "New Signing" });
  const awaitingB = player({ fullName: "Another Signing" });
  const players = [awaitingB, ...l2, reserve, goalie, noLineD, ...l1, awaitingA];
  return { players, l1, l2, goalie, reserve, noLineD, awaiting: [awaitingA, awaitingB] };
}

describe("line selection", () => {
  it("offers exactly the lines the league assigned, in order", () => {
    expect(officialLines(team().players)).toEqual([1, 2]);
  });

  it("never derives a line from reserves, imprecise positions or unassigned players", () => {
    const { reserve, noLineD, awaiting } = team();
    expect(officialLines([reserve, noLineD, ...awaiting])).toEqual([]);
    expect(officialLines([player({ position: "F", line: 3 })])).toEqual([]);
    expect(officialLines([player({ position: "LW", line: 3, rosterStatus: "RESERVE" })])).toEqual(
      [],
    );
  });

  it("maps every skater to the exact slot of the selected line", () => {
    const { players, l1, l2 } = team();
    for (const [n, skaters] of [
      [1, l1],
      [2, l2],
    ] as const) {
      const { slots } = lineupView(players, n);
      expect([slots.LW, slots.C, slots.RW, slots.LD, slots.RD]).toEqual(skaters);
    }
  });

  it("keeps the same goaltender for every line", () => {
    const { players, goalie } = team();
    expect(lineupView(players, 1).slots.G).toBe(goalie);
    expect(lineupView(players, 2).slots.G).toBe(goalie);
  });

  it("leaves a slot empty rather than filling it from another line or the bench", () => {
    const { players, l1 } = team();
    const withoutC = players.filter((p) => p !== l1[1]);
    expect(lineupView(withoutC, 1).slots.C).toBeUndefined();
  });

  it("does not depend on roster order or jersey numbers", () => {
    const { players, l1 } = team();
    const shuffled = [...players].reverse().map((p) => ({ ...p, jerseyNumber: null }));
    const { slots } = lineupView(shuffled, 1);
    expect([slots.LW, slots.C, slots.RW, slots.LD, slots.RD].map((p) => p?.id)).toEqual(
      l1.map((p) => p.id),
    );
  });
});

describe("numbers and names", () => {
  it("shows a number only when it is confirmed (unconfirmed numbers never reach the client)", () => {
    expect(publicNumber(player({ jerseyNumber: 17 }))).toBe(17);
    expect(publicNumber(player({ jerseyNumber: null }))).toBeNull();
  });

  it("uses the family name on the ice, with an initial only when teammates share it", () => {
    expect(compactName("Samir Mirzoyev")).toBe("Mirzoyev");
    expect(compactName("  Madonna ")).toBe("Madonna");
    const a = player({ fullName: "Milos Krajc" });
    const b = player({ fullName: "David Krajc" });
    const c = player({ fullName: "Rauf Ismailzade" });
    const names = compactNames([a, b, c]);
    expect([names.get(a.id), names.get(b.id), names.get(c.id)]).toEqual([
      "M. Krajc",
      "D. Krajc",
      "Ismailzade",
    ]);
  });

  it("links every player to their existing profile by immutable id", () => {
    expect(playerHref({ id: "cmx1abc" })).toBe("/players/cmx1abc");
    expect(playerHref({ id: "a/b" })).toBe("/players/a%2Fb");
  });
});

describe("full squad", () => {
  it("places every player in exactly one section — none dropped", () => {
    const { players } = team();
    const sections = squadSections(players);
    expect(sections.map((s) => s.section)).toEqual([
      "forwards",
      "defense",
      "goaltenders",
      "reserves",
      "awaiting",
    ]);
    expect(
      sections
        .flatMap((s) => s.players)
        .map((p) => p.id)
        .sort(),
    ).toEqual(players.map((p) => p.id).sort());
  });

  it("keeps unassigned players visible without calling them reserves", () => {
    const { reserve, noLineD, awaiting } = team();
    expect(squadSection(reserve)).toBe("reserves");
    expect(awaiting.map(squadSection)).toEqual(["awaiting", "awaiting"]);
    expect(squadSection(noLineD)).toBe("defense"); // known position, no line: not a reserve
  });

  it("orders each section by line, then slot", () => {
    const { players, l1, l2 } = team();
    const forwards = squadSections(players).find((s) => s.section === "forwards")!.players;
    expect(forwards.map((p) => p.id)).toEqual(
      [...l1.slice(0, 3), ...l2.slice(0, 3)].map((p) => p.id),
    );
  });
});

describe("roster section state", () => {
  it("shows maintenance while unpublished, an empty state for an empty team, else the roster", () => {
    expect(rosterSectionState({ available: false })).toBe("maintenance");
    expect(rosterSectionState({ available: true, data: [] })).toBe("empty");
    expect(rosterSectionState({ available: true, data: [player({})] })).toBe("ready");
  });
});
