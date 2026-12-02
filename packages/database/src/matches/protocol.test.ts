import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseCalendarFile } from "./calendar";
import { clockToSeconds, parseProtocol, protocolChecksum } from "./protocol";
import { MatchValidationError, type ProtocolFile } from "./types";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
export const DEC1_PROTOCOL_PATH = path.join(
  DATA,
  "protocols",
  "2026-27-reg-qar-uld-20261201-v1.json",
);
const raw = () => JSON.parse(readFileSync(DEC1_PROTOCOL_PATH, "utf8")) as Record<string, any>;

function problemsOf(input: unknown): string[] {
  try {
    parseProtocol(input);
    return [];
  } catch (error) {
    if (error instanceof MatchValidationError) return [...error.problems];
    throw error;
  }
}

describe("AZHL-003 match protocol validation", () => {
  it("accepts the official 2026-12-01 QARTAL–ULDUZ protocol with the expected totals", () => {
    const p: ProtocolFile = parseProtocol(raw());
    const goals = p.events.filter((e) => e.type === "GOAL");
    const penalties = p.events.filter((e) => e.type === "PENALTY");
    expect(p.game).toEqual({
      stage: "REGULAR_SEASON",
      home: "QAR",
      away: "ULD",
      start: "2026-12-01T21:45:00+04:00",
    });
    expect(goals).toHaveLength(9);
    expect(goals.filter((g) => g.team === "QAR")).toHaveLength(5);
    expect(goals.filter((g) => g.team === "ULD")).toHaveLength(4);
    expect(goals.reduce((n, g) => n + (g.type === "GOAL" ? g.assists.length : 0), 0)).toBe(11);
    expect(penalties).toHaveLength(1);
    expect(penalties.reduce((n, e) => n + (e.type === "PENALTY" ? e.minutes : 0), 0)).toBe(2);
    expect(goals.filter((g) => g.type === "GOAL" && g.strength === "POWER_PLAY")).toHaveLength(1);
    expect(p.result).toMatchObject({
      home: 5,
      away: 4,
      decidedBy: "REGULATION",
      shots: { home: 29, away: 15 },
    });
    expect(p.participants).toBeNull(); // the poster has no lineup — attendance is never inferred
  });

  it("keeps cumulative clocks (period 2 goal at 23:10 = 1390 s)", () => {
    const p = parseProtocol(raw());
    const goal = p.events.find((e) => e.clock === "23:10")!;
    expect(goal.period).toBe(2);
    expect(clockToSeconds(goal.clock)).toBe(1390);
  });

  it("checksums content, not formatting or key order", () => {
    const a = parseProtocol(raw());
    const reordered = Object.fromEntries(Object.entries(raw()).reverse());
    expect(protocolChecksum(parseProtocol(reordered))).toBe(protocolChecksum(a));
  });

  it("rejects a self-assist", () => {
    const input = raw();
    input.events[1].assists = [input.events[1].player];
    expect(problemsOf(input).join()).toMatch(/cannot assist their own goal/);
  });

  it("rejects a duplicate assist", () => {
    const input = raw();
    input.events[3].assists = [input.events[3].assists[0], input.events[3].assists[0]];
    expect(problemsOf(input).join()).toMatch(/duplicate assist/);
  });

  it("rejects more than two assists", () => {
    const input = raw();
    input.events[3].assists.push({ importKey: "azhl-p0003", number: 22 });
    expect(problemsOf(input).join()).toMatch(/at most two/);
  });

  it("rejects a clock outside its period and a malformed clock", () => {
    const input = raw();
    input.events[0].clock = "21:00"; // period 1
    expect(problemsOf(input).join()).toMatch(/outside period 1/);
    const bad = raw();
    bad.events[0].clock = "0:22";
    expect(problemsOf(bad).join()).toMatch(/MM:SS/);
  });

  it("rejects overtime periods (no overtime in AZHL)", () => {
    const input = raw();
    input.events[9].period = 4;
    expect(problemsOf(input).join()).toMatch(/period must be 1, 2 or 3/);
  });

  it("rejects events out of chronological order", () => {
    const input = raw();
    [input.events[0], input.events[1]] = [input.events[1], input.events[0]];
    expect(problemsOf(input).join()).toMatch(/chronological/);
  });

  it("rejects a duplicated event", () => {
    const input = raw();
    input.events.splice(1, 0, structuredClone(input.events[1]));
    input.result.home = 6;
    input.result.periods.home = [3, 3, 0];
    expect(problemsOf(input).join()).toMatch(/duplicate event/);
  });

  it("rejects period scores that disagree with the goal events or the final score", () => {
    const input = raw();
    input.result.periods.home = [3, 2, 0];
    const problems = problemsOf(input).join();
    expect(problems).toMatch(/disagree with result.periods/);
    const final = raw();
    final.result.home = 6;
    expect(problemsOf(final).join()).toMatch(/sum of the period scores/);
  });

  it("rejects a regulation tie and an inconsistent shootout", () => {
    const tie = raw();
    tie.result = { ...tie.result, home: 4, away: 4, periods: { home: [2, 2, 0], away: [2, 1, 1] } };
    expect(problemsOf(tie).join()).toMatch(/cannot be a tie/);
    const so = raw();
    so.result = { ...so.result, decidedBy: "SHOOTOUT", shootout: { home: 1, away: 2 } };
    expect(problemsOf(so).join()).toMatch(/shootout/);
  });

  it("rejects a power-play goal with no opposing penalty in force", () => {
    const input = raw();
    input.events[1].strength = "POWER_PLAY"; // 07:35, nobody in the box
    expect(problemsOf(input).join()).toMatch(/power-play goal without an opposing penalty/);
  });

  it("rejects a player on both teams or with two numbers, and a number shared by two players", () => {
    const team = raw();
    team.events[0].assists = [{ importKey: "azhl-p0002", number: 17 }]; // QAR's Volkov assisting ULD
    expect(problemsOf(team).join()).toMatch(/appears as both/);
    const shared = raw();
    // Duerden (in no other event) credited with #33 — Guliyev's number in the same event.
    shared.events[1].assists = [{ importKey: "azhl-p0009", number: 33 }];
    expect(problemsOf(shared).join()).toMatch(/claimed by both/);
  });

  it("rejects an invalid penalty", () => {
    const input = raw();
    input.events[2].minutes = 0;
    input.events[2].infraction = "";
    const problems = problemsOf(input).join();
    expect(problems).toMatch(/minutes must be/);
    expect(problems).toMatch(/infraction required/);
  });

  it("requires lineup consistency when participants are given", () => {
    const input = raw();
    input.participants = [{ importKey: "azhl-p0001", number: 37, team: "QAR", role: "SKATER" }];
    const problems = problemsOf(input).join();
    expect(problems).toMatch(/no lineup for ULD/);
    expect(problems).toMatch(/not in the QAR lineup/);
  });

  it("accepts the reviewed calendar reconciliation file", () => {
    const file = parseCalendarFile(
      JSON.parse(readFileSync(path.join(DATA, "2026-27-calendar-001.json"), "utf8")),
    );
    const count = (action: string) => file.entries.filter((e) => e.action === action).length;
    expect([count("VOID"), count("CONFIRM"), count("UNCONFIRM")]).toEqual([12, 1, 23]);
    expect(file.entries.find((e) => e.action === "CONFIRM")).toMatchObject({
      matchNumber: 13,
      date: "2026-12-01",
      home: "QAR",
      away: "ULD",
      start: "2026-12-01T21:45:00+04:00",
    });
  });
});
