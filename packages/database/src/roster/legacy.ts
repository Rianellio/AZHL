/**
 * Evidence helpers for legacy-record reconciliation. Nothing here is ever used as an automatic
 * rule: name similarity and generated-name patterns only produce hints in the dry-run report.
 * Every link or archive decision comes from the operator-reviewed reconciliation file.
 */

// Name lists of the pre-AZHL-001 seed's demo-player generator (packages/database/prisma/seed.ts
// at 3c02b75). A match means "could have been generated", not "is fake".
const LEGACY_FIRST_NAMES = new Set([
  "Ali",
  "Elvin",
  "Ruslan",
  "Tural",
  "Kamran",
  "Rashad",
  "Farid",
  "Anar",
  "Elnur",
  "Vusal",
  "Emin",
  "Nihat",
  "Samir",
  "Elshan",
  "Murad",
  "Nicat",
  "Tofig",
  "Ilkin",
  "Aykhan",
  "Vugar",
  "Fuad",
  "Ceyhun",
  "Namig",
]);
const LEGACY_LAST_NAMES = new Set([
  "Muradov",
  "Zamanov",
  "Hasanov",
  "Ibrahimov",
  "Quliyev",
  "Mammadov",
  "Aliyev",
  "Huseynov",
  "Ismayilov",
  "Karimov",
  "Rzayev",
  "Abbasov",
  "Nagiyev",
  "Suleymanov",
  "Ahmadov",
  "Jafarov",
  "Guliyev",
  "Talibov",
  "Orujov",
  "Bagirov",
  "Hajiyev",
  "Aghayev",
  "Novruzov",
  "Sadigov",
]);

export function looksLikeLegacyGeneratedName(fullName: string): boolean {
  const parts = fullName.split(" ");
  return (
    parts.length === 2 && LEGACY_FIRST_NAMES.has(parts[0]!) && LEGACY_LAST_NAMES.has(parts[1]!)
  );
}

function normalize(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ə/g, "e")
    .replace(/[^a-z ]/g, "")
    .trim();
}

function levenshtein(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j]!;
      previous[j] = Math.min(
        previous[j]! + 1,
        previous[j - 1]! + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[b.length]!;
}

/** Same or near-same spelling (e.g. Iusifli / Yusifli, Isaev / Isayev). Hint only. */
export function nameSimilarity(a: string, b: string): { similar: boolean; distance: number } {
  const distance = levenshtein(normalize(a), normalize(b));
  return { similar: distance <= 2, distance };
}
