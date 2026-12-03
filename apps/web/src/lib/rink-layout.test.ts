import { describe, expect, it } from "vitest";
import { RINK_ICE, contrastRatio, legibleAccent } from "./rink-layout";

describe("legibleAccent", () => {
  it("leaves official accents that are already visible on the ice unchanged", () => {
    expect(legibleAccent("#C9A24B")).toBe("#C9A24B"); // GALA gold
    expect(legibleAccent("#1F7A4D")).toBe("#1F7A4D"); // BUTA green
  });

  it("lightens a dark accent just enough for 3:1 against the ice, keeping its hue", () => {
    const ulduz = legibleAccent("#2C4A8C");
    expect(contrastRatio("#2C4A8C", RINK_ICE)).toBeLessThan(3);
    expect(contrastRatio(ulduz, RINK_ICE)).toBeGreaterThanOrEqual(3);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(ulduz.slice(i, i + 2), 16));
    expect(b).toBeGreaterThan(g!); // still blue-dominant
    expect(g).toBeGreaterThan(r!);
    expect(contrastRatio(ulduz, RINK_ICE)).toBeLessThan(3.5); // not washed out
  });

  it("passes through anything that isn't a plain hex colour", () => {
    expect(legibleAccent("var(--x)")).toBe("var(--x)");
  });
});
