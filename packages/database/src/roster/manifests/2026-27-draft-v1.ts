import type { ManifestPlayer, RosterManifest } from "../types";

/**
 * AZHL 2026-27 post-draft roster — dataset `2026-27-draft-v1`.
 *
 * Source precedence (highest first): latest explicit league-coach corrections → official
 * team-line document → original roster from league management → old website (unverified hint
 * only, encoded as PROVISIONAL). Generated demo biographies were never used as a source.
 *
 * Import keys are opaque and permanent: never renumber, reuse or regenerate them. A correction
 * (spelling, number, position, line) is a NEW manifest version with `previousVersion` set to this
 * one — never an edit of this file once it has been applied anywhere (the importer rejects a
 * changed checksum under an applied version).
 *
 * Unresolved items are listed in .claude/player-registry.md ("Outstanding league data"). Private
 * biography data (dates of birth) must never be added here — this repository is public.
 */

const confirmed = (number: number) => ({ number, status: "CONFIRMED" as const });
const provisional = (number: number) => ({ number, status: "PROVISIONAL" as const });

// One row per player keeps each roster reviewable as a table.
// prettier-ignore
const QARTAL: ManifestPlayer[] = [
  // Coach correction: Volkov replaces Mirzoyev at C on line 1; Mirzoyev moves to LW.
  { importKey: "azhl-p0001", fullName: "Samir Mirzoyev", team: "QAR", jersey: null, position: "LW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0002", fullName: "Dobrynya Volkov", team: "QAR", jersey: null, position: "C", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0003", fullName: "Daniil Kobelev", team: "QAR", jersey: null, position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0004", fullName: "Dmitry Kislov", team: "QAR", jersey: null, position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  // Legacy demo database spells this player "Ismail Iusifli" — a reconciliation candidate, not a second person.
  { importKey: "azhl-p0005", fullName: "Ismail Yusifli", team: "QAR", jersey: confirmed(8), position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0006", fullName: "Abdulkarim Abdulaev", team: "QAR", jersey: null, position: "LW", shoots: "R", line: 2, rosterStatus: "ACTIVE" },
  // Coach correction: Guliyev replaces Hasanzade at C on line 2; Hasanzade moves to RW.
  { importKey: "azhl-p0007", fullName: "Elmir Guliyev", team: "QAR", jersey: null, position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0008", fullName: "Ismail Hasanzade", team: "QAR", jersey: null, position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0009", fullName: "Tom Duerden", team: "QAR", jersey: null, position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0010", fullName: "Emil Mammadov", team: "QAR", jersey: null, position: "RD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0011", fullName: "Javid Bayramli", team: "QAR", jersey: null, position: "G", shoots: null, line: null, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0012", fullName: "Imran Nasibov", team: "QAR", jersey: null, position: "F", shoots: "L", line: null, rosterStatus: "RESERVE" },
];

// All twelve supplied ULDUZ numbers are confirmed by the coach. The coach's number list spells
// "Isaev"; the original roster's "Isayev" is retained provisionally (documented discrepancy).
// prettier-ignore
const ULDUZ: ManifestPlayer[] = [
  { importKey: "azhl-p0013", fullName: "Roman Matyushenko", team: "ULD", jersey: confirmed(22), position: "LW", shoots: "R", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0014", fullName: "Nurlan Isayev", team: "ULD", jersey: confirmed(99), position: "C", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  // Two different people share this name (confirmed by the coach): #7 RW here, #20 G below. Never merge.
  { importKey: "azhl-p0015", fullName: "Orkhan Kazimov", team: "ULD", jersey: confirmed(7), position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0016", fullName: "Kamran Isayev", team: "ULD", jersey: confirmed(27), position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0017", fullName: "Galib Mammadov", team: "ULD", jersey: confirmed(43), position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0018", fullName: "Tarlan Mustafayev", team: "ULD", jersey: confirmed(9), position: "LW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0019", fullName: "Eldar Artemyev", team: "ULD", jersey: confirmed(77), position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0020", fullName: "Anar Guseynov", team: "ULD", jersey: confirmed(79), position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0021", fullName: "Tamerlan Gurbanov", team: "ULD", jersey: confirmed(37), position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0022", fullName: "Alexander Mitin", team: "ULD", jersey: confirmed(8), position: "RD", shoots: "R", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0023", fullName: "Orkhan Kazimov", team: "ULD", jersey: confirmed(20), position: "G", shoots: null, line: null, rosterStatus: "ACTIVE" },
  // Defenseman; side and line unknown.
  { importKey: "azhl-p0024", fullName: "Ramal Mammadov", team: "ULD", jersey: confirmed(13), position: "D", shoots: "L", line: null, rosterStatus: "ACTIVE" },
  // Position and number unknown. Not the same person as Tamerlan Gurbanov.
  { importKey: "azhl-p0025", fullName: "Tamerlan Karimov", team: "ULD", jersey: null, position: null, shoots: "R", line: null, rosterStatus: "ACTIVE" },
];

// prettier-ignore
const GALA: ManifestPlayer[] = [
  { importKey: "azhl-p0026", fullName: "Milos Krajc", team: "GAL", jersey: null, position: "LW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0027", fullName: "Rauf Ismailzade", team: "GAL", jersey: null, position: "C", shoots: "R", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0028", fullName: "David Krajc", team: "GAL", jersey: null, position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0029", fullName: "Nikita Sova", team: "GAL", jersey: null, position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0030", fullName: "Zaur Mamedaliyev", team: "GAL", jersey: null, position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0031", fullName: "Kanan Hasanov", team: "GAL", jersey: null, position: "LW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0032", fullName: "Kanan Niftaliyev", team: "GAL", jersey: null, position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0033", fullName: "Anna Litvak", team: "GAL", jersey: null, position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0034", fullName: "Ismail Karimli", team: "GAL", jersey: null, position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0035", fullName: "Elmar Chingizi", team: "GAL", jersey: null, position: "RD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0036", fullName: "Ilkin Gambarov", team: "GAL", jersey: null, position: "G", shoots: null, line: null, rosterStatus: "ACTIVE" },
  // Confirmed reserve; exact position unknown.
  { importKey: "azhl-p0037", fullName: "Rustam Huseynli", team: "GAL", jersey: null, position: null, shoots: "R", line: null, rosterStatus: "RESERVE" },
  // Defenseman (the old website's "forward" was wrong). #78 is from the old website — unverified.
  { importKey: "azhl-p0038", fullName: "Togrul Rahimov", team: "GAL", jersey: provisional(78), position: "D", shoots: "L", line: null, rosterStatus: "ACTIVE" },
];

// As of v1, BUTA had no permanent goaltender (a goaltender from a team that isn't BUTA's opponent
// was assigned per match); v2 adds BUTA's assigned goaltender. Never add a placeholder here.
// prettier-ignore
const BUTA: ManifestPlayer[] = [
  { importKey: "azhl-p0039", fullName: "Alexander Blinov", team: "BUT", jersey: null, position: "LW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0040", fullName: "Marat Askerov", team: "BUT", jersey: null, position: "C", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0041", fullName: "Andrey Karmanov", team: "BUT", jersey: null, position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0042", fullName: "Mikhail Nazarov", team: "BUT", jersey: null, position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0043", fullName: "Ziyad Nazirov", team: "BUT", jersey: null, position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0044", fullName: "Aydar Garifov", team: "BUT", jersey: null, position: "LW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0045", fullName: "Valeriy Voronin", team: "BUT", jersey: null, position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0046", fullName: "Oleg Gnetnev", team: "BUT", jersey: null, position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0047", fullName: "Illia Rapoport", team: "BUT", jersey: null, position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0048", fullName: "Viacheslav Sabaev", team: "BUT", jersey: null, position: "RD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  // Confirmed reserve; exact position unknown.
  { importKey: "azhl-p0049", fullName: "Ellada Gadirova", team: "BUT", jersey: null, position: null, shoots: "L", line: null, rosterStatus: "RESERVE" },
  // Forward; exact position and line unknown. #18 is from the old website — unverified.
  { importKey: "azhl-p0050", fullName: "Rashid Rahimov", team: "BUT", jersey: provisional(18), position: "F", shoots: "R", line: null, rosterStatus: "ACTIVE" },
];

export const ROSTER_2026_27_DRAFT_V1 = {
  version: "2026-27-draft-v1",
  previousVersion: null,
  league: "azhl",
  season: "2026-27",
  teams: ["QAR", "ULD", "GAL", "BUT"],
  allowedDuplicateNames: [
    {
      fullName: "Orkhan Kazimov",
      importKeys: ["azhl-p0015", "azhl-p0023"],
      evidence:
        "League coach confirmed two separate ULDUZ players: #7 right wing and #20 goaltender.",
    },
  ],
  expectations: {
    totalPlayers: 50,
    distinctFullNames: 49,
    goaltenders: 3,
    nonGoaltenders: 47,
    reserves: 3,
    confirmedNumbers: 13,
    completeLinesPerTeam: 2,
    teams: {
      QAR: { players: 12, goaltenders: 1 },
      ULD: { players: 13, goaltenders: 1 },
      GAL: { players: 13, goaltenders: 1 },
      BUT: { players: 12, goaltenders: 0 },
    },
  },
  players: [...QARTAL, ...ULDUZ, ...GALA, ...BUTA],
} satisfies RosterManifest;
