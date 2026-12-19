/*
 * Only one voice note plays at a time across the page. A player claims the turn when it starts,
 * which pauses whichever one had it; recording a new note pauses whatever is playing.
 */

type Turn = { pause: () => void };

let current: Turn | null = null;

/** Takes the turn: the note that had it is paused. */
export function claimPlayback(turn: Turn) {
  if (current && current !== turn) current.pause();
  current = turn;
}

/** Gives the turn back (paused, ended, or unmounted). */
export function releasePlayback(turn: Turn) {
  if (current === turn) current = null;
}

/** Pauses whatever is playing. */
export function stopAllVoice() {
  const turn = current;
  current = null;
  turn?.pause();
}
