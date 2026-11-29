/** Reserved white pulse used only for LIVE status — see .claude/design-system.md and .claude/animation-guidelines.md. */
export function LiveDot() {
  return (
    <span className="relative flex h-2 w-2" aria-hidden="true">
      <span className="bg-live absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 motion-reduce:animate-none" />
      <span className="bg-live relative inline-flex h-2 w-2 rounded-full" />
    </span>
  );
}
