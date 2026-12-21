// Gamepad reading for the player's own screens: moving between games with the
// d-pad or left stick and picking with A, and the hold-to-quit combo while a
// game runs. Inside Bounce House this page sees only its own pane's pads.

export type PadAction = 'up' | 'down' | 'left' | 'right' | 'pick' | 'back';

/** Standard-mapping button indices. */
const BUTTON = { a: 0, b: 1, select: 8, start: 9, up: 12, down: 13, left: 14, right: 15 } as const;
const STICK = 0.6;
/** How long Select and Start must be held together to quit a game. */
export const QUIT_HOLD_MS = 1000;

interface PadLike {
  buttons: readonly { pressed: boolean }[];
  axes: readonly number[];
}

const pressed = (pad: PadLike, index: number) => pad.buttons[index]?.pressed === true;

/** The actions a pad holds now, from its buttons and left stick. */
export function held(pad: PadLike): Set<PadAction> {
  const actions = new Set<PadAction>();
  const [x = 0, y = 0] = pad.axes;
  if (pressed(pad, BUTTON.up) || y < -STICK) actions.add('up');
  if (pressed(pad, BUTTON.down) || y > STICK) actions.add('down');
  if (pressed(pad, BUTTON.left) || x < -STICK) actions.add('left');
  if (pressed(pad, BUTTON.right) || x > STICK) actions.add('right');
  if (pressed(pad, BUTTON.a)) actions.add('pick');
  if (pressed(pad, BUTTON.b)) actions.add('back');
  return actions;
}

export const quitHeld = (pad: PadLike) => pressed(pad, BUTTON.select) && pressed(pad, BUTTON.start);

type Pads = () => readonly (PadLike | null)[];

/**
 * Calls `onAction` once per new press, and `onQuit` once Select and Start
 * have been held together for `QUIT_HOLD_MS`, on any pad this page sees.
 * Returns a function that stops it.
 */
export function watchPads(handlers: { onAction?: (action: PadAction) => void; onQuit?: () => void }, pads: Pads = () => navigator.getGamepads()) {
  const before = new Map<number, Set<PadAction>>();
  let quitSince: number | null = null;
  let frame = 0;
  const step = (now: number) => {
    let quitting = false;
    pads().forEach((pad, index) => {
      if (!pad) return;
      const actions = held(pad);
      const was = before.get(index) ?? new Set();
      for (const action of actions) if (!was.has(action)) handlers.onAction?.(action);
      before.set(index, actions);
      if (quitHeld(pad)) quitting = true;
    });
    if (!quitting) quitSince = null;
    else if (quitSince === null) quitSince = now;
    else if (now - quitSince >= QUIT_HOLD_MS) {
      quitSince = Number.POSITIVE_INFINITY;
      handlers.onQuit?.();
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
