import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayerSummaryDTO } from "@azhl/types";
import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import { LocaleProvider } from "@/lib/i18n/locale-context";
import { FullSquad } from "./full-squad";
import { RinkRoster } from "./rink-roster";

let seq = 0;
function player(fields: Partial<PlayerSummaryDTO>): PlayerWithTeamDTO {
  seq++;
  return {
    id: `id-${seq}`,
    fullName: `Fictional Player${seq}`,
    teamId: "t",
    jerseyNumber: null,
    position: null,
    line: null,
    rosterStatus: "ACTIVE",
    shoots: null,
    portraitUrl: null,
    avatarUrl: null,
    team: {
      id: "t",
      name: "Fictional Club",
      slug: "fictional",
      abbreviation: "FIC",
      colors: { primary: "#000000", secondary: "#ffffff", accent: "#c1121f" },
      logoUrl: null,
    },
    ...fields,
  } as PlayerWithTeamDTO;
}

// No JSX here: the app's tsconfig preserves JSX for Next.js, which Vitest doesn't transform.
const render = (node: ReactNode) => renderToStaticMarkup(h(LocaleProvider, null, node));
/** The opening <a …> tag of the link to a player's profile. */
const linkTag = (html: string, id: string) =>
  html.match(new RegExp(`<a [^>]*href="/players/${id}"[^>]*>`))?.[0] ?? "";
const rinkOf = (players: PlayerWithTeamDTO[], accent = "#c1121f") =>
  h(RinkRoster, { players, accent });

function roster() {
  const skaters = [1, 2].flatMap((line) =>
    (["LW", "C", "RW", "LD", "RD"] as const).map((position, i) =>
      player({
        position,
        line,
        jerseyNumber: line * 10 + i,
        fullName: `Skater L${line}${position}`,
      }),
    ),
  );
  // An assigned goaltender whose number is NOT confirmed (the DTO carries null).
  const goalie = player({ position: "G", jerseyNumber: null, fullName: "Unnumbered Goalie" });
  const awaiting = player({ fullName: "New Signing" });
  const reserve = player({ position: null, rosterStatus: "RESERVE", fullName: "Bench Reserve" });
  return { players: [...skaters, goalie, awaiting, reserve], skaters, goalie, awaiting, reserve };
}

describe("RinkRoster", () => {
  it("renders line 1 first: its five skaters and the goaltender, each linked to their profile", () => {
    const { players, skaters, goalie } = roster();
    const html = render(rinkOf(players, "#c1121f"));
    const rink = html.slice(html.indexOf("<figure"), html.indexOf("</figure>"));
    for (const p of [...skaters.slice(0, 5), goalie])
      expect(rink).toContain(`href="/players/${p.id}"`);
    for (const p of skaters.slice(5)) expect(rink).not.toContain(`href="/players/${p.id}"`);
    expect(rink).not.toContain("New Signing");
    expect(rink).not.toContain("Bench Reserve");
  });

  it("offers an accessible line selector with line 1 selected", () => {
    const { players } = roster();
    const html = render(rinkOf(players, "#c1121f"));
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toMatch(/role="tablist"/);
    expect(html).toMatch(/aria-selected="true"[^>]*>[^<]*1/);
    expect(html).toMatch(/role="tabpanel"/);
  });

  it("never shows a number for a player whose number is unconfirmed", () => {
    const { players, goalie } = roster();
    const html = render(rinkOf(players));
    const tag = linkTag(html, goalie.id);
    expect(tag).toMatch(/aria-label="Unnumbered Goalie, [^#",]+"/); // name + position only
    // Visible tile content only (the tag's own classes contain colour codes like #0c0f13).
    const start = html.indexOf(tag) + tag.length;
    const tile = html.slice(start, html.indexOf("</a>", start)).replace(/<[^>]*>/g, " ");
    expect(tile).not.toMatch(/\d/); // no digit at all in the visible tile
    expect(html).toContain("Skater L1LW, #10,"); // confirmed numbers are shown
  });

  it("marks an unassigned slot instead of moving someone into it", () => {
    const { players, skaters } = roster();
    const html = render(
      rinkOf(
        players.filter((p) => p !== skaters[1]),
        "#c1121f",
      ),
    );
    const rink = html.slice(html.indexOf("<figure"), html.indexOf("</figure>"));
    expect(rink.match(/<a /g)).toHaveLength(5);
    expect(rink).toMatch(/role="img"/);
  });

  it("has no line selector when the league published a single line", () => {
    const { players, skaters } = roster();
    const html = render(
      rinkOf(
        players.filter((p) => !skaters.slice(5).includes(p)),
        "#000",
      ),
    );
    expect(html).not.toMatch(/role="tab"/);
  });
});

describe("FullSquad", () => {
  it("lists everyone, keeps players awaiting a position separate from reserves, and links profiles", () => {
    const { players, awaiting, reserve } = roster();
    const html = render(h(FullSquad, { players: players }));
    for (const p of players) expect(html).toContain(`href="/players/${p.id}"`);
    const awaitingAt = html.indexOf("New Signing");
    const reserveAt = html.indexOf("Bench Reserve");
    expect(awaitingAt).toBeGreaterThan(reserveAt); // reserves section comes first
    expect(awaiting.rosterStatus).toBe("ACTIVE");
    expect(reserve.rosterStatus).toBe("RESERVE");
    expect(html.match(/<h3/g)).toHaveLength(5); // forwards, defence, goalies, reserves, awaiting
  });

  it("shows a dash, not a number, for unconfirmed jersey numbers", () => {
    const { goalie } = roster();
    const html = render(h(FullSquad, { players: [goalie] }));
    const row = html.slice(html.indexOf("<tbody"), html.indexOf("</tbody>"));
    const firstCell = row.match(/<td[^>]*>(.*?)<\/td>/)?.[1];
    expect(firstCell).toBe("—");
    expect(row).toContain(`href="/players/${goalie.id}"`);
  });
});
