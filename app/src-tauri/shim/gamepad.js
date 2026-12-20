// Bounce House gamepad shim: the document-start script every pane runs in
// every frame. The page's Gamepad API shows only the pads routed to this pane,
// from snapshots the app pushes in; the browser's own gamepads are hidden.
// Contract: docs/specs/gamepad-routing.md -> "What a page sees".
(() => {
  'use strict';
  if (window.__bouncehousePads) return;

  const BUTTONS = 17;
  const AXES = 4;
  // The message a frame passes its snapshot to its child frames with.
  const KEY = '__bouncehousePads';
  const HELLO = '__bouncehousePadsHello';

  const GamepadProto = typeof Gamepad === 'function' ? Gamepad.prototype : Object.prototype;
  const ButtonProto = typeof GamepadButton === 'function' ? GamepadButton.prototype : Object.prototype;

  /** index -> { seq, id, gamepad } */
  let current = new Map();
  let lastSnapshot = { pads: [] };

  const define = (target, props) => {
    for (const [name, value] of Object.entries(props)) {
      Object.defineProperty(target, name, { value, enumerable: true });
    }
    return Object.freeze(target);
  };

  const makeButton = (value, pressed) =>
    define(Object.create(ButtonProto), { pressed, touched: pressed, value });

  const makeGamepad = (pad, timestamp) => {
    const buttons = [];
    for (let i = 0; i < BUTTONS; i++) {
      buttons.push(makeButton(Number(pad.buttons[i]) || 0, ((pad.pressed >>> i) & 1) === 1));
    }
    const axes = [];
    for (let i = 0; i < AXES; i++) axes.push(Number(pad.axes[i]) || 0);
    return define(Object.create(GamepadProto), {
      id: String(pad.id),
      index: pad.index,
      connected: true,
      mapping: 'standard',
      timestamp,
      buttons: Object.freeze(buttons),
      axes: Object.freeze(axes),
      vibrationActuator: null,
      hapticActuators: Object.freeze([]),
    });
  };

  const disconnectedCopy = (gamepad) =>
    define(Object.create(GamepadProto), {
      id: gamepad.id,
      index: gamepad.index,
      connected: false,
      mapping: gamepad.mapping,
      timestamp: gamepad.timestamp,
      buttons: gamepad.buttons,
      axes: gamepad.axes,
      vibrationActuator: null,
      hapticActuators: gamepad.hapticActuators,
    });

  const fire = (type, gamepad) => {
    const event = new Event(type);
    Object.defineProperty(event, 'gamepad', { value: gamepad, enumerable: true });
    window.dispatchEvent(event);
  };

  const forward = (snapshot) => {
    for (let i = 0; i < window.frames.length; i++) {
      try {
        window.frames[i].postMessage({ [KEY]: snapshot }, '*');
      } catch {
        // A frame that went away between length and index.
      }
    }
  };

  const apply = (snapshot) => {
    if (!snapshot || !Array.isArray(snapshot.pads)) return;
    lastSnapshot = snapshot;
    const now = performance.now();
    const next = new Map();
    const connected = [];
    for (const pad of snapshot.pads) {
      if (!Number.isInteger(pad.index) || pad.index < 0) continue;
      const old = current.get(pad.index);
      if (old && old.id === pad.id && old.seq === pad.seq) {
        next.set(pad.index, old);
        continue;
      }
      const entry = { id: pad.id, seq: pad.seq, gamepad: makeGamepad(pad, now) };
      next.set(pad.index, entry);
      if (!old || old.id !== pad.id) {
        if (old) fire('gamepaddisconnected', disconnectedCopy(old.gamepad));
        connected.push(entry.gamepad);
      }
    }
    const gone = [];
    for (const [index, old] of current) {
      if (!next.has(index)) gone.push(disconnectedCopy(old.gamepad));
    }
    current = next;
    for (const gamepad of gone) fire('gamepaddisconnected', gamepad);
    for (const gamepad of connected) fire('gamepadconnected', gamepad);
    forward(snapshot);
  };

  function getGamepads() {
    let length = 0;
    for (const index of current.keys()) length = Math.max(length, index + 1);
    const out = new Array(length).fill(null);
    for (const [index, entry] of current) out[index] = entry.gamepad;
    return out;
  }

  Object.defineProperty(Navigator.prototype, 'getGamepads', {
    value: getGamepads,
    writable: true,
    configurable: true,
  });

  // The browser's own connection events would name pads this pane was not
  // given; untrusted ones are the shim's own.
  const hideNative = (event) => {
    if (event.isTrusted) event.stopImmediatePropagation();
  };
  window.addEventListener('gamepadconnected', hideNative, true);
  window.addEventListener('gamepaddisconnected', hideNative, true);

  if (window === window.top) {
    // The app pushes snapshots into the top frame only.
    Object.defineProperty(window, '__bouncehousePads', { value: apply });
    window.addEventListener('message', (event) => {
      if (event.data && event.data[HELLO] === true && event.source) {
        try {
          event.source.postMessage({ [KEY]: lastSnapshot }, '*');
        } catch {}
      }
    });
  } else {
    // A child frame takes snapshots from its parent alone, and passes them on.
    Object.defineProperty(window, '__bouncehousePads', { value: () => {} });
    window.addEventListener('message', (event) => {
      if (event.source !== window.parent || !event.data) return;
      if (KEY in event.data) apply(event.data[KEY]);
    });
    window.addEventListener('message', (event) => {
      if (event.data && event.data[HELLO] === true && event.source && event.source !== window.parent) {
        try {
          event.source.postMessage({ [KEY]: lastSnapshot }, '*');
        } catch {}
      }
    });
    try {
      window.parent.postMessage({ [HELLO]: true }, '*');
    } catch {}
  }
})();
