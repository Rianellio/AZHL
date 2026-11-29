import type { RinkSlot } from "@/lib/roster";

/**
 * Percentage-based tile centres within the half-rink diagram (components/league/rink-roster.tsx),
 * a lineup formation — not player tracking. The view looks up the ice from behind the team's own
 * goal: centre line at the top, own goal at the bottom, so the left wing / left defence are on the
 * viewer's left. Rows: LW–C–RW, then LD–RD, then G in front of the crease.
 */
export const RINK_SLOT_POSITION: Record<RinkSlot, { left: number; top: number }> = {
  LW: { left: 20, top: 17 },
  C: { left: 50, top: 14 },
  RW: { left: 80, top: 17 },
  LD: { left: 30, top: 44 },
  RD: { left: 70, top: 44 },
  // Above the crease (which starts at ~83%), so the label never sits on the crease markings.
  G: { left: 50, top: 70 },
};

/** Half-rink geometry in tenths of a foot (85 ft wide, centre line → end boards 100 ft). */
export const HALF_RINK = { width: 850, height: 1000 } as const;

/** The ice colour behind the tiles (the lightest stop of the rink's gradient — the worst case). */
export const RINK_ICE = "#11151b";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/**
 * A team's official accent, lightened toward white only as far as needed to reach `minimum`
 * contrast (WCAG non-text contrast, 3:1) against the ice — so a dark accent such as ULDUZ's blue
 * keeps its hue but stays visible on the rink. Accents that already pass are returned unchanged.
 */
export function legibleAccent(accent: string, background = RINK_ICE, minimum = 3): string {
  if (!/^#[0-9a-f]{6}$/i.test(accent)) return accent;
  const mix = (weight: number) =>
    `#${[1, 3, 5]
      .map((i) => {
        const c = parseInt(accent.slice(i, i + 2), 16);
        return Math.round(c + (255 - c) * weight)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")}`;
  for (let weight = 0; weight <= 1; weight += 0.02) {
    const candidate = weight === 0 ? accent : mix(weight);
    if (contrastRatio(candidate, background) >= minimum) return candidate;
  }
  return "#ffffff";
}
