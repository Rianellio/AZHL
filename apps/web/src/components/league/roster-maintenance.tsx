import { T } from "@/components/ui/t";
import { cn } from "@/lib/utils";

/**
 * The intentional "rosters are being updated" state every public player surface shows while the
 * season's roster isn't PUBLISHED (roster:publication). It is never an empty roster presented as
 * the official one, and it carries no player data at all.
 */
export function RosterMaintenance({ className }: { className?: string }) {
  return (
    <div role="status" className={cn("border-border-subtle border px-5 py-6", className)}>
      <T
        k="roster.maintenanceTitle"
        as="p"
        className="font-display text-foreground-primary text-lg font-semibold uppercase"
      />
      <T k="roster.maintenance" as="p" className="text-foreground-secondary mt-1 text-sm" />
    </div>
  );
}
