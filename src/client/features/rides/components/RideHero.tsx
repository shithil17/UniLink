/**
 * FRONTEND / HERO: animated banner above the request form.
 * Shows the selected ride type driving along a city road: a bike for Bike, a sedan for Car,
 * a van with passengers for Shared, a bus for NSU Bus. Pure SVG + CSS, no images, no libraries.
 * Switching the ride type slides the new vehicle in. Motion stops for people who prefer reduced motion.
 * To restyle: colors come from the ride-* tokens in index.css; speeds are in HERO_CSS below.
 */
import type { ReactNode } from "react";
import type { FormType } from "./RideForm";

const COPY: Record<FormType, { title: string; caption: string; badge: string }> = {
  bike: { title: "Bike", caption: "Fast and economical for solo rides", badge: "1 seat" },
  car: { title: "Car", caption: "Private comfort, door to door", badge: "Up to 4 seats" },
  shared: {
    title: "Shared ride",
    caption: "Split the fare with fellow students",
    badge: "Cost sharing",
  },
  nsu_bus: { title: "NSU Bus", caption: "Official campus shuttle routes", badge: "Scheduled" },
};

const HERO_CSS = `
@keyframes ride-hero-sky { to { transform: translateX(-420px); } }
@keyframes ride-hero-lane { to { stroke-dashoffset: -30; } }
@keyframes ride-hero-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-1.6px); } }
@keyframes ride-hero-spin { to { transform: rotate(360deg); } }
@keyframes ride-hero-in { from { transform: translateX(70px); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes ride-hero-fade { from { transform: translateY(6px); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes ride-hero-speed { 0% { opacity: 0; transform: translateX(12px); } 35% { opacity: 1; } 100% { opacity: 0; transform: translateX(-26px); } }
.ride-hero-sky { animation: ride-hero-sky 26s linear infinite; }
.ride-hero-lane { animation: ride-hero-lane 0.45s linear infinite; }
.ride-hero-vehicle { animation: ride-hero-in 0.55s cubic-bezier(0.23, 1, 0.32, 1) both; }
.ride-hero-bob { animation: ride-hero-bob 1.1s ease-in-out infinite; }
.ride-hero-wheel { transform-box: fill-box; transform-origin: center; animation: ride-hero-spin 0.5s linear infinite; }
.ride-hero-speed line { animation: ride-hero-speed 1s ease-out infinite; }
.ride-hero-speed line:nth-child(2) { animation-delay: 0.3s; }
.ride-hero-speed line:nth-child(3) { animation-delay: 0.6s; }
.ride-hero-text { animation: ride-hero-fade 0.4s ease-out both; }
@media (prefers-reduced-motion: reduce) { .ride-hero * { animation: none !important; } }
`;

/** [x, width, height] of the faint skyline blocks behind the road. */
const SKYLINE: [number, number, number][] = [
  [0, 26, 34],
  [30, 18, 52],
  [52, 30, 26],
  [86, 22, 60],
  [112, 34, 40],
  [150, 20, 30],
  [174, 28, 56],
  [206, 24, 38],
  [234, 32, 46],
  [270, 20, 64],
  [294, 30, 32],
  [328, 24, 50],
  [356, 28, 36],
  [388, 32, 44],
];
const GROUND = 128;

function Wheel({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} className="fill-ride-ink stroke-white" strokeWidth="3" />
      <g className="ride-hero-wheel stroke-white/70" strokeWidth="1.6" strokeLinecap="round">
        <line x1={cx - r + 4} y1={cy} x2={cx + r - 4} y2={cy} />
        <line x1={cx} y1={cy - r + 4} x2={cx} y2={cy + r - 4} />
      </g>
      <circle cx={cx} cy={cy} r="2" className="fill-white" />
    </g>
  );
}

function SpeedLines() {
  return (
    <g className="ride-hero-speed stroke-white/50" strokeWidth="2" strokeLinecap="round">
      <line x1="96" y1="62" x2="122" y2="62" />
      <line x1="106" y1="74" x2="136" y2="74" />
      <line x1="98" y1="52" x2="116" y2="52" />
    </g>
  );
}

/** Each vehicle is drawn around x = 200 with its wheels touching y = 96 (shifted onto the road by the parent). */
const VEHICLES: Record<FormType, ReactNode> = {
  bike: (
    <g>
      <SpeedLines />
      <path
        d="M165 83 L182 64 L206 64 L220 56 L228 60 L237 83"
        fill="none"
        className="stroke-white"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M186 66 L204 66 L206 80 L190 80 Z" className="fill-white/80" />
      <path d="M196 64 L214 57 L222 62 L206 66 Z" className="fill-ride-coral" />
      <path d="M170 63 L192 63" className="stroke-white" strokeWidth="4" strokeLinecap="round" />
      {/* rider */}
      <path d="M190 62 L198 44" className="stroke-white" strokeWidth="6" strokeLinecap="round" />
      <path d="M198 48 L219 55" className="stroke-white" strokeWidth="4" strokeLinecap="round" />
      <path
        d="M188 64 L196 78 L208 78"
        fill="none"
        className="stroke-white"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="201" cy="36" r="6.5" className="fill-white" />
      <path d="M194.5 35 A6.5 6.5 0 0 1 207.5 35 Z" className="fill-ride-coral" />
      <path d="M219 54 L227 51" className="stroke-white" strokeWidth="3" strokeLinecap="round" />
      <circle cx="233" cy="60" r="3" className="fill-ride-coral" />
      <Wheel cx={165} cy={83} r={13} />
      <Wheel cx={237} cy={83} r={13} />
    </g>
  ),
  car: (
    <g>
      <SpeedLines />
      <path
        d="M140 84 L140 74 Q140 67 148 66 L168 64 L183 50 Q186 47 191 47 L219 47 Q225 47 229 52 L240 64 L254 67 Q262 69 262 75 L262 84 Z"
        className="fill-white"
      />
      <path d="M189 51 L217 51 L228 63 L177 63 Z" className="fill-ride-ink/85" />
      <line x1="203" y1="51" x2="203" y2="63" className="stroke-white" strokeWidth="3" />
      <rect x="140" y="72" width="122" height="3" className="fill-ride-coral" />
      <rect x="254" y="68" width="8" height="4" rx="2" className="fill-ride-coral" />
      <rect x="140" y="68" width="6" height="4" rx="2" className="fill-ride-coral" />
      <circle cx="165" cy="84" r="16" className="fill-ride-ink" />
      <circle cx="237" cy="84" r="16" className="fill-ride-ink" />
      <Wheel cx={165} cy={84} r={12} />
      <Wheel cx={237} cy={84} r={12} />
    </g>
  ),
  shared: (
    <g>
      <SpeedLines />
      <path
        d="M138 84 L138 62 Q138 54 146 54 L226 54 Q233 54 237 59 L252 72 Q262 74 262 78 L262 84 Z"
        className="fill-white"
      />
      {[146, 174, 202].map((x, i) => (
        <g key={x}>
          <rect x={x} y="59" width="24" height="15" rx="4" className="fill-ride-ink/85" />
          <circle
            cx={x + 12}
            cy="67"
            r="4.5"
            className={i === 1 ? "fill-white/85" : "fill-ride-coral"}
          />
        </g>
      ))}
      <path d="M231 60 L239 60 L248 72 L231 72 Z" className="fill-ride-ink/85" />
      <rect x="138" y="76" width="124" height="3" className="fill-ride-coral" />
      <rect x="254" y="73" width="8" height="4" rx="2" className="fill-ride-coral" />
      <circle cx="164" cy="84" r="16" className="fill-ride-ink" />
      <circle cx="236" cy="84" r="16" className="fill-ride-ink" />
      <Wheel cx={164} cy={84} r={12} />
      <Wheel cx={236} cy={84} r={12} />
    </g>
  ),
  nsu_bus: (
    <g>
      <SpeedLines />
      <rect x="150" y="40" width="40" height="5" rx="2" className="fill-white/70" />
      <rect x="118" y="44" width="150" height="40" rx="7" className="fill-white" />
      {[0, 1, 2, 3, 4].map((i) => (
        <rect
          key={i}
          x={126 + i * 24}
          y="50"
          width="18"
          height="14"
          rx="3"
          className="fill-ride-ink/85"
        />
      ))}
      <rect x="248" y="50" width="14" height="22" rx="3" className="fill-ride-ink/85" />
      <rect x="118" y="66" width="150" height="10" className="fill-ride-coral" />
      <text x="172" y="74.5" fontSize="8" fontWeight="800" letterSpacing="1" className="fill-white">
        NSU
      </text>
      <circle cx="150" cy="84" r="16" className="fill-ride-ink" />
      <circle cx="236" cy="84" r="16" className="fill-ride-ink" />
      <Wheel cx={150} cy={84} r={12} />
      <Wheel cx={236} cy={84} r={12} />
    </g>
  ),
};

export function RideHero({ kind }: { kind: FormType }) {
  const c = COPY[kind];
  return (
    <div
      className="ride-hero relative h-40 overflow-hidden rounded-3xl bg-ride-ink shadow-sm"
      role="img"
      aria-label={`${c.title}: ${c.caption}`}
    >
      <style>{HERO_CSS}</style>
      {/* "meet" scales by height so the whole vehicle (and the rider's head) is always visible; the scene overflows sideways to fill wide cards. */}
      <svg
        viewBox="0 0 420 160"
        preserveAspectRatio="xMaxYMax meet"
        className="absolute inset-0 h-full w-full overflow-visible"
        aria-hidden
      >
        <g className="ride-hero-sky fill-white/10">
          {[-1260, -840, -420, 0, 420, 840].map((dx) =>
            SKYLINE.map(([x, w, h]) => (
              <rect key={`${dx}-${x}`} x={x + dx} y={GROUND - h} width={w} height={h} rx="2" />
            )),
          )}
        </g>
        <rect x="-1500" y={GROUND} width="3400" height="32" className="fill-black/25" />
        <line
          x1="-1500"
          y1="146"
          x2="1900"
          y2="146"
          className="ride-hero-lane stroke-white/40"
          strokeWidth="2"
          strokeDasharray="16 14"
        />
        <g transform="translate(95 32)">
          <g key={kind} className="ride-hero-vehicle">
            <g className="ride-hero-bob">{VEHICLES[kind]}</g>
          </g>
        </g>
      </svg>

      <div className="relative flex h-full flex-col justify-between p-4">
        <div key={kind} className="ride-hero-text">
          <p className="text-[10px] font-bold tracking-[0.18em] text-ride-card/60 uppercase">
            Your ride
          </p>
          <h2 className="mt-1 text-2xl font-bold text-ride-card">{c.title}</h2>
          <p className="mt-0.5 max-w-44 text-[11px] leading-snug text-ride-card/70">{c.caption}</p>
        </div>
        <span className="w-fit rounded-full bg-ride-card/10 px-2.5 py-1 text-[10px] font-bold text-ride-card/90">
          {c.badge}
        </span>
      </div>
    </div>
  );
}
