import { describe, expect, it } from "vitest";
import { ROSTER_2026_27_DRAFT_V1 } from "./manifests/2026-27-draft-v1";
import { manifestChecksum } from "./plan";
import { RosterValidationError, type ManifestPlayer, type RosterManifest } from "./types";
import {
  parseManifest,
  parseReconciliation,
  summarizeManifest,
  validateManifest,
} from "./validate-manifest";

const manifest = parseManifest(JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V1)));
const byKey = (key: string) => manifest.players.find((p) => p.importKey === key)!;

function withPlayers(change: (players: ManifestPlayer[]) => ManifestPlayer[]): RosterManifest {
  return { ...manifest, players: change(manifest.players.map((p) => ({ ...p }))) };
}
function patch(key: string, fields: Partial<ManifestPlayer>): RosterManifest {
  return withPlayers((players) =>
    players.map((p) => (p.importKey === key ? { ...p, ...fields } : p)),
  );
}

describe("2026-27-draft-v1 dataset acceptance", () => {
  const summary = summarizeManifest(manifest);

  it("is valid", () => expect(validateManifest(manifest)).toEqual([]));

  it("has 50 identities with 50 unique import keys and 49 distinct names", () => {
    expect(summary.totalPlayers).toBe(50);
    expect(new Set(manifest.players.map((p) => p.importKey)).size).toBe(50);
    expect(summary.distinctFullNames).toBe(49);
  });

  it.each([
    ["QAR", 12, 1],
    ["ULD", 13, 1],
    ["GAL", 13, 1],
    ["BUT", 12, 0],
  ])("%s has %i players and %i permanent goaltender(s)", (team, players, goalies) => {
    expect(summary.teams[team]).toMatchObject({ players, goaltenders: goalies });
  });

  it("has 3 goaltenders, 47 non-goaltenders, 3 reserves, 13 confirmed numbers", () => {
    expect(summary).toMatchObject({
      goaltenders: 3,
      nonGoaltenders: 47,
      reserves: 3,
      confirmedNumbers: 13,
      provisionalHints: 2,
    });
    expect(
      manifest.players
        .filter((p) => p.rosterStatus === "RESERVE")
        .map((p) => p.fullName)
        .sort(),
    ).toEqual(["Ellada Gadirova", "Imran Nasibov", "Rustam Huseynli"]);
  });

  it("keeps the two Orkhan Kazimov identities separate", () => {
    const orkhans = manifest.players.filter((p) => p.fullName === "Orkhan Kazimov");
    expect(orkhans.map((p) => [p.importKey, p.jersey?.number, p.position])).toEqual([
      ["azhl-p0015", 7, "RW"],
      ["azhl-p0023", 20, "G"],
    ]);
  });

  it("applies the coach's QARTAL corrections", () => {
    expect(byKey("azhl-p0005")).toMatchObject({
      fullName: "Ismail Yusifli",
      jersey: { number: 8, status: "CONFIRMED" },
      position: "RD",
      line: 1,
    });
    expect(byKey("azhl-p0002")).toMatchObject({
      fullName: "Dobrynya Volkov",
      position: "C",
      line: 1,
    });
    expect(byKey("azhl-p0001")).toMatchObject({
      fullName: "Samir Mirzoyev",
      position: "LW",
      line: 1,
    });
    expect(byKey("azhl-p0007")).toMatchObject({
      fullName: "Elmir Guliyev",
      position: "C",
      line: 2,
    });
    expect(byKey("azhl-p0008")).toMatchObject({
      fullName: "Ismail Hasanzade",
      position: "RW",
      line: 2,
    });
    expect(byKey("azhl-p0012")).toMatchObject({
      fullName: "Imran Nasibov",
      position: "F",
      rosterStatus: "RESERVE",
      line: null,
    });
  });

  it("records Togrul and Rashid Rahimov with correct positions and provisional website numbers", () => {
    expect(byKey("azhl-p0038")).toMatchObject({
      position: "D",
      jersey: { number: 78, status: "PROVISIONAL" },
      line: null,
    });
    expect(byKey("azhl-p0050")).toMatchObject({
      position: "F",
      jersey: { number: 18, status: "PROVISIONAL" },
      line: null,
    });
  });

  it("leaves unknown data unknown", () => {
    expect(byKey("azhl-p0025")).toMatchObject({
      fullName: "Tamerlan Karimov",
      position: null,
      jersey: null,
      line: null,
      rosterStatus: "ACTIVE",
    });
    expect(byKey("azhl-p0024")).toMatchObject({ position: "D", line: null });
    expect(manifest.players.filter((p) => p.position === "G").every((p) => p.shoots === null)).toBe(
      true,
    );
  });

  it("has two complete five-player lines per team", () => {
    for (const team of manifest.teams) {
      for (const line of [1, 2]) {
        const slots = manifest.players
          .filter((p) => p.team === team && p.line === line)
          .map((p) => p.position)
          .sort();
        expect(slots).toEqual(["C", "LD", "LW", "RD", "RW"]);
      }
    }
  });
});

describe("manifest validation rules", () => {
  it.each<[string, RosterManifest, RegExp]>([
    ["duplicate import key", patch("azhl-p0002", { importKey: "azhl-p0001" }), /appears 2 times/],
    [
      "goaltender on a line",
      patch("azhl-p0011", { line: 2 }),
      /goaltenders cannot be on a skater line/,
    ],
    ["reserve on a line", patch("azhl-p0012", { position: "LW", line: 2 }), /reserve cannot hold/],
    [
      "imprecise position on a line",
      patch("azhl-p0001", { position: "F" }),
      /exact skater position/,
    ],
    ["two players in one slot", patch("azhl-p0006", { line: 1 }), /QAR line 1 LW is occupied/],
    [
      "confirmed number collision",
      patch("azhl-p0014", { jersey: { number: 22, status: "CONFIRMED" } }),
      /number conflict: ULD #22/,
    ],
    [
      "hint colliding with a confirmed number",
      patch("azhl-p0025", { jersey: { number: 7, status: "PROVISIONAL" } }),
      /ULD #7/,
    ],
    [
      "undeclared duplicate name",
      patch("azhl-p0026", { fullName: "Nikita Sova" }),
      /duplicate full name "Nikita Sova"/,
    ],
    ["unknown team", patch("azhl-p0026", { team: "XYZ" }), /team XYZ/],
    [
      "count drift",
      withPlayers((p) => p.filter((x) => x.importKey !== "azhl-p0049")),
      /expected 50 players/,
    ],
  ])("rejects %s", (_label, candidate, pattern) => {
    expect(validateManifest(candidate).join("\n")).toMatch(pattern);
  });

  it("does not treat the same number on different teams as a conflict", () => {
    expect(byKey("azhl-p0005").jersey?.number).toBe(8);
    expect(byKey("azhl-p0022").jersey?.number).toBe(8);
  });
});

describe("parseManifest (trust boundary)", () => {
  const raw = () =>
    JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V1)) as Record<string, unknown> & {
      players: Record<string, unknown>[];
    };

  it("rejects fields outside the allowlist", () => {
    const input = raw();
    input.players[0]!.birthDate = "2000-01-01";
    expect(() => parseManifest(input)).toThrow(/unsupported field "birthDate"/);
  });

  it.each([
    ["position", "UNKNOWN"],
    ["shoots", "X"],
    ["line", 5],
    ["jersey", { number: 0, status: "CONFIRMED" }],
    ["jersey", { number: 100, status: "CONFIRMED" }],
    ["jersey", { number: 7, status: "MAYBE" }],
    ["importKey", "samir-mirzoyev"],
    ["fullName", " Samir  Mirzoyev"],
  ])("rejects malformed %s %j", (field, value) => {
    const input = raw();
    input.players[0]![field] = value;
    expect(() => parseManifest(input)).toThrow(RosterValidationError);
  });

  it("rejects a non-object", () =>
    expect(() => parseManifest("nope")).toThrow(RosterValidationError));
});

describe("manifest checksum", () => {
  it("is independent of player order", () => {
    const reordered = { ...manifest, players: [...manifest.players].reverse() };
    expect(manifestChecksum(reordered)).toBe(manifestChecksum(manifest));
  });

  it("changes when content changes", () => {
    expect(manifestChecksum(patch("azhl-p0014", { fullName: "Nurlan Isaev" }))).not.toBe(
      manifestChecksum(manifest),
    );
  });
});

describe("parseReconciliation", () => {
  it("requires evidence for links and reasons for archives", () => {
    expect(() =>
      parseReconciliation({
        datasetVersion: "v",
        season: "2026-27",
        link: [{ playerId: "x", importKey: "azhl-p0005", evidence: "" }],
        archive: [],
      }),
    ).toThrow(/evidence required/);
    expect(() =>
      parseReconciliation({
        datasetVersion: "v",
        season: "2026-27",
        link: [],
        archive: [{ playerId: "x" }],
      }),
    ).toThrow(/reason/);
  });

  it("rejects review scaffolding left in the file", () => {
    expect(() =>
      parseReconciliation({
        datasetVersion: "v",
        season: "2026-27",
        link: [],
        archive: [],
        _review: [],
      }),
    ).toThrow(/unsupported field "_review"/);
  });
});
