import Image from "next/image";
import { User } from "lucide-react";
import { isSafePortraitPath } from "@azhl/utils";
import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { cn } from "@/lib/utils";

/**
 * A player's real portrait when one has been published, otherwise the neutral placeholder —
 * never a generated or stock face. `portraitUrl` must be a site-relative asset path (the
 * players_portrait_path_chk constraint enforces it; anything else falls back to the placeholder
 * here too) until the AZHL-003 media workflow exists.
 */
export function PlayerPortrait({
  portraitUrl,
  name,
  ratio,
  sizes,
  iconClassName,
  className,
}: {
  portraitUrl: string | null;
  name: string;
  ratio: string;
  sizes: string;
  iconClassName: string;
  className?: string;
}) {
  if (!isSafePortraitPath(portraitUrl)) {
    return (
      <ImagePlaceholder
        ratio={ratio}
        className={className}
        icon={<User className={cn("text-foreground-tertiary", iconClassName)} strokeWidth={1.25} />}
      />
    );
  }
  return (
    <div className={cn("bg-surface-raised relative overflow-hidden", ratio, className)}>
      <Image src={portraitUrl} alt={name} fill sizes={sizes} className="object-cover" />
    </div>
  );
}
