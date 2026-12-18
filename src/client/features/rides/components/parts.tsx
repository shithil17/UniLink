/** FRONTEND: tiny shared building blocks for the Rides screens. */
import type { ReactNode } from "react";
import { initials } from "../format";

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full bg-ride-ink/10 text-[11px] font-bold text-ride-ink"
    >
      {initials(name)}
    </span>
  );
}

export function Rating({ value }: { value: number }) {
  return <span className="text-[10px] font-semibold text-ride-muted">{value.toFixed(1)} ★</span>;
}

export function Pill({
  children,
  tone = "coral",
}: {
  children: ReactNode;
  tone?: "coral" | "warn" | "ok" | "muted";
}) {
  const tones = {
    coral: "bg-ride-coral/10 text-ride-coral",
    warn: "bg-ride-warn-bg text-ride-warn-ink",
    ok: "bg-ride-ok-bg text-ride-ok-ink",
    muted: "bg-ride-chip text-ride-muted",
  } as const;
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function RouteBox({
  pickup,
  destination,
  extra,
}: {
  pickup: string;
  destination: string;
  extra?: ReactNode;
}) {
  return (
    <div className="space-y-1 rounded-xl border border-ride-line bg-ride-card p-2.5 text-xs text-ride-body">
      <p>
        <strong className="text-ride-ink">Pickup:</strong> {pickup}
      </p>
      <p>
        <strong className="text-ride-ink">Destination:</strong> {destination}
      </p>
      {extra}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <h3 className="text-xs font-bold tracking-wider text-ride-muted uppercase">{children}</h3>
      {right}
    </div>
  );
}

export const cardClass = "space-y-4 rounded-3xl border border-ride-line bg-ride-card p-5 shadow-sm";
export const primaryBtn =
  "flex w-full items-center justify-center gap-1.5 rounded-xl bg-ride-ink py-2.5 text-xs font-bold text-ride-card shadow-sm transition-all hover:bg-ride-ink-hover active:scale-95 disabled:cursor-not-allowed disabled:opacity-40";
export const outlineBtn =
  "flex w-full items-center justify-center gap-1.5 rounded-xl border border-ride-coral/30 bg-ride-card py-2.5 text-xs font-bold text-ride-coral transition-all hover:bg-ride-coral/5 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40";
export const inputClass =
  // 16px on phones so iOS Safari does not zoom in on focus; 14px from the sm breakpoint.
  "w-full rounded-xl border border-ride-line bg-ride-bg px-3.5 py-2.5 text-base font-medium text-ride-ink focus:border-ride-ink focus:outline-none sm:text-sm";
