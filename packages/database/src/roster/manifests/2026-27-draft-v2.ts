import type { ManifestPlayer, RosterManifest } from "../types";

/**
 * AZHL 2026-27 roster — dataset `2026-27-draft-v2`, successor of `2026-27-draft-v1`
 * (AZHL-001-D2). Applied on top of v1 by the reviewed importer: fields this file leaves exactly
 * as v1 had them are not re-asserted, so approved later corrections are kept (see
 * mergeSuccessorManifest). Never edit this file once v2 has been applied anywhere — a further
 * correction is a new version with `previousVersion: "2026-27-draft-v2"`.
 *
 * Changes from v1 (AZHL-001-D2 official roster update, 2026-11-29):
 *   * confirmed jersey numbers for QARTAL (11), GALA (12) and BUTA (11); ULDUZ keeps its twelve
 *     confirmed numbers unchanged;
 *   * five new players, azhl-p0051 … azhl-p0055, each with only the facts supplied — unknown
 *     position, number, handedness and line stay unknown (the importer gives a missing number a
 *     PROVISIONAL placeholder that is never shown publicly), and nobody is classified a reserve;
 *   * BUTA now has an assigned goaltender (azhl-p0051).
 *
 * Unchanged from v1: every identity, name, team, position, handedness, line and reserve status
 * of the 50 v1 players. Togrul Rahimov and Rashid Rahimov keep their unverified (provisional)
 * numbers. Private biography data (dates of birth) never belongs here — it is loaded with
 * `roster:private-metadata`; this repository is public.
 */

const confirmed = (number: number) => ({ number, status: "CONFIRMED" as const });
const provisional = (number: number) => ({ number, status: "PROVISIONAL" as const });

// prettier-ignore
const QARTAL: ManifestPlayer[] = [
  { importKey: "azhl-p0001", fullName: "Samir Mirzoyev", team: "QAR", jersey: confirmed(37), position: "LW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0002", fullName: "Dobrynya Volkov", team: "QAR", jersey: confirmed(17), position: "C", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0003", fullName: "Daniil Kobelev", team: "QAR", jersey: confirmed(22), position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0004", fullName: "Dmitry Kislov", team: "QAR", jersey: confirmed(13), position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0005", fullName: "Ismail Yusifli", team: "QAR", jersey: confirmed(8), position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0006", fullName: "Abdulkarim Abdulaev", team: "QAR", jersey: confirmed(27), position: "LW", shoots: "R", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0007", fullName: "Elmir Guliyev", team: "QAR", jersey: confirmed(33), position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0008", fullName: "Ismail Hasanzade", team: "QAR", jersey: confirmed(77), position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0009", fullName: "Tom Duerden", team: "QAR", jersey: confirmed(99), position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0010", fullName: "Emil Mammadov", team: "QAR", jersey: confirmed(7), position: "RD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0011", fullName: "Javid Bayramli", team: "QAR", jersey: confirmed(70), position: "G", shoots: null, line: null, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0012", fullName: "Imran Nasibov", team: "QAR", jersey: null, position: "F", shoots: "L", line: null, rosterStatus: "RESERVE" },
  // New in v2. Only name and team are known.
  { importKey: "azhl-p0053", fullName: "Nadir Mutallimov", team: "QAR", jersey: null, position: null, shoots: null, line: null, rosterStatus: "ACTIVE" },
  // New in v2. Team per the coach's latest suggestion; nothing else is known.
  { importKey: "azhl-p0055", fullName: "Jamal Amirbayov", team: "QAR", jersey: null, position: null, shoots: null, line: null, rosterStatus: "ACTIVE" },
];

// ULDUZ: all twelve v1 numbers stay as confirmed in v1 (unchanged rows are not re-asserted).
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
  { importKey: "azhl-p0024", fullName: "Ramal Mammadov", team: "ULD", jersey: confirmed(13), position: "D", shoots: "L", line: null, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0025", fullName: "Tamerlan Karimov", team: "ULD", jersey: null, position: null, shoots: "R", line: null, rosterStatus: "ACTIVE" },
  // New in v2. Left-handed; position, number and line unknown.
  { importKey: "azhl-p0052", fullName: "Tarlan Cavanshirli", team: "ULD", jersey: null, position: null, shoots: "L", line: null, rosterStatus: "ACTIVE" },
];

// prettier-ignore
const GALA: ManifestPlayer[] = [
  { importKey: "azhl-p0026", fullName: "Milos Krajc", team: "GAL", jersey: confirmed(19), position: "LW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0027", fullName: "Rauf Ismailzade", team: "GAL", jersey: confirmed(17), position: "C", shoots: "R", line: 1, rosterStatus: "ACTIVE" },
  // Alternate captain ("A"), per the AZHL-001-D2 roster update. Recorded as a documented fact
  // only — the roster model has no captaincy field (see .claude/player-registry.md).
  { importKey: "azhl-p0028", fullName: "David Krajc", team: "GAL", jersey: confirmed(79), position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0029", fullName: "Nikita Sova", team: "GAL", jersey: confirmed(37), position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0030", fullName: "Zaur Mamedaliyev", team: "GAL", jersey: confirmed(10), position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0031", fullName: "Kanan Hasanov", team: "GAL", jersey: confirmed(8), position: "LW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0032", fullName: "Kanan Niftaliyev", team: "GAL", jersey: confirmed(77), position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0033", fullName: "Anna Litvak", team: "GAL", jersey: confirmed(13), position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0034", fullName: "Ismail Karimli", team: "GAL", jersey: confirmed(9), position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0035", fullName: "Elmar Chingizi", team: "GAL", jersey: confirmed(27), position: "RD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0036", fullName: "Ilkin Gambarov", team: "GAL", jersey: confirmed(20), position: "G", shoots: null, line: null, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0037", fullName: "Rustam Huseynli", team: "GAL", jersey: confirmed(70), position: null, shoots: "R", line: null, rosterStatus: "RESERVE" },
  // #78 is still the old website's unverified number.
  { importKey: "azhl-p0038", fullName: "Togrul Rahimov", team: "GAL", jersey: provisional(78), position: "D", shoots: "L", line: null, rosterStatus: "ACTIVE" },
  // New in v2. Only name and team are known.
  { importKey: "azhl-p0054", fullName: "Kanan Bayramov", team: "GAL", jersey: null, position: null, shoots: null, line: null, rosterStatus: "ACTIVE" },
];

// BUTA now has an assigned goaltender (azhl-p0051). The earlier arrangement — a goaltender from
// a team that isn't BUTA's opponent assigned per match — has not been explicitly cancelled; it is
// a game-lineup matter and never changes anyone's season membership.
// prettier-ignore
const BUTA: ManifestPlayer[] = [
  { importKey: "azhl-p0039", fullName: "Alexander Blinov", team: "BUT", jersey: confirmed(17), position: "LW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0040", fullName: "Marat Askerov", team: "BUT", jersey: confirmed(33), position: "C", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0041", fullName: "Andrey Karmanov", team: "BUT", jersey: confirmed(79), position: "RW", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0042", fullName: "Mikhail Nazarov", team: "BUT", jersey: confirmed(27), position: "LD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0043", fullName: "Ziyad Nazirov", team: "BUT", jersey: confirmed(8), position: "RD", shoots: "L", line: 1, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0044", fullName: "Aydar Garifov", team: "BUT", jersey: confirmed(13), position: "LW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0045", fullName: "Valeriy Voronin", team: "BUT", jersey: confirmed(9), position: "C", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0046", fullName: "Oleg Gnetnev", team: "BUT", jersey: confirmed(43), position: "RW", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0047", fullName: "Illia Rapoport", team: "BUT", jersey: confirmed(99), position: "LD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0048", fullName: "Viacheslav Sabaev", team: "BUT", jersey: confirmed(7), position: "RD", shoots: "L", line: 2, rosterStatus: "ACTIVE" },
  { importKey: "azhl-p0049", fullName: "Ellada Gadirova", team: "BUT", jersey: confirmed(19), position: null, shoots: "L", line: null, rosterStatus: "RESERVE" },
  // #18 is still the old website's unverified number.
  { importKey: "azhl-p0050", fullName: "Rashid Rahimov", team: "BUT", jersey: provisional(18), position: "F", shoots: "R", line: null, rosterStatus: "ACTIVE" },
  // New in v2. Goaltender; handedness and number unknown.
  { importKey: "azhl-p0051", fullName: "Abucamal Mammadaliyev", team: "BUT", jersey: null, position: "G", shoots: null, line: null, rosterStatus: "ACTIVE" },
];

export const ROSTER_2026_27_DRAFT_V2 = {
  version: "2026-27-draft-v2",
  previousVersion: "2026-27-draft-v1",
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
    totalPlayers: 55,
    distinctFullNames: 54,
    goaltenders: 4,
    nonGoaltenders: 51,
    reserves: 3,
    confirmedNumbers: 46,
    completeLinesPerTeam: 2,
    teams: {
      QAR: { players: 14, goaltenders: 1 },
      ULD: { players: 14, goaltenders: 1 },
      GAL: { players: 14, goaltenders: 1 },
      BUT: { players: 13, goaltenders: 1 },
    },
  },
  players: [...QARTAL, ...ULDUZ, ...GALA, ...BUTA],
} satisfies RosterManifest;
