"use client";

import Link from "next/link";
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import Image from "next/image";
import { isSafePortraitPath } from "@azhl/utils";
import type { PlayerSummaryDTO } from "@azhl/types";
import { HALF_RINK, RINK_SLOT_POSITION, legibleAccent } from "@/lib/rink-layout";
import {
  FORMATION,
  compactNames,
  lineupView,
  officialLines,
  playerHref,
  publicNumber,
} from "@/lib/lineup";
import { permanentGoaltenders, type RinkSlot } from "@/lib/roster";
import { rinkSlotTranslationKey } from "@/lib/i18n/position-key";
import { useTranslation } from "@/lib/i18n/use-translation";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import { cn } from "@/lib/utils";

/**
 * The team's official lines on a top-down half rink, with a line selector. Exact persisted
 * line/position data only (lib/lineup.ts): a slot nobody was officially assigned to stays an empty
 * marker, reserves and unassigned players are never moved in, and only confirmed jersey numbers
 * are shown. The goaltender is the same for every line, so switching lines only crossfades the
 * five skater tiles; every tile keeps its position and size, so nothing shifts.
 */
export function RinkRoster({ players, accent }: { players: PlayerSummaryDTO[]; accent: string }) {
  const { t } = useTranslation();
  const lines = officialLines(players);
  const [selected, setSelected] = useState(lines[0] ?? 1);
  const line = lines.includes(selected) ? selected : (lines[0] ?? 1);
  const view = lineupView(players, line);
  const names = compactNames(players);
  const noPermanentGoalie = permanentGoaltenders(players).length === 0;
  const baseId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const panelId = `${baseId}-panel`;
  const tabId = (n: number) => `${baseId}-tab-${n}`;

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = lines.length - 1;
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setSelected(lines[next]!);
    tabRefs.current[next]?.focus();
  };

  return (
    <div
      style={{ "--team-accent": legibleAccent(accent) } as CSSProperties}
      className="flex flex-col gap-6"
    >
      {lines.length > 1 && (
        <div
          role="tablist"
          aria-label={t("teamDetail.lineSelector")}
          className="border-border-strong bg-surface-raised flex w-full rounded-md border p-1 sm:inline-flex sm:w-auto sm:self-start"
        >
          {lines.map((n, index) => {
            const active = n === line;
            return (
              <button
                key={n}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={tabId(n)}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => setSelected(n)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className={cn(
                  "font-display relative min-h-11 min-w-24 flex-1 rounded px-5 text-sm font-bold uppercase tracking-wide outline-none transition-colors duration-150 sm:flex-none",
                  "focus-visible:ring-foreground-primary focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-raised)]",
                  active
                    ? "bg-surface-overlay text-foreground-primary"
                    : "text-foreground-secondary hover:text-foreground-primary",
                )}
              >
                {t("teamDetail.lineTab", { n })}
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute inset-x-3 bottom-1 h-0.5 rounded-full transition-opacity duration-150",
                    active ? "opacity-100" : "opacity-0",
                  )}
                  style={{ backgroundColor: "var(--team-accent)" }}
                />
              </button>
            );
          })}
        </div>
      )}

      <div
        id={panelId}
        role={lines.length > 1 ? "tabpanel" : undefined}
        aria-labelledby={lines.length > 1 ? tabId(line) : undefined}
        className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,560px)_minmax(0,1fr)] lg:gap-12"
      >
        <figure
          aria-label={t("teamDetail.formationLabel", { n: line })}
          className="relative mx-auto aspect-[85/100] w-full max-w-[560px]"
        >
          <RinkMarkings />
          {(Object.keys(RINK_SLOT_POSITION) as RinkSlot[]).map((slot) => {
            const position = RINK_SLOT_POSITION[slot];
            // Skater tiles remount per line (crossfade); the goaltender's tile never does.
            const key = slot === "G" ? "G" : `${line}-${slot}`;
            return (
              <div
                key={key}
                className={cn(
                  "absolute -translate-x-1/2 -translate-y-1/2",
                  slot !== "G" && "animate-[lineup-in_220ms_ease-out]",
                )}
                style={{ left: `${position.left}%`, top: `${position.top}%` }}
              >
                <PlayerTile
                  slot={slot}
                  player={view.slots[slot]}
                  name={view.slots[slot] ? names.get(view.slots[slot]!.id) : undefined}
                  emptyNoteKey={
                    slot === "G" && noPermanentGoalie ? "teamDetail.noGoalieSlot" : null
                  }
                />
              </div>
            );
          })}
        </figure>

        <LineSheet line={line} slots={view.slots} noPermanentGoalie={noPermanentGoalie} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// On-ice tile
// ---------------------------------------------------------------------------------------------

const TILE_CLASS =
  "group/tile flex w-[88px] flex-col items-center gap-1 rounded-md py-0.5 text-center outline-none sm:w-[112px] sm:gap-1.5 sm:p-1";
/** Name/position sit on a small ice-coloured plate, so rink markings never run through text. */
const PLATE_CLASS =
  "flex max-w-full flex-col items-center gap-0.5 rounded-sm bg-[#0c0f13]/90 px-1 py-0.5 sm:px-1.5";
const DISC_CLASS =
  "relative flex size-12 items-center justify-center overflow-hidden rounded-full border-2 sm:size-16";

function PlayerTile({
  slot,
  player,
  name,
  emptyNoteKey,
}: {
  slot: RinkSlot;
  player: PlayerSummaryDTO | undefined;
  /** Compact on-ice label (see compactNames). */
  name: string | undefined;
  emptyNoteKey: TranslationKey | null;
}) {
  const { t } = useTranslation();
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const slotName = t(rinkSlotTranslationKey(slot));

  if (!player) {
    const label = emptyNoteKey
      ? `${slotName}: ${t(emptyNoteKey)}`
      : t("teamDetail.slotNotAssigned", { slot: slotName });
    return (
      <div role="img" aria-label={label} title={label} className={TILE_CLASS}>
        <span className={cn(DISC_CLASS, "border-border-strong bg-surface-raised border-dashed")}>
          <span className="font-display text-foreground-secondary text-sm font-bold uppercase sm:text-base">
            {slot}
          </span>
        </span>
        <span className={PLATE_CLASS}>
          <span className="text-foreground-secondary text-[11px] uppercase tracking-wide sm:text-xs">
            {emptyNoteKey ? t(emptyNoteKey) : t("teamDetail.notAssigned")}
          </span>
        </span>
      </div>
    );
  }

  const number = publicNumber(player);
  const label =
    number !== null
      ? `${player.fullName}, #${number}, ${slotName}`
      : `${player.fullName}, ${slotName}`;
  // Compact 256×256 avatar only (never the full portrait). No photo, or a failed load, keeps
  // the team-tinted number disc; the tile's aria-label already names the player.
  const avatar = isSafePortraitPath(player.avatarUrl) ? player.avatarUrl : null;
  const hasPortrait = avatar !== null && failedAvatar !== avatar;
  return (
    <Link
      href={playerHref(player)}
      aria-label={label}
      title={player.fullName}
      className={cn(
        TILE_CLASS,
        // The goaltender has no horizontal neighbours, so a long name gets the full width.
        slot === "G" && "w-[112px]",
        "focus-visible:ring-foreground-primary focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c0f13]",
      )}
    >
      <span
        className={cn(
          DISC_CLASS,
          "transition-[transform,border-color] duration-150 ease-out group-hover/tile:-translate-y-0.5 group-hover/tile:border-[var(--color-foreground-primary)] motion-reduce:group-hover/tile:translate-y-0",
        )}
        style={{
          borderColor: "var(--team-accent)",
          background: "color-mix(in srgb, var(--team-accent) 26%, var(--color-surface-raised))",
        }}
      >
        {hasPortrait ? (
          <Image
            src={avatar}
            alt=""
            fill
            sizes="64px"
            unoptimized // gated portrait route, never the optimizer cache (see PlayerPortrait)
            onError={() => setFailedAvatar(avatar)}
            className="object-cover"
          />
        ) : (
          <span
            className={cn(
              "font-display text-foreground-primary font-bold leading-none",
              number !== null ? "text-xl sm:text-[28px]" : "text-sm uppercase sm:text-base",
            )}
          >
            {number ?? slot}
          </span>
        )}
      </span>
      {hasPortrait && number !== null && (
        <span className="font-display text-foreground-primary -mt-3 rounded-sm bg-[var(--color-surface-base)] px-1 text-[11px] font-bold leading-4 sm:text-xs">
          #{number}
        </span>
      )}
      <span className={PLATE_CLASS}>
        <span className="font-display text-foreground-primary max-w-full truncate text-xs font-bold uppercase leading-tight tracking-wide group-hover/tile:underline sm:text-sm">
          {name ?? player.fullName}
        </span>
        <span className="text-foreground-primary/80 text-[10px] font-semibold uppercase leading-none tracking-wider sm:text-[11px]">
          {slot}
        </span>
      </span>
    </Link>
  );
}

// ---------------------------------------------------------------------------------------------
// Line sheet — the same line as a readable list (full names), next to the rink on wide screens
// and below it on narrow ones.
// ---------------------------------------------------------------------------------------------

const SHEET_GROUPS: { titleKey: TranslationKey; slots: readonly RinkSlot[] }[] = [
  { titleKey: "fullSquad.forwards", slots: FORMATION[0]! },
  { titleKey: "fullSquad.defensemen", slots: FORMATION[1]! },
  { titleKey: "fullSquad.goalkeepers", slots: FORMATION[2]! },
];

function LineSheet({
  line,
  slots,
  noPermanentGoalie,
}: {
  line: number;
  slots: Record<RinkSlot, PlayerSummaryDTO | undefined>;
  noPermanentGoalie: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="border-border-subtle bg-surface-raised rounded-lg border">
      <div className="border-border-subtle flex items-center gap-3 border-b px-5 py-4">
        <span
          aria-hidden="true"
          className="h-5 w-1 rounded-full"
          style={{ backgroundColor: "var(--team-accent)" }}
        />
        <h3 className="font-display text-foreground-primary text-lg font-bold uppercase tracking-wide">
          {t("teamDetail.lineTab", { n: line })}
        </h3>
      </div>
      <div className="flex flex-col gap-5 px-5 py-5">
        {SHEET_GROUPS.map(({ titleKey, slots: groupSlots }) => (
          <div key={titleKey}>
            <h4 className="text-foreground-secondary mb-2 text-[11px] font-semibold uppercase tracking-wider">
              {t(titleKey)}
            </h4>
            <ul className="flex flex-col">
              {groupSlots.map((slot) => {
                const player = slots[slot];
                const number = player ? publicNumber(player) : null;
                return (
                  <li
                    key={slot === "G" ? "G" : `${line}-${slot}`}
                    className={cn(slot !== "G" && "animate-[lineup-in_220ms_ease-out]")}
                  >
                    <div className="border-border-subtle flex min-h-11 items-center gap-3 border-b last:border-b-0">
                      <span className="font-display text-foreground-secondary w-7 shrink-0 text-xs font-bold uppercase">
                        {slot}
                      </span>
                      <span className="font-display text-foreground-primary w-8 shrink-0 text-right text-base font-bold tabular-nums">
                        {number ?? <span className="text-foreground-secondary">—</span>}
                      </span>
                      {player ? (
                        <Link
                          href={playerHref(player)}
                          className="text-foreground-primary hover:text-foreground-secondary focus-visible:ring-foreground-primary min-w-0 flex-1 truncate rounded-sm py-2.5 text-sm font-medium outline-none focus-visible:ring-2"
                        >
                          {player.fullName}
                        </Link>
                      ) : (
                        <span className="text-foreground-secondary flex-1 py-2.5 text-sm">
                          {slot === "G" && noPermanentGoalie
                            ? t("teamDetail.noGoalieSlot")
                            : t("teamDetail.notAssigned")}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        <p className="text-foreground-secondary text-xs leading-relaxed">
          {t("teamDetail.officialLineNote")}
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Rink markings — restrained: the players are the focus.
// ---------------------------------------------------------------------------------------------

function RinkMarkings() {
  const { width: W, height: H } = HALF_RINK;
  const corner = 280; // 28 ft corner radius
  const goalLine = 890; // 11 ft from the end boards
  const blueLine = 250; // 25 ft from centre
  const circleY = 690; // end-zone faceoff circles, 20 ft out from the goal line
  const red = "#c8343f";
  const blue = "#3b6fd1";
  const boards = `M 0 0 H ${W} V ${H - corner} A ${corner} ${corner} 0 0 1 ${W - corner} ${H} H ${corner} A ${corner} ${corner} 0 0 1 0 ${H - corner} Z`;
  // Goal line endpoints where it meets the rounded corners.
  const dy = goalLine - (H - corner);
  const inset = corner - Math.sqrt(corner * corner - dy * dy);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="absolute inset-0 h-full w-full"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="rink-ice" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#11151b" />
          <stop offset="100%" stopColor="#0b0e12" />
        </linearGradient>
        <pattern id="rink-grain" width="14" height="14" patternUnits="userSpaceOnUse">
          <path d="M0 14 L14 0" stroke="#ffffff" strokeOpacity="0.018" strokeWidth="1" />
        </pattern>
        <clipPath id="rink-clip">
          <path d={boards} />
        </clipPath>
      </defs>
      <path d={boards} fill="url(#rink-ice)" />
      <path d={boards} fill="url(#rink-grain)" />
      <g clipPath="url(#rink-clip)">
        {/* Centre line + centre circle (top edge: the view ends at centre ice). */}
        <rect x="0" y="0" width={W} height="12" fill={red} opacity="0.5" />
        <path d={`M 275 0 A 150 150 0 0 0 575 0`} stroke={blue} strokeWidth="4" opacity="0.35" />
        <circle cx={W / 2} cy="0" r="10" fill={blue} opacity="0.5" />
        {/* Blue line. */}
        <rect x="0" y={blueLine - 6} width={W} height="12" fill={blue} opacity="0.42" />
        {/* End-zone faceoff circles. */}
        {[205, 645].map((cx) => (
          <g key={cx} opacity="0.32">
            <circle cx={cx} cy={circleY} r="150" stroke={red} strokeWidth="4" />
            <circle cx={cx} cy={circleY} r="10" fill={red} />
          </g>
        ))}
        {/* Goal line, crease, net. */}
        <line
          x1={inset}
          y1={goalLine}
          x2={W - inset}
          y2={goalLine}
          stroke={red}
          strokeWidth="4"
          opacity="0.45"
        />
        <path
          d={`M 365 ${goalLine} A 60 60 0 0 1 485 ${goalLine} Z`}
          fill={blue}
          fillOpacity="0.14"
          stroke={red}
          strokeWidth="4"
          strokeOpacity="0.45"
        />
        <rect
          x="395"
          y={goalLine}
          width="60"
          height="40"
          rx="8"
          stroke="#e5e7eb"
          strokeWidth="4"
          opacity="0.3"
        />
      </g>
      <path d={boards} stroke="#3a3f47" strokeWidth="6" />
    </svg>
  );
}
