import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayerSummaryDTO } from "@azhl/types";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { LocaleProvider } from "@/lib/i18n/locale-context";
import { DICTIONARIES } from "@/lib/i18n/dictionaries";
import { DEFAULT_LOCALE } from "@/lib/i18n/locales";
import { FullSquad } from "./full-squad";
import { PlayerCard } from "./player-card";
import { PlayerPortrait } from "./player-portrait";
import { RinkRoster } from "./rink-roster";
import { TopPlayerRow } from "./top-player-row";

// No JSX here: the app's tsconfig preserves JSX for Next.js, which Vitest doesn't transform.
const render = (node: ReactNode) => renderToStaticMarkup(h(LocaleProvider, null, node));
/** Server markup is in the default locale. */
const text = DICTIONARIES[DEFAULT_LOCALE];
const imgTags = (html: string) => html.match(/<img [^>]*>/g) ?? [];
/** The image path(s) a page requests: portraits directly (they bypass the optimizer), other
 * images via next/image optimizer URLs. */
const sources = (html: string) => [
  ...new Set([
    ...[...html.matchAll(/<img [^>]*src="(\/portraits\/[^"]+)"/g)].map((m) => m[1]!),
    ...[...html.matchAll(/url=([^&"]+)/g)].map((m) => decodeURIComponent(m[1]!)),
  ]),
];

const TEAM = {
  id: "t",
  name: "Fictional Club",
  slug: "qartal",
  abbreviation: "FIC",
  colors: { primary: "#000000", secondary: "#ffffff", accent: "#c1121f" },
  logoUrl: null,
};

let seq = 0;
/** A fictional player; `photo` gives them the official pair for a fictional import key. */
function player(fields: Partial<PlayerSummaryDTO> & { photo?: string }): PlayerWithTeamDTO {
  seq++;
  const { photo, ...rest } = fields;
  return {
    id: `id-${seq}`,
    seasonStats: null,
    fullName: `Fictional Player${seq}`,
    teamId: "t",
    jerseyNumber: null,
    position: null,
    line: null,
    rosterStatus: "ACTIVE",
    shoots: null,
    portraitUrl: photo ? `/portraits/${photo}/profile.0123456789abcdef.webp` : null,
    avatarUrl: photo ? `/portraits/${photo}/avatar.fedcba9876543210.webp` : null,
    team: TEAM,
    ...rest,
  };
}

describe("PlayerPortrait", () => {
  const base = {
    name: "Fictional Player",
    ratio: "aspect-[4/5]",
    sizes: "220px",
    iconClassName: "h-4 w-4",
  };

  it("renders the official photo with a translated description and a fixed-ratio box", () => {
    const html = render(
      h(PlayerPortrait, {
        ...base,
        src: "/portraits/0f3a9c71e2d4b8a6c5e19001/profile.0123456789abcdef.webp",
      }),
    );
    expect(imgTags(html)).toHaveLength(1);
    const alt = text["playerDetail.portraitAlt"].replace("{name}", "Fictional Player");
    expect(imgTags(html)[0]).toContain(`alt="${alt}"`);
    expect(html).toMatch(/class="[^"]*aspect-\[4\/5\]/);
    expect(sources(html)).toEqual([
      "/portraits/0f3a9c71e2d4b8a6c5e19001/profile.0123456789abcdef.webp",
    ]);
  });

  it('is decorative (alt="") where the adjacent name already labels it', () => {
    const html = render(
      h(PlayerPortrait, {
        ...base,
        src: "/portraits/0f3a9c71e2d4b8a6c5e19001/avatar.fedcba9876543210.webp",
        decorative: true,
      }),
    );
    expect(imgTags(html)[0]).toContain('alt=""');
  });

  it("falls back to a team-themed placeholder — no <img>, no other face — without a photo", () => {
    const team = { slug: "qartal", name: "Qartal", accent: "#c1121f" };
    for (const src of [null, "https://evil.example/face.webp", "/a/../b.webp"]) {
      const html = render(h(PlayerPortrait, { ...base, src, team }));
      expect(imgTags(html)).toEqual([]);
      expect(html).toContain('role="img"');
      expect(html).toContain(`aria-label="${text["playerDetail.portraitUnavailable"]}"`);
      expect(html).toContain("#c1121f");
      expect(html).toMatch(/class="[^"]*aspect-\[4\/5\]/); // same box as the photo
    }
  });

  it("shows the team crest on large placeholders only when asked", () => {
    const team = { slug: "qartal", name: "Qartal", accent: "#c1121f" };
    const withCrest = render(h(PlayerPortrait, { ...base, src: null, team, showCrest: true }));
    expect(sources(withCrest)).toEqual(["/logos/qartal.png"]);
    const decorative = render(h(PlayerPortrait, { ...base, src: null, team, decorative: true }));
    expect(decorative).toContain('aria-hidden="true"');
    expect(imgTags(decorative)).toEqual([]);
  });
});

describe("portrait variants per surface", () => {
  it("never routes a portrait through the image optimizer (its cache would outlive a withdrawal)", () => {
    const p = player({ photo: "0f3a9c71e2d4b8a6c5e19001", position: "G", line: null });
    const pages = [
      render(h(PlayerCard, { player: p })),
      render(h(FullSquad, { players: [p] })),
      render(h(RinkRoster, { players: [p], accent: "#c1121f" })),
      render(
        h(PlayerPortrait, {
          src: p.portraitUrl,
          name: p.fullName,
          ratio: "aspect-[4/5]",
          sizes: "220px",
          iconClassName: "h-4 w-4",
        }),
      ),
    ];
    for (const html of pages) {
      expect(imgTags(html).some((tag) => tag.includes('src="/portraits/'))).toBe(true);
      expect(html).not.toContain("url=%2Fportraits");
    }
  });

  it("roster cards use the large portrait; the home leader row uses the avatar", () => {
    const p = player({ photo: "0f3a9c71e2d4b8a6c5e19001", position: "C" });
    expect(sources(render(h(PlayerCard, { player: p })))).toEqual([
      "/portraits/0f3a9c71e2d4b8a6c5e19001/profile.0123456789abcdef.webp",
    ]);
    const row = render(
      h(TopPlayerRow, {
        player: p,
        stats: {
          gamesPlayed: 1,
          goals: 1,
          assists: 0,
          points: 1,
          penalties: 0,
          penaltyMinutes: 0,
          powerPlayGoals: 0,
        },
      }),
    );
    expect(sources(row)).toEqual([
      "/portraits/0f3a9c71e2d4b8a6c5e19001/avatar.fedcba9876543210.webp",
    ]);
  });

  it("lineup discs load only avatars, each player's own, and keep numbers for the rest", () => {
    const skaters = (["LW", "C", "RW", "LD", "RD"] as const).map((position, i) =>
      player({
        position,
        line: 1,
        jerseyNumber: 10 + i,
        ...(i % 2 === 0 ? { photo: `0f3a9c71e2d4b8a6c5e1900${i}` } : {}),
      }),
    );
    const goalie = player({ position: "G", jerseyNumber: 30, photo: "0f3a9c71e2d4b8a6c5e19010" });
    const html = render(h(RinkRoster, { players: [...skaters, goalie], accent: "#c1121f" }));
    const requested = sources(html);
    expect(requested.sort()).toEqual(
      [
        "/portraits/0f3a9c71e2d4b8a6c5e19000/avatar.fedcba9876543210.webp",
        "/portraits/0f3a9c71e2d4b8a6c5e19002/avatar.fedcba9876543210.webp",
        "/portraits/0f3a9c71e2d4b8a6c5e19004/avatar.fedcba9876543210.webp",
        "/portraits/0f3a9c71e2d4b8a6c5e19010/avatar.fedcba9876543210.webp",
      ].sort(),
    );
    expect(html).not.toContain("profile.");
    // Players without a photo keep the team-tinted number disc.
    for (const missing of [skaters[1]!, skaters[3]!]) {
      const link = html.match(
        new RegExp(`<a [^>]*href="/players/${missing.id}"[^>]*>.*?</a>`),
      )?.[0];
      expect(link).toBeDefined();
      expect(link).not.toContain("<img");
      expect(link).toContain(`>${missing.jerseyNumber}<`);
    }
  });

  it("squad tables show each player's own avatar, including reserves and goaltenders", () => {
    const withPhoto = [
      player({ position: "C", line: 1, photo: "0f3a9c71e2d4b8a6c5e19001" }),
      player({ position: "G", photo: "0f3a9c71e2d4b8a6c5e19002" }),
      player({ position: "F", rosterStatus: "RESERVE", photo: "0f3a9c71e2d4b8a6c5e19003" }),
    ];
    const without = [
      player({ position: "G" }),
      player({ position: null, rosterStatus: "RESERVE" }),
    ];
    const html = render(h(FullSquad, { players: [...withPhoto, ...without] }));
    expect(html).not.toContain("profile.");
    const rows = html.match(/<tr[^>]*>.*?<\/tr>/g)!.filter((r) => r.includes("/players/"));
    expect(rows).toHaveLength(5);
    for (const p of [...withPhoto, ...without]) {
      const row = rows.find((r) => r.includes(`href="/players/${p.id}"`))!;
      expect(sources(row)).toEqual(p.avatarUrl ? [p.avatarUrl] : []);
      if (p.avatarUrl) expect(imgTags(row)[0]).toContain('alt=""');
      else expect(row).toContain('aria-hidden="true"');
    }
  });
});
