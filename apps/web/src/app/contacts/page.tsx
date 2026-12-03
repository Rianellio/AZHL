import type { Metadata } from "next";
import { serverT } from "@/lib/i18n/server";
import { Mail, MapPin, Instagram } from "lucide-react";
import { ContactForm } from "@/components/league/contact-form";
import { LEAGUE_CONTACT } from "@/lib/league-contact";
import { T } from "@/components/ui/t";

export const metadata: Metadata = {
  title: serverT("meta.contacts"),
};

/**
 * One container width for the whole page (max-w-7xl px-6 — same as every other AZHL page),
 * used by the intro, the contact grid, and the message section alike, so nothing on this page
 * has its own arbitrary width.
 */
export default function ContactsPage() {
  return (
    <div className="mx-auto max-w-7xl px-6 pb-16 pt-10 sm:pt-12">
      {/* Intro — compact, not its own tall hero section */}
      <div className="mb-10">
        <T
          k="contacts.title"
          as="h1"
          className="font-display text-foreground-primary mb-2 text-4xl font-bold"
        />
        <T k="contacts.subtitle" as="p" className="text-foreground-secondary" />
      </div>

      {/* Main grid — true 50/50 on md+, both columns top-aligned (items-start, never stretch/
          center) so the left column takes only its own natural height instead of being forced
          to the map's 500px and either centered or left half-empty. To still read as balanced
          next to a 500px map rather than looking like a short orphaned list, the column carries
          real visual weight of its own: a section label matching the map's own implicit "this is
          a map" weight, larger icon badges, and more generous inter-item rhythm — not arbitrary
          empty spacer divs. */}
      <div className="grid grid-cols-1 gap-10 md:grid-cols-2 md:items-start md:gap-12">
        <div className="flex flex-col gap-10">
          <T
            k="contacts.information"
            as="h2"
            className="font-display text-foreground-tertiary text-xs font-bold uppercase tracking-[0.2em]"
          />

          <div className="flex items-start gap-5">
            <span className="border-border-subtle text-accent flex h-12 w-12 shrink-0 items-center justify-center border">
              <Mail className="h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <T
                k="contacts.email"
                as="h2"
                className="font-display text-foreground-primary text-sm font-bold uppercase tracking-wide"
              />
              <a
                href={`mailto:${LEAGUE_CONTACT.email}`}
                className="text-foreground-secondary hover:text-accent mt-1.5 block text-base transition-colors duration-150"
              >
                {LEAGUE_CONTACT.email}
              </a>
            </div>
          </div>

          {/* Phone is intentionally omitted, not blank-rendered — not provided yet
              (see lib/league-contact.ts). Add it back once a real number exists. */}

          <div className="flex items-start gap-5">
            <span className="border-border-subtle text-accent flex h-12 w-12 shrink-0 items-center justify-center border">
              <MapPin className="h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <T
                k="contacts.address"
                as="h2"
                className="font-display text-foreground-primary text-sm font-bold uppercase tracking-wide"
              />
              <p className="text-foreground-secondary mt-1.5 text-base">
                {LEAGUE_CONTACT.officeName}
              </p>
              <p className="text-foreground-secondary text-base">{LEAGUE_CONTACT.city}</p>
              <a
                href={LEAGUE_CONTACT.mapUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent hover:text-accent-hover mt-3 inline-block text-xs font-semibold uppercase tracking-wide transition-colors duration-150"
              >
                <T k="contacts.openInGoogleMaps" />
              </a>
            </div>
          </div>

          <div className="flex items-start gap-5">
            <span className="border-border-subtle text-accent flex h-12 w-12 shrink-0 items-center justify-center border">
              <Instagram className="h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <T
                k="contacts.socialMedia"
                as="h2"
                className="font-display text-foreground-primary text-sm font-bold uppercase tracking-wide"
              />
              <a
                href={LEAGUE_CONTACT.instagramUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground-secondary hover:text-accent mt-1.5 inline-block text-base transition-colors duration-150"
              >
                Instagram
              </a>
            </div>
          </div>
        </div>

        {/* Large map — real embedded Google Map, standard light Google colors (no filter —
            deliberately the one exception to the monochrome identity). Coordinates were resolved
            from the exact short link provided (via its HTTP redirect), never invented. The
            overlay button reuses that same exact URL for a guaranteed-correct click-through even
            though the embed itself is already interactive/pannable. */}
        <div className="border-border-subtle relative h-[350px] w-full overflow-hidden border sm:h-[420px] md:h-[500px]">
          <iframe
            src={LEAGUE_CONTACT.mapEmbedSrc}
            className="h-full w-full"
            style={{ border: 0 }}
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
            title={LEAGUE_CONTACT.officeName}
          />
          <a
            href={LEAGUE_CONTACT.mapUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="border-border-subtle bg-surface-base/90 text-foreground-primary hover:border-accent hover:text-accent absolute bottom-3 right-3 border px-3 py-2 text-xs font-semibold uppercase tracking-wide backdrop-blur-sm transition-colors duration-150"
          >
            <T k="contacts.openInGoogleMaps" />
          </a>
        </div>
      </div>

      {/* Send a Message — a full section of the same page container (border-t divider, not a
          bordered floating card), centered at 70-80% of the container width rather than left-
          stuck under the grid above or shrunk to a tiny card. */}
      <div className="border-border-subtle mt-16 border-t pt-12">
        <div className="mx-auto max-w-4xl">
          <T
            k="contacts.sendMessage"
            as="h2"
            className="font-display text-foreground-primary mb-6 text-center text-2xl font-bold uppercase tracking-wide"
          />
          <ContactForm />
        </div>
      </div>
    </div>
  );
}
