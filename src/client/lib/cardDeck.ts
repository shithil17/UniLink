/**
 * Pure maths for the stacked photo deck: where each card rests in the pile, how a dragged card tilts,
 * and when a release flings the top card off. The deck component owns the pointer events and the DOM;
 * nothing here touches either, so it is unit tested on its own.
 *
 * These are UI motion constants, not server limits, so they live here and not in `limits.ts`.
 */

/** Pointer travel (px) under which a press is a tap, not a drag. */
export const TAP_SLOP = 6;
/** A release this far (px) from where the drag began flings the card, whatever the speed. */
export const FLING_DISTANCE = 96;
/** A release faster than this (px per ms) flings the card once it has moved `FLICK_MIN_DISTANCE`. */
export const FLICK_VELOCITY = 0.6;
/** A flick needs this much travel (px), so a fast twitch on a tap does not throw the card. */
export const FLICK_MIN_DISTANCE = 28;
/** Release velocity is read over the pointer samples from this many ms before the release. */
export const VELOCITY_WINDOW_MS = 100;
/** A dragged card turns this many degrees per px of sideways travel, up to `DRAG_TILT_MAX`. */
export const DRAG_TILT_PER_PX = 0.06;
export const DRAG_TILT_MAX = 12;
/** How the cards behind the top one sit: each step down is lower and smaller. */
export const DEPTH_DROP_PX = 8;
export const DEPTH_SCALE = 0.03;
/** Cards deeper than this are drawn at this depth, faded out. */
export const VISIBLE_DEPTH = 2;
/** Each card keeps its own tilt while it is in the pile (by photo index), like loose prints. */
export const PILE_TILTS = [-5, 4, -3.5, 5.5] as const;

export type Pose = { x: number; y: number; scale: number; rotate: number; opacity: number };
export type PointerSample = { t: number; x: number; y: number };

/** Where card `index` rests at `depth` (0 is the top card). Reduced motion stacks them flat. */
export function pilePose(depth: number, index: number, reduced: boolean): Pose {
  if (reduced) return { x: 0, y: 0, scale: 1, rotate: 0, opacity: depth === 0 ? 1 : 0 };
  if (depth === 0) return { x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 };
  const step = Math.min(depth, VISIBLE_DEPTH);
  return {
    x: 0,
    y: step * DEPTH_DROP_PX,
    scale: 1 - step * DEPTH_SCALE,
    rotate: PILE_TILTS[index % PILE_TILTS.length]!,
    opacity: depth > VISIBLE_DEPTH ? 0 : 1,
  };
}

/** The tilt of the top card while it is dragged `dx` px sideways. */
export function dragTilt(dx: number): number {
  return Math.max(-DRAG_TILT_MAX, Math.min(DRAG_TILT_MAX, dx * DRAG_TILT_PER_PX));
}

/** Release speed in px per ms, from the samples inside the last `VELOCITY_WINDOW_MS`. */
export function releaseVelocity(samples: readonly PointerSample[]): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const first = samples.find((s) => last.t - s.t <= VELOCITY_WINDOW_MS) ?? last;
  const dt = last.t - first.t;
  if (dt <= 0) return 0;
  return Math.hypot(last.x - first.x, last.y - first.y) / dt;
}

/** Whether releasing a card dragged by (dx, dy) at `velocity` px/ms throws it off the pile. */
export function shouldFling(dx: number, dy: number, velocity: number): boolean {
  const distance = Math.hypot(dx, dy);
  if (distance >= FLING_DISTANCE) return true;
  return distance >= FLICK_MIN_DISTANCE && velocity >= FLICK_VELOCITY;
}

/** The unit direction of a drag, or straight left when there is none (the next-button throw). */
export function flingDirection(dx: number, dy: number): { x: number; y: number } {
  const length = Math.hypot(dx, dy);
  return length === 0 ? { x: -1, y: 0 } : { x: dx / length, y: dy / length };
}
