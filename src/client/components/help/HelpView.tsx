import { ChevronDownIcon, MailIcon, SearchIcon, SearchXIcon } from "lucide-react";
import { useState } from "react";
import { SectionHeader } from "@/components/layout/SectionHeader";
import { chipClass } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { focusRing } from "@/components/ui/focus";
import { Input } from "@/components/ui/input";
import { press } from "@/components/ui/press";
import { Skeleton } from "@/components/ui/skeleton";
import { countItems, filterHelp, type HelpItem, type HelpSection } from "@/lib/helpContent";

/** A flat panel: `surface`, radius 20 (24 from `md`), no border, rows carry their own hairlines. */
const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";
const rowBase = "flex min-h-15 items-center gap-3 px-4 py-2.5 text-[15px]";
const rowInteractive = `outline-none hover:bg-tint active:bg-tint ${focusRing} focus-visible:-outline-offset-2`;

/** What the contact block shows: still loading, failed, or the admins' email (null when unset). */
export type ContactState =
  | { kind: "loading" }
  | { kind: "error"; onRetry: () => void; retrying: boolean }
  | { kind: "ready"; email: string | null };

/**
 * One question as a native disclosure: the question is the row, the answer opens below it, so a tap
 * never moves anything above. While searching every match starts open, so the answers show at once.
 */
function Question({ item, open }: { item: HelpItem; open: boolean }) {
  return (
    <details className="group border-t border-line first:border-t-0" open={open}>
      <summary
        className={`${rowBase} ${rowInteractive} ${press} cursor-pointer list-none font-medium text-ink [&::-webkit-details-marker]:hidden`}
      >
        <span className="flex-1">{item.q}</span>
        <ChevronDownIcon
          aria-hidden
          className="size-5 shrink-0 text-faint transition-transform duration-200 ease-ui-out group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <p className="px-4 pb-4 text-[15px] leading-normal text-soft">{item.a}</p>
    </details>
  );
}

function Section({ section, searching }: { section: HelpSection; searching: boolean }) {
  return (
    <section aria-labelledby={section.id}>
      <SectionHeader id={section.id} title={section.title} />
      <div className={panel}>
        {section.items.map((item) => (
          // Keyed on the search state so the open-while-searching default applies again each time.
          <Question key={`${item.q}-${searching}`} item={item} open={searching} />
        ))}
      </div>
    </section>
  );
}

function Contact({ contact }: { contact: ContactState }) {
  let body;
  if (contact.kind === "error") {
    body = (
      <ErrorBlock
        title="Couldn't load the contact"
        onRetry={contact.onRetry}
        retrying={contact.retrying}
      />
    );
  } else if (contact.kind === "loading") {
    body = (
      <div className={panel}>
        <div className={rowBase}>
          <Skeleton className="h-4 w-48" />
        </div>
      </div>
    );
  } else if (contact.email) {
    body = (
      <div className={panel}>
        <a href={`mailto:${contact.email}`} className={`${rowBase} ${rowInteractive} ${press}`}>
          <MailIcon aria-hidden strokeWidth={1.75} className="size-5 shrink-0 text-brand-ink" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ink">Email the admins</span>
            <span className="block truncate text-[13px] leading-[1.3] text-soft">
              {contact.email}
            </span>
          </span>
        </a>
      </div>
    );
  } else {
    body = (
      <div className={panel}>
        <p className={`${rowBase} text-soft`}>
          There is no admin contact yet. To flag a post, use Report on it.
        </p>
      </div>
    );
  }

  return (
    <section aria-labelledby="help-contact">
      <SectionHeader id="help-contact" title="Contact admins" />
      {body}
    </section>
  );
}

/**
 * The Help screen: a search box, jump chips per topic, the questions grouped by topic, and the
 * admins' contact at the end. All copy comes from `helpContent.ts`.
 */
export function HelpView({
  sections,
  contact,
}: {
  sections: readonly HelpSection[];
  contact: ContactState;
}) {
  const [query, setQuery] = useState("");
  const shown = filterHelp(sections, query);
  const searching = query.trim() !== "";
  const visible = new Set(shown.map((s) => s.id));
  const count = countItems(shown);

  const jump = (id: string) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
  };

  return (
    <div className="max-w-2xl space-y-6">
      <header>
        <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
          Help
        </h1>
        <p className="mt-1 text-soft">How UniLink works, in short answers.</p>
      </header>

      <div className="space-y-3">
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-faint"
          />
          <Input
            type="search"
            aria-label="Search help"
            placeholder="Search help"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-11"
          />
        </div>
        <nav
          aria-label="Jump to a topic"
          className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden"
        >
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className={chipClass}
              disabled={!visible.has(section.id)}
              onClick={() => jump(section.id)}
            >
              {section.title}
            </button>
          ))}
        </nav>
        {/* Always rendered so the list below never jumps when a search starts or clears. */}
        <p
          aria-live="polite"
          className="text-[13px] leading-[1.3] font-medium text-faint tabular-nums"
        >
          {searching
            ? count === 1
              ? "1 answer matches"
              : `${count} answers match`
            : `${count} answers in ${sections.length} topics`}
        </p>
      </div>

      {shown.length > 0 ? (
        shown.map((section) => <Section key={section.id} section={section} searching={searching} />)
      ) : (
        <div className={panel}>
          <EmptyState icon={SearchXIcon} title="No answers match" description="Try another word." />
        </div>
      )}

      <Contact contact={contact} />
    </div>
  );
}
