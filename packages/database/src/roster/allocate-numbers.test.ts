import { describe, expect, it } from "vitest";
import { resolveTeamNumbers, type NumberRequest } from "./allocate-numbers";

const req = (
  key: string,
  current: NumberRequest["current"] = null,
  asserted: NumberRequest["asserted"] = null,
): NumberRequest => ({ key, current, asserted });
const numbers = (requests: NumberRequest[]) =>
  Object.fromEntries(
    resolveTeamNumbers("T", requests).resolutions.map((r) => [
      r.key,
      `${r.number}${r.status === "CONFIRMED" ? "C" : "P"}`,
    ]),
  );

describe("resolveTeamNumbers", () => {
  it("allocates the lowest free numbers in import-key order, around confirmed numbers", () => {
    expect(
      numbers([req("k3"), req("k1", null, { number: 2, status: "CONFIRMED" }), req("k2")]),
    ).toEqual({ k1: "2C", k2: "1P", k3: "3P" });
  });

  it("is independent of input order", () => {
    const requests = [
      req("a"),
      req("b", null, { number: 1, status: "CONFIRMED" }),
      req("c", null, { number: 5, status: "PROVISIONAL" }),
      req("d"),
    ];
    expect(numbers([...requests].reverse())).toEqual(numbers(requests));
  });

  it("honours a provisional hint when free and falls back with a reason when not", () => {
    const { resolutions } = resolveTeamNumbers("T", [
      req("a", null, { number: 78, status: "PROVISIONAL" }),
      req("b", null, { number: 78, status: "CONFIRMED" }),
    ]);
    expect(resolutions.find((r) => r.key === "b")).toMatchObject({
      number: 78,
      status: "CONFIRMED",
    });
    expect(resolutions.find((r) => r.key === "a")).toMatchObject({
      number: 1,
      status: "PROVISIONAL",
      source: "ALLOCATED",
      reason: expect.stringMatching(/hint #78 unavailable/),
    });
    expect(numbers([req("a", null, { number: 78, status: "PROVISIONAL" })])).toEqual({ a: "78P" });
  });

  it("keeps numbers already held, so a re-run never reshuffles", () => {
    const first = resolveTeamNumbers("T", [req("a"), req("b"), req("c")]).resolutions;
    const rerun = resolveTeamNumbers(
      "T",
      first.map((r) => req(r.key, { number: r.number, status: r.status })),
    ).resolutions;
    expect(rerun.map((r) => [r.key, r.number, r.source])).toEqual(
      first.map((r) => [r.key, r.number, "KEPT"]),
    );
  });

  it("never overwrites a held confirmed number with a provisional hint", () => {
    expect(
      numbers([
        req("a", { number: 9, status: "CONFIRMED" }, { number: 78, status: "PROVISIONAL" }),
      ]),
    ).toEqual({ a: "9C" });
  });

  it("lets a confirmed number displace a provisional one and records why", () => {
    const { resolutions, conflicts } = resolveTeamNumbers("T", [
      req("a", { number: 1, status: "PROVISIONAL" }),
      req("b", { number: 2, status: "PROVISIONAL" }, { number: 1, status: "CONFIRMED" }),
    ]);
    expect(conflicts).toEqual([]);
    expect(resolutions).toEqual([
      {
        key: "a",
        number: 2,
        status: "PROVISIONAL",
        source: "ALLOCATED",
        reason: "provisional #1 displaced by confirmed #1 of b",
      },
      { key: "b", number: 1, status: "CONFIRMED", source: "CONFIRMED", reason: null },
    ]);
  });

  it("supports swapping two confirmed numbers", () => {
    expect(
      numbers([
        req("a", { number: 22, status: "CONFIRMED" }, { number: 99, status: "CONFIRMED" }),
        req("b", { number: 99, status: "CONFIRMED" }, { number: 22, status: "CONFIRMED" }),
      ]),
    ).toEqual({
      a: "99C",
      b: "22C",
    });
  });

  it("rejects a confirmed-confirmed conflict", () => {
    const { conflicts } = resolveTeamNumbers("T", [
      req("a", { number: 7, status: "CONFIRMED" }),
      req("b", null, { number: 7, status: "CONFIRMED" }),
    ]);
    expect(conflicts).toEqual(["T #7: newly confirmed for b but already confirmed for a"]);
    expect(
      resolveTeamNumbers("T", [
        req("a", null, { number: 7, status: "CONFIRMED" }),
        req("b", null, { number: 7, status: "CONFIRMED" }),
      ]).conflicts,
    ).toHaveLength(1);
  });

  it("reports exhaustion instead of inventing an out-of-range number", () => {
    const full = Array.from({ length: 99 }, (_, i) =>
      req(`k${String(i).padStart(3, "0")}`, { number: i + 1, status: "CONFIRMED" }),
    );
    expect(resolveTeamNumbers("T", [...full, req("zzz")]).conflicts).toEqual([
      "T: no free number left for zzz",
    ]);
  });

  describe("numbers held by memberships the operation doesn't position (AZHL-001-10)", () => {
    const reserved = new Map([
      [1, "membership m1 (azhl-p0900, archived)"],
      [3, "membership m3 (unkeyed player)"],
    ]);

    it("never allocates or hints onto a reserved number", () => {
      const { resolutions, conflicts } = resolveTeamNumbers(
        "T",
        [req("a"), req("b", null, { number: 3, status: "PROVISIONAL" }), req("c")],
        reserved,
      );
      expect(conflicts).toEqual([]);
      expect(Object.fromEntries(resolutions.map((r) => [r.key, r.number]))).toEqual({
        a: 2,
        b: 4,
        c: 5,
      });
      expect(resolutions.find((r) => r.key === "b")!.reason).toMatch(/held by membership m3/);
    });

    it("makes confirming a reserved number an explicit conflict", () => {
      expect(
        resolveTeamNumbers("T", [req("a", null, { number: 1, status: "CONFIRMED" })], reserved)
          .conflicts,
      ).toEqual([
        "T #1: confirmed for a but still held by membership m1 (azhl-p0900, archived), which this operation does not update",
      ]);
    });

    it("still swaps and rotates around reserved numbers", () => {
      const { resolutions, conflicts } = resolveTeamNumbers(
        "T",
        [
          req("a", { number: 10, status: "CONFIRMED" }, { number: 20, status: "CONFIRMED" }),
          req("b", { number: 20, status: "CONFIRMED" }, { number: 30, status: "CONFIRMED" }),
          req("c", { number: 30, status: "PROVISIONAL" }, { number: 10, status: "CONFIRMED" }),
        ],
        reserved,
      );
      expect(conflicts).toEqual([]);
      expect(resolutions.map((r) => r.number)).toEqual([20, 30, 10]);
    });

    it("counts reserved numbers towards exhaustion", () => {
      const full = new Map(Array.from({ length: 99 }, (_, i) => [i + 1, `membership m${i + 1}`]));
      expect(resolveTeamNumbers("T", [req("a")], full).conflicts).toEqual([
        "T: no free number left for a",
      ]);
    });
  });
});
