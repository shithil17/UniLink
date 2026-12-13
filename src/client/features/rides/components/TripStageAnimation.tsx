import { CheckCircle2, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import type { TripStatus } from "../../../../shared/schemas/rides";

export type AnimationStage = "searching" | TripStatus;
type VehicleKind = "bike" | "car" | "shared" | "nsu_bus";

interface TripStageAnimationProps {
  stage: AnimationStage;
  rideType: string;
  title: string;
  subtitle?: string;
  badgeText?: string;
}

const STAGE_CSS = `
@keyframes ride-stage-sky { to { transform: translateX(-420px); } }
@keyframes ride-stage-lane { to { stroke-dashoffset: -30; } }
@keyframes ride-stage-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-1.8px); } }
@keyframes ride-stage-spin { to { transform: rotate(360deg); } }
@keyframes ride-stage-speed { 0% { opacity: 0; transform: translateX(12px); } 35% { opacity: 1; } 100% { opacity: 0; transform: translateX(-26px); } }
@keyframes ride-stage-arrive { from { transform: translateX(-48px); opacity: 0.4; } to { transform: translateX(0); opacity: 1; } }
@keyframes ride-stage-wave { 0%, 100% { transform: rotate(0deg); } 50% { transform: rotate(-22deg); } }
@keyframes ride-stage-walk { 0%, 100% { transform: translateX(0px) translateY(0px); } 50% { transform: translateX(12px) translateY(-2px); } }
@keyframes ride-stage-radar { 0% { transform: scale(0.6); opacity: 0.8; } 100% { transform: scale(1.75); opacity: 0; } }

.ride-stage-sky { animation: ride-stage-sky 24s linear infinite; }
.ride-stage-lane { animation: ride-stage-lane 0.45s linear infinite; }
.ride-stage-bob { animation: ride-stage-bob 1s ease-in-out infinite; }
.ride-stage-wheel { transform-box: fill-box; transform-origin: center; animation: ride-stage-spin 0.48s linear infinite; }
.ride-stage-speed line { animation: ride-stage-speed 1s ease-out infinite; }
.ride-stage-speed line:nth-child(2) { animation-delay: 0.3s; }
.ride-stage-speed line:nth-child(3) { animation-delay: 0.6s; }
.ride-stage-arrive { animation: ride-stage-arrive 1.1s cubic-bezier(0.22, 1, 0.36, 1) both; }
.ride-stage-wave { transform-box: fill-box; transform-origin: bottom left; animation: ride-stage-wave 0.9s ease-in-out infinite; }
.ride-stage-walk { animation: ride-stage-walk 2s ease-in-out infinite; }
.ride-stage-radar { transform-box: fill-box; transform-origin: center; animation: ride-stage-radar 1.8s ease-out infinite; }
.ride-stage-radar-2 { transform-box: fill-box; transform-origin: center; animation: ride-stage-radar 1.8s ease-out 0.7s infinite; }

@media (prefers-reduced-motion: reduce) { .ride-stage * { animation: none !important; } }
`;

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

function Wheel({ cx, cy, r, moving }: { cx: number; cy: number; r: number; moving: boolean }) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} className="fill-ride-ink stroke-white" strokeWidth="3" />
      <g
        className={`${moving ? "ride-stage-wheel" : ""} stroke-white/70`}
        strokeWidth="1.6"
        strokeLinecap="round"
      >
        <line x1={cx - r + 4} y1={cy} x2={cx + r - 4} y2={cy} />
        <line x1={cx} y1={cy - r + 4} x2={cx} y2={cy + r - 4} />
      </g>
      <circle cx={cx} cy={cy} r="2" className="fill-white" />
    </g>
  );
}

function SpeedLines() {
  return (
    <g className="ride-stage-speed stroke-white/50" strokeWidth="2" strokeLinecap="round">
      <line x1="94" y1="94" x2="120" y2="94" />
      <line x1="104" y1="106" x2="134" y2="106" />
      <line x1="96" y1="84" x2="114" y2="84" />
    </g>
  );
}

/**
 * All vehicles are drawn directly with wheel bottoms touching GROUND (y = 128),
 * so no parent translate is needed and the rider's head stays well below the top overlay.
 */
function renderVehicle(kind: VehicleKind, moving: boolean, withPassenger = false): ReactNode {
  if (kind === "car") {
    return (
      <g>
        {moving && <SpeedLines />}
        <path
          d="M140 116 L140 106 Q140 99 148 98 L168 96 L183 82 Q186 79 191 79 L219 79 Q225 79 229 84 L240 96 L254 99 Q262 101 262 107 L262 116 Z"
          className="fill-white"
        />
        <path d="M189 83 L217 83 L228 95 L177 95 Z" className="fill-ride-ink/85" />
        {/* Driver silhouette in front window */}
        <circle cx="212" cy="90" r="4" className="fill-white/90" />
        {/* Passenger silhouette in rear window when in_progress */}
        {withPassenger && <circle cx="192" cy="90" r="4" className="fill-ride-coral" />}
        <line x1="203" y1="83" x2="203" y2="95" className="stroke-white" strokeWidth="3" />
        <rect x="140" y="104" width="122" height="3" className="fill-ride-coral" />
        <rect x="254" y="100" width="8" height="4" rx="2" className="fill-ride-coral" />
        <rect x="140" y="100" width="6" height="4" rx="2" className="fill-ride-coral" />
        <circle cx="165" cy="116" r="15" className="fill-ride-ink" />
        <circle cx="237" cy="116" r="15" className="fill-ride-ink" />
        <Wheel cx={165} cy={116} r={12} moving={moving} />
        <Wheel cx={237} cy={116} r={12} moving={moving} />
      </g>
    );
  }

  if (kind === "shared") {
    return (
      <g>
        {moving && <SpeedLines />}
        <path
          d="M138 116 L138 94 Q138 86 146 86 L226 86 Q233 86 237 91 L252 104 Q262 106 262 110 L262 116 Z"
          className="fill-white"
        />
        {[146, 174, 202].map((x, i) => (
          <g key={x}>
            <rect x={x} y="91" width="24" height="15" rx="4" className="fill-ride-ink/85" />
            <circle
              cx={x + 12}
              cy="99"
              r="4.5"
              className={i === 1 ? "fill-white/85" : "fill-ride-coral"}
            />
          </g>
        ))}
        <path d="M231 92 L239 92 L248 104 L231 104 Z" className="fill-ride-ink/85" />
        <rect x="138" y="108" width="124" height="3" className="fill-ride-coral" />
        <rect x="254" y="105" width="8" height="4" rx="2" className="fill-ride-coral" />
        <circle cx="164" cy="116" r="15" className="fill-ride-ink" />
        <circle cx="236" cy="116" r="15" className="fill-ride-ink" />
        <Wheel cx={164} cy={116} r={12} moving={moving} />
        <Wheel cx={236} cy={116} r={12} moving={moving} />
      </g>
    );
  }

  // Bike: wheels at cy=115, r=13 -> bottom at 128 (GROUND)
  return (
    <g>
      {moving && <SpeedLines />}
      <path
        d="M165 115 L182 96 L206 96 L220 88 L228 92 L237 115"
        fill="none"
        className="stroke-white"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M186 98 L204 98 L206 112 L190 112 Z" className="fill-white/80" />
      <path d="M196 96 L214 89 L222 94 L206 98 Z" className="fill-ride-coral" />
      <path d="M168 95 L193 95" className="stroke-white" strokeWidth="4" strokeLinecap="round" />

      {/* Pillion Passenger on the back seat when trip is in_progress */}
      {withPassenger && (
        <g>
          {/* Cute backpack */}
          <rect x="163" y="75" width="6" height="12" rx="3" className="fill-ride-coral" />
          {/* Passenger torso */}
          <path
            d="M174 93 L178 76"
            className="stroke-white"
            strokeWidth="5.5"
            strokeLinecap="round"
          />
          {/* Holding onto rider */}
          <path
            d="M177 81 L191 86"
            className="stroke-white"
            strokeWidth="3.5"
            strokeLinecap="round"
          />
          {/* Passenger leg */}
          <path
            d="M173 95 L178 109 L186 109"
            fill="none"
            className="stroke-white"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Passenger head + coral helmet */}
          <circle cx="179" cy="68" r="6" className="fill-white" />
          <path d="M173 67 A6 6 0 0 1 185 67 Z" className="fill-ride-coral" />
        </g>
      )}

      {/* Primary Rider (Driver) */}
      <path d="M193 94 L200 76" className="stroke-white" strokeWidth="6" strokeLinecap="round" />
      <path d="M200 80 L220 87" className="stroke-white" strokeWidth="4" strokeLinecap="round" />
      <path
        d="M191 96 L198 110 L209 110"
        fill="none"
        className="stroke-white"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="203" cy="68" r="6.5" className="fill-white" />
      <path d="M196.5 67 A6.5 6.5 0 0 1 209.5 67 Z" className="fill-ride-coral" />
      <path d="M219 86 L227 83" className="stroke-white" strokeWidth="3" strokeLinecap="round" />
      <circle cx="233" cy="92" r="3" className="fill-ride-coral" />
      <Wheel cx={165} cy={115} r={13} moving={moving} />
      <Wheel cx={237} cy={115} r={13} moving={moving} />
    </g>
  );
}

function PassengerFigure({
  x,
  y,
  waving = true,
  walking = false,
}: {
  x: number;
  y: number;
  waving?: boolean;
  walking?: boolean;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className={walking ? "ride-stage-walk" : ""}>
        <rect x="-11" y="-33" width="6" height="13" rx="3" className="fill-ride-coral" />
        <line
          x1="-3"
          y1="-16"
          x2="-5"
          y2="0"
          className="stroke-white"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <line
          x1="3"
          y1="-16"
          x2="6"
          y2="0"
          className="stroke-white"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <line
          x1="0"
          y1="-34"
          x2="0"
          y2="-16"
          className="stroke-white"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
        <line
          x1="-3"
          y1="-30"
          x2="-9"
          y2="-20"
          className="stroke-white"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path
          d="M3 -30 L12 -40"
          className={`${waving ? "ride-stage-wave" : ""} stroke-white`}
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <circle cx="0" cy="-43" r="6" className="fill-white" />
        <path d="M-6 -44 A6 6 0 0 1 6 -44 Z" className="fill-ride-coral" />
      </g>
    </g>
  );
}

export function TripStageAnimation({
  stage,
  rideType,
  title,
  subtitle,
  badgeText,
}: TripStageAnimationProps) {
  const kind: VehicleKind =
    rideType === "car" || rideType === "shared" || rideType === "nsu_bus" ? rideType : "bike";

  const isMoving = stage === "searching" || stage === "driver_arriving" || stage === "in_progress";
  const scrollScenery = stage === "searching" || stage === "in_progress";

  return (
    <div
      className="ride-stage relative h-44 overflow-hidden rounded-3xl bg-ride-ink shadow-sm"
      role="img"
      aria-label={title}
    >
      <style>{STAGE_CSS}</style>

      <svg
        viewBox="0 0 420 165"
        preserveAspectRatio="xMidYMax meet"
        className="absolute inset-0 h-full w-full overflow-visible"
        aria-hidden
      >
        {/* City Skyline */}
        <g className={`${scrollScenery ? "ride-stage-sky" : ""} fill-white/10`}>
          {[-1260, -840, -420, 0, 420, 840].map((dx) =>
            SKYLINE.map(([x, w, h]) => (
              <rect key={`${dx}-${x}`} x={x + dx} y={GROUND - h} width={w} height={h} rx="2" />
            )),
          )}
        </g>

        {/* Road & Dashed Lane */}
        <rect x="-1500" y={GROUND} width="3400" height="37" className="fill-black/30" />
        <line
          x1="-1500"
          y1="145"
          x2="1900"
          y2="145"
          className={`${isMoving ? "ride-stage-lane" : ""} stroke-white/40`}
          strokeWidth="2"
          strokeDasharray="16 14"
        />

        {/* STAGE 1: SEARCHING */}
        {stage === "searching" && (
          <g>
            <circle
              cx="200"
              cy="98"
              r="34"
              fill="none"
              strokeWidth="2"
              className="ride-stage-radar stroke-ride-coral/70"
            />
            <circle
              cx="200"
              cy="98"
              r="34"
              fill="none"
              strokeWidth="1.5"
              className="ride-stage-radar-2 stroke-white/35"
            />
            <g className="ride-stage-bob">{renderVehicle(kind, true, false)}</g>
          </g>
        )}

        {/* STAGE 2: MATCHED / DRIVER ARRIVING */}
        {(stage === "matched" || stage === "driver_arriving") && (
          <>
            <g transform="translate(-45 0)">
              <g className="ride-stage-arrive">
                <g className={stage === "driver_arriving" ? "ride-stage-bob" : ""}>
                  {renderVehicle(kind, stage === "driver_arriving", false)}
                </g>
              </g>
            </g>

            <PassengerFigure x={292} y={GROUND} waving />
            <g transform="translate(320 96)">
              <line x1="0" y1="8" x2="0" y2="32" className="stroke-white/40" strokeWidth="2" />
              <circle cx="0" cy="4" r="6" className="fill-ride-coral" />
              <circle cx="0" cy="4" r="2.2" className="fill-white" />
            </g>
          </>
        )}

        {/* STAGE 3: IN PROGRESS — 2 people on Bike / inside Car */}
        {stage === "in_progress" && (
          <g className="ride-stage-bob">{renderVehicle(kind, true, true)}</g>
        )}

        {/* STAGE 4: COMPLETED — Vehicle parked, passenger stepping off */}
        {stage === "completed" && (
          <>
            <g transform="translate(-56 0)">{renderVehicle(kind, false, false)}</g>
            <PassengerFigure x={276} y={GROUND} waving walking />
            <g transform="translate(306 84)">
              <rect
                x="0"
                y="0"
                width="54"
                height="18"
                rx="9"
                className="fill-emerald-500/20 stroke-emerald-400/60"
                strokeWidth="1"
              />
              <text
                x="27"
                y="12"
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="700"
                className="fill-emerald-300"
              >
                Arrived!
              </text>
            </g>
          </>
        )}
      </svg>

      {/* Top Overlay: Status Pill + Vehicle Tag */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-3">
        <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-ride-card backdrop-blur-md">
          {stage === "completed" ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          ) : stage === "cancelled" ? (
            <XCircle className="h-3.5 w-3.5 text-rose-400" />
          ) : (
            <span className="relative flex h-2.5 w-2.5">
              <span
                className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                  stage === "in_progress" ? "bg-emerald-400" : "bg-ride-coral"
                }`}
              />
              <span
                className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                  stage === "in_progress" ? "bg-emerald-400" : "bg-ride-coral"
                }`}
              />
            </span>
          )}
          {title}
        </span>

        {badgeText && (
          <span className="rounded-full bg-ride-card/10 px-2.5 py-1 text-[10px] font-bold tracking-wider text-ride-card/90 uppercase backdrop-blur-md">
            {badgeText}
          </span>
        )}
      </div>

      {/* Bottom Subtitle Overlay */}
      {subtitle && (
        <div className="pointer-events-none absolute inset-x-0 bottom-1.5 px-4 text-center">
          <p className="truncate text-[11px] font-medium text-ride-card/85">{subtitle}</p>
        </div>
      )}
    </div>
  );
}
