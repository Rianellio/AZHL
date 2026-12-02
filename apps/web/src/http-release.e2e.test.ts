import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyProtocolImport,
  applyProtocolPublication,
  parseProtocol,
  planProtocolImport,
  planProtocolPublication,
  type ProtocolFile,
  type PublishAction,
} from "@azhl/database/matches";
import {
  applyPrivateMetadata,
  parsePrivateMetadata,
  setPublicationState,
} from "@azhl/database/roster";
import {
  TEST_TARGET,
  V2,
  createAppIdentities,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type AppIdentities,
  type TestDatabase,
} from "@azhl/database/testing";

/**
 * AZHL-003-R2 release gate: the BUILT application (`next start` on the production build, connected
 * as the restricted web login) across publication transitions, with real HTTP requests for HTML,
 * RSC payloads and the v1 API. Opt-in (`HTTP_RELEASE_CHECK=1`, after `pnpm build`), because it
 * needs the production build and a free local port:
 *
 *   pnpm --filter @azhl/web build
 *   HTTP_RELEASE_CHECK=1 TEST_DATABASE_URL=… pnpm --filter @azhl/web exec vitest run src/http-release.e2e.test.ts
 *
 * Sequence: publish → warm every affected page → correct → verify → withdraw → verify → grant and
 * revoke synthetic measurement consent → verify HTML/RSC/API never expose revoked private data.
 */

const ENABLED = process.env.HTTP_RELEASE_CHECK === "1" && hasTestDatabase;
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.HTTP_RELEASE_PORT ?? 3199);
const BASE = `http://127.0.0.1:${PORT}`;
const PROTOCOL = path.resolve(
  APP_ROOT,
  "../../packages/database/src/matches/data/protocols/2026-27-reg-qar-uld-20261201-v1.json",
);
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baku" }).format(new Date());

describe.skipIf(!ENABLED)("built application across publication transitions (HTTP)", () => {
  let db: TestDatabase;
  let identities: AppIdentities;
  let server: ChildProcess;
  let serverLog = "";
  let gameId: string;
  const ids: Record<string, string> = {};

  const original = () => parseProtocol(JSON.parse(readFileSync(PROTOCOL, "utf8")));
  const correction = () => {
    const raw = JSON.parse(readFileSync(PROTOCOL, "utf8"));
    raw.version = "2026-27-reg-qar-uld-20261201-v2";
    raw.correctionReason = "http release check correction";
    raw.events[8].player = { importKey: "azhl-p0014", number: 99 }; // 37:15 → Isayev
    return parseProtocol(raw);
  };
  async function run(protocol: ProtocolFile, action: PublishAction | "import", reason?: string) {
    const op = identities.operator;
    if (action === "import") {
      const plan = await op.$transaction((tx) =>
        planProtocolImport(tx, protocol, { target: TEST_TARGET }),
      );
      return applyProtocolImport(op, protocol, {
        target: TEST_TARGET,
        planChecksum: plan.planChecksum,
      });
    }
    const options = { target: TEST_TARGET, action, ...(reason ? { reason } : {}) };
    const plan = await op.$transaction((tx) => planProtocolPublication(tx, protocol, options));
    return applyProtocolPublication(op, protocol, { ...options, planChecksum: plan.planChecksum });
  }
  const metadata = (version: string, entry: Record<string, unknown>, source?: string) =>
    applyPrivateMetadata(
      identities.operator,
      parsePrivateMetadata(
        {
          version,
          league: "azhl",
          season: "2026-27",
          ...(source ? { measurementSource: source } : {}),
          players: [{ importKey: "azhl-p0026", ...entry }],
        },
        today,
      ),
      { target: TEST_TARGET },
    );

  async function get(pathname: string, rsc = false): Promise<string> {
    const response = await fetch(`${BASE}${pathname}`, {
      headers: rsc ? { RSC: "1" } : {},
      cache: "no-store",
    });
    expect(response.status, `${pathname}${rsc ? " (RSC)" : ""}`).toBe(200);
    return response.text();
  }
  const pages = () => [
    "/",
    "/schedule",
    "/standings",
    "/stats",
    "/teams/qartal",
    "/teams/ulduz",
    `/game/${gameId}`,
    `/players/${ids.kislov}`,
    `/players/${ids.kazimov}`,
    `/players/${ids.isayev}`,
  ];
  /** HTML + RSC of every affected page, and both APIs — the complete public surface checked. */
  async function surface() {
    const out: Record<string, string> = {};
    for (const p of pages()) {
      out[p] = await get(p);
      out[`${p} rsc`] = await get(p, true);
    }
    out.schedule = await get("/api/v1/schedule");
    out.standings = await get("/api/v1/standings");
    return out;
  }
  const count = (text: string, needle: string) => text.split(needle).length - 1;
  const apiGame = (s: Record<string, string>) =>
    (
      JSON.parse(s.schedule!).data as {
        id: string;
        status: string;
        homeScore: number | null;
        awayScore: number | null;
      }[]
    ).find((g) => g.id === gameId)!;
  const apiPoints = (s: Record<string, string>) =>
    Object.fromEntries(
      (JSON.parse(s.standings!).data as { team: { abbreviation: string }; points: number }[]).map(
        (r) => [r.team.abbreviation, r.points],
      ),
    );

  beforeAll(async () => {
    if (!existsSync(path.join(APP_ROOT, ".next", "BUILD_ID")))
      throw new Error("no production build — run `pnpm --filter @azhl/web build` first");
    db = await createTestDatabase("http_release");
    await importReviewed(db.prisma);
    await importReviewed(db.prisma, V2);
    const game = await db.prisma.game.findFirstOrThrow({ where: { calendarStatus: "CONFIRMED" } });
    gameId = game.id;
    await setPublicationState(db.prisma, {
      seasonId: game.seasonId,
      target: TEST_TARGET,
      state: "PUBLISHED",
      reason: "http",
    });
    for (const [name, key] of [
      ["kislov", "azhl-p0004"],
      ["kazimov", "azhl-p0015"],
      ["isayev", "azhl-p0014"],
      ["milos", "azhl-p0026"],
    ] as const)
      ids[name] = (await db.prisma.player.findUniqueOrThrow({ where: { importKey: key } })).id;
    identities = await createAppIdentities(db, "http");

    const require = createRequire(import.meta.url);
    const nextBin = require.resolve("next/dist/bin/next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(PORT), "-H", "127.0.0.1"], {
      cwd: APP_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        // The restricted web login — never the owner.
        DATABASE_URL: identities.webUrl,
        // No portrait store: the check must not touch real photographs.
        PORTRAIT_STORAGE: "",
        PORTRAIT_ASSET_DIR: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout!.on("data", (d) => (serverLog += String(d)));
    server.stderr!.on("data", (d) => (serverLog += String(d)));
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(`${BASE}/api/v1/standings`)).ok) return;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`next start did not become ready:\n${serverLog.slice(-2000)}`);
  }, 240_000);

  afterAll(async () => {
    server?.kill();
    await identities?.cleanup();
    await db?.drop();
  });

  let published: Record<string, string>;

  it("1–2. publishes the protocol and warms every affected page (twice)", async () => {
    await run(original(), "import");
    await run(original(), "publish");
    await surface();
    published = await surface();
    expect(apiGame(published)).toMatchObject({ status: "FINAL", homeScore: 5, awayScore: 4 });
    expect(apiPoints(published)).toMatchObject({ QAR: 2, ULD: 0, GAL: 0, BUT: 0 });
    expect(count(published[`/game/${gameId} rsc`]!, "Nurlan Isayev")).toBe(2);
    expect(published["/stats rsc"]).toContain('"primary":"Dobrynya Volkov"');
  });

  it("3–4. a correction is visible on the next request, consistently on every surface", async () => {
    await run(correction(), "import");
    // A draft changes nothing public.
    const draft = await surface();
    expect(count(draft[`/game/${gameId} rsc`]!, "Nurlan Isayev")).toBe(2);
    await run(correction(), "publish");
    const s = await surface();
    expect(apiGame(s)).toMatchObject({ status: "FINAL", homeScore: 5, awayScore: 4 });
    expect(apiPoints(s)).toMatchObject({ QAR: 2, ULD: 0 });
    expect(count(s[`/game/${gameId} rsc`]!, "Nurlan Isayev")).toBe(3);
    expect(s["/stats rsc"]).toMatch(/"primary":"Nurlan Isayev","positionKey":"[^"]+","value":"3"/);
    expect(s[`/players/${ids.kazimov} rsc`]).toMatch(
      /"labelKey":"playerDetail\.goals","value":"0"/,
    );
    expect(s[`/players/${ids.isayev} rsc`]).toMatch(/"labelKey":"playerDetail\.goals","value":"3"/);
  });

  it("5–6. a withdrawn result is gone from every surface on the next request", async () => {
    await run(correction(), "withdraw", "http release check");
    const s = await surface();
    expect(apiGame(s)).toMatchObject({ status: "SCHEDULED", homeScore: null, awayScore: null });
    expect(apiPoints(s)).toEqual({ QAR: 0, ULD: 0, GAL: 0, BUT: 0 });
    expect(s[`/game/${gameId} rsc`]).not.toContain("Nurlan Isayev");
    expect(s[`/game/${gameId} rsc`]).not.toContain("game.scoringSummary");
    expect(s["/stats rsc"]).not.toMatch(
      /"primary":"(Nurlan Isayev|Dobrynya Volkov|Orkhan Kazimov)"/,
    );
    expect(s["/ rsc"]).not.toContain("Dobrynya Volkov");
    expect(s[`/players/${ids.kislov} rsc`]).toContain("playerDetail.statsUnavailable");
    for (const [page, body] of Object.entries(s)) expect(body, page).not.toMatch(/"homeScore":5\b/);
  });

  it("7–8. measurement consent: granted shows on the profile only; revoked is gone from HTML, RSC and APIs", async () => {
    await metadata("2026-27-private-901", { heightCm: 187, weightKg: 88 }, "synthetic http check");
    const before = await get(`/players/${ids.milos}`, true);
    expect(before).not.toContain("playerDetail.heightValue");
    await metadata("2026-27-private-902", {
      birthDate: "1990-01-01", // synthetic
      measurementConsent: {
        action: "GRANTED",
        grantor: "PLAYER",
        consentDate: today,
        evidenceReference: "http-form",
      },
    });
    const granted = await get(`/players/${ids.milos}`, true);
    expect(granted).toContain("playerDetail.heightValue");
    expect(granted).toContain('"value":187');
    expect(await get(`/players/${ids.milos}`)).toContain("187");
    await metadata("2026-27-private-903", {
      measurementConsent: {
        action: "REVOKED",
        consentDate: today,
        evidenceReference: "http-email",
      },
    });
    const bodies = [
      await get(`/players/${ids.milos}`),
      await get(`/players/${ids.milos}`, true),
      await get("/players"),
      await get("/players", true),
      await get("/teams/gala"),
      await get("/teams/gala", true),
      await get("/api/v1/schedule"),
      await get("/api/v1/standings"),
    ];
    for (const body of bodies) {
      expect(body).not.toMatch(
        /heightValue|weightValue|heightCm|weightKg|synthetic http check|1990-01-01/,
      );
      expect(body).not.toMatch(/"value":(187|88)\b/);
    }
  });

  it("the server logged no database permission errors", () => {
    expect(serverLog).not.toMatch(/permission denied/i);
  });
});
