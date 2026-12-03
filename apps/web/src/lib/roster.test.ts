import { describe, expect, it } from "vitest";
import type { PlayerSummaryDTO } from "@azhl/types";
import { compareRosterOrder, officialLineup, permanentGoaltenders, positionGroup } from "./roster";

let seq = 0;
function player(fields: Partial<PlayerSummaryDTO>): PlayerSummaryDTO {
  seq++;
  return {
    id: `p${seq}`,
    fullName: `Fictional Player ${seq}`,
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

describe("positionGroup", () => {
  it.each([
    ["G", "goaltenders"],
    ["D", "defense"],
    ["LD", "defense"],
    ["RD", "defense"],
    ["F", "forwards"],
    ["LW", "forwards"],
    ["C", "forwards"],
    ["RW", "forwards"],
    [null, "unknown"],
  ] as const)("%s → %s", (position, group) => expect(positionGroup(position)).toBe(group));
});

describe("officialLineup", () => {
  const line1 = (["LW", "C", "RW", "LD", "RD"] as const).map((position) =>
    player({ position, line: 1 }),
  );

  it("places only the players the league assigned to that line", () => {
    const goalie = player({ position: "G" });
    const lineup = officialLineup([...line1, goalie, player({ position: "LW", line: 2 })], 1);
    expect(lineup).toEqual({
      LW: line1[0],
      C: line1[1],
      RW: line1[2],
      LD: line1[3],
      RD: line1[4],
      G: goalie,
    });
  });

  it("never fills a slot with a reserve, an unassigned player or an imprecise position", () => {
    const lineup = officialLineup(
      [
        player({ position: "F", rosterStatus: "RESERVE" }),
        player({ position: "LW" }),
        player({ position: "D" }),
        player({ position: null }),
      ],
      1,
    );
    expect(Object.values(lineup).every((p) => p === undefined)).toBe(true);
  });

  it("leaves the crease empty for a team without a permanent goaltender", () => {
    expect(officialLineup(line1, 1).G).toBeUndefined();
    expect(permanentGoaltenders(line1)).toEqual([]);
  });

  it("does not jersey-number-pick between several goaltenders", () => {
    expect(
      officialLineup(
        [player({ position: "G", jerseyNumber: 1 }), player({ position: "G", jerseyNumber: 30 })],
        1,
      ).G,
    ).toBeUndefined();
  });
});

describe("compareRosterOrder", () => {
  it("orders lines slot by slot, then the rest by group, status and name — two identical names stay distinct", () => {
    const players = [
      player({ fullName: "Same Name", position: "G" }),
      player({ fullName: "Zed", position: null }),
      player({ fullName: "Res", position: "F", rosterStatus: "RESERVE" }),
      player({ fullName: "Same Name", position: "RW", line: 1 }),
      player({ fullName: "L2 LW", position: "LW", line: 2 }),
      player({ fullName: "L1 LW", position: "LW", line: 1 }),
      player({ fullName: "Def", position: "D" }),
      player({ fullName: "Fwd", position: "F" }),
    ];
    const sorted = [...players].sort(compareRosterOrder);
    expect(sorted.map((p) => p.fullName)).toEqual([
      "L1 LW",
      "Same Name",
      "L2 LW",
      "Same Name",
      "Def",
      "Fwd",
      "Res",
      "Zed",
    ]);
    expect(new Set(sorted.map((p) => p.id)).size).toBe(players.length);
  });
});
