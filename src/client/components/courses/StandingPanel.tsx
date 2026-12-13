import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleAlertIcon, CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ErrorBlock } from "@/components/ui/error-block";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCgpa } from "@/lib/attempts";
import { termLabel } from "@/lib/courseMap";
import { standingQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";
import type { AcademicStanding } from "../../../shared/schemas/attempts";

const panel = "rounded-panel bg-surface p-5 md:rounded-[24px]";
/** The NSU scale's top, for placing the CGPA and the line on the gauge. */
const SCALE_TOP = 4;

const BADGE = {
  clear: { label: "Good standing", Icon: CircleCheckIcon, className: "" },
  near: { label: "Close to the line", Icon: CircleAlertIcon, className: "" },
  probation: {
    label: "On probation",
    Icon: TriangleAlertIcon,
    className: "bg-danger-soft text-danger inset-ring-0",
  },
} as const;

const points = (n: number) => n.toFixed(2);

/** One sentence on where the CGPA sits against the line. Text carries the state; color only backs it. */
function standingSentence(s: AcademicStanding): string {
  const line = points(s.line);
  if (s.cgpa === null || s.margin === null) {
    return `Record a graded course to see where you stand against NSU's ${line} probation line.`;
  }
  const gap = points(Math.abs(s.margin));
  if (s.status === "probation") {
    const run =
      s.termsBelow > 1 ? ` It has been under the line for ${s.termsBelow} terms in a row.` : "";
    return `Your CGPA is ${gap} below the ${line} probation line.${run}`;
  }
  if (s.status === "near") {
    return `Your CGPA is ${gap} above the ${line} probation line. One low grade could take you under it.`;
  }
  return `Your CGPA is ${gap} above NSU's ${line} probation line.`;
}

/** A 0 to 4.00 track: the CGPA as a fill, the probation line as a tick. */
function LineGauge({ standing }: { standing: AcademicStanding }) {
  const at = (n: number) => `${(Math.min(Math.max(n, 0), SCALE_TOP) / SCALE_TOP) * 100}%`;
  return (
    <div className="relative mt-4 h-3.5" aria-hidden>
      <div className="absolute inset-0 overflow-hidden rounded-full bg-track">
        <div
          className={cn(
            "h-full rounded-full",
            standing.status === "probation" ? "bg-danger" : "bg-brand",
          )}
          style={{ width: at(standing.cgpa ?? 0) }}
        />
      </div>
      <div
        className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-ink"
        style={{ left: at(standing.line) }}
      />
    </div>
  );
}

/** What one more term needs to get back over the line. Only while on probation. */
function Recovery({ standing }: { standing: AcademicStanding }) {
  const r = standing.recovery;
  if (!r) return null;
  return (
    <>
      <dl className="mt-4 border-t border-line text-sm">
        <div className="flex justify-between gap-3 border-b border-line py-2">
          <dt className="text-soft">Next term, {r.termCredits} new credits</dt>
          <dd className="text-right text-ink tabular-nums">
            {r.average === null
              ? "Not enough on its own"
              : `Average ${points(r.average)} or better`}
          </dd>
        </div>
        <div className="flex justify-between gap-3 py-2">
          <dt className="text-soft">New credits of A grades</dt>
          <dd className="text-ink tabular-nums">{r.creditsAtA}</dd>
        </div>
      </dl>
      <p className="mt-1 text-sm text-soft">
        Retaking a low grade usually lifts your CGPA faster than new courses.{" "}
        <Link
          to="/courses"
          search={{ view: "planner" }}
          className="font-semibold text-brand-ink underline underline-offset-2"
        >
          Try it in the Planner
        </Link>
      </p>
    </>
  );
}

/** Each dated term, newest first: that term's GPA, the CGPA it ended with, and whether it was below. */
function TermHistory({ history }: { history: AcademicStanding["history"] }) {
  if (history.length === 0) return null;
  return (
    <>
      <h3 className="mt-4 border-t border-line pt-3 text-sm font-semibold text-ink">By term</h3>
      <ul className="mt-1 text-sm">
        {[...history].reverse().map((h) => (
          <li
            key={`${h.term.year}-${h.term.season}`}
            className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0"
          >
            <span className="truncate text-ink">{termLabel(h.term)}</span>
            <span className="flex shrink-0 items-center gap-2 text-soft tabular-nums">
              <span>GPA {formatCgpa(h.termGpa)}</span>
              <span className="text-ink">CGPA {formatCgpa(h.cgpa)}</span>
              {h.below ? (
                <Badge className="bg-danger-soft text-danger inset-ring-0">Below</Badge>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The standing itself, apart from its query so it can be shown and tested for any value. */
export function StandingView({ standing }: { standing: AcademicStanding }) {
  const badge = standing.status === "none" ? null : BADGE[standing.status];
  return (
    <section className={panel} aria-labelledby="standing-title">
      <div className="flex min-h-[22px] items-center justify-between gap-3">
        <h2 id="standing-title" className="text-base font-semibold text-ink">
          Academic standing
        </h2>
        {badge ? (
          <Badge className={badge.className}>
            <badge.Icon data-icon="inline-start" aria-hidden />
            {badge.label}
          </Badge>
        ) : null}
      </div>
      <p className="mt-2 text-sm text-soft">{standingSentence(standing)}</p>
      {standing.cgpa === null ? null : <LineGauge standing={standing} />}
      <Recovery standing={standing} />
      <TermHistory history={standing.history} />
    </section>
  );
}

/** The standing panel on the courses screen. A failed load stays in its own place. */
export function StandingPanel() {
  const { data, isPending, isError, refetch, isFetching } = useQuery(standingQuery);
  if (data) return <StandingView standing={data} />;
  if (isError) {
    return (
      <ErrorBlock
        title="Your academic standing did not load"
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <section className={panel} aria-labelledby="standing-title" aria-busy={isPending}>
      <h2 id="standing-title" className="text-base font-semibold text-ink">
        Academic standing
      </h2>
      <span role="status" className="sr-only">
        Loading your academic standing
      </span>
      <Skeleton className="mt-2 h-4 w-full" />
      <Skeleton className="mt-1.5 h-4 w-2/3" />
      <Skeleton className="mt-4 h-3.5 w-full rounded-full" />
    </section>
  );
}
