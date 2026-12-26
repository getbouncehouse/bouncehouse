// Bounce House gamepad shim: the document-start script every pane runs in
// every frame. The page's Gamepad API shows only the pads routed to this pane,
// from snapshots the app pushes in; the browser's own gamepads are hidden.
// Contract: docs/specs/gamepad-routing.md -> "What a page sees".
(() => {
  'use strict';

  const BUTTONS = 17;
  const AXES = 4;
  // The message a frame passes its snapshot to its child frames with.
  const KEY = '__bouncehousePads';
  const HELLO = '__bouncehousePadsHello';
  // Where another document-start script asks to hear of each window adopted.
  const ADOPT = '__bouncehouseAdopt';

  /**
   * Installs the shim in `w`, a window of the realm this script runs in or a
   * same-origin child window it reaches. Returns that window's apply, or null
   * if it already had the shim.
   */
  const install = (w) => {
    if (Object.prototype.hasOwnProperty.call(w, KEY)) return null;

    const GamepadProto = typeof w.Gamepad === 'function' ? w.Gamepad.prototype : w.Object.prototype;
    const ButtonProto = typeof w.GamepadButton === 'function' ? w.GamepadButton.prototype : w.Object.prototype;

    /** index -> { seq, id, gamepad } */
    let current = new Map();
    let lastSnapshot = { pads: [] };

    const define = (target, props) => {
      for (const [name, value] of Object.entries(props)) {
        Object.defineProperty(target, name, { value, enumerable: true });
      }
      return Object.freeze(target);
    };
    // Arrays of the page's own realm, so `instanceof Array` holds there.
    const frozenArray = (items) => Object.freeze(w.Array.from(items));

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
        buttons: frozenArray(buttons),
        axes: frozenArray(axes),
        vibrationActuator: null,
        hapticActuators: frozenArray([]),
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
      const event = new w.Event(type);
      Object.defineProperty(event, 'gamepad', { value: gamepad, enumerable: true });
      w.dispatchEvent(event);
    };

    // A same-origin child window the shim did not run in (a fresh `about:blank`
    // frame, say) would show the browser's own pads: install there, and hand it
    // the latest snapshot at once. A cross-origin window throws, and runs the
    // shim itself.
    const adopted = new WeakMap();
    const adopters = [];
    const tell = (adopter, child) => {
      try {
        adopter(child);
      } catch {}
    };
    const adopt = (child) => {
      try {
        if (!child || child === w || typeof child.Navigator !== 'function') return;
        const applyChild = install(child);
        if (!applyChild) return;
        // A frame's WindowProxy outlives its document: remember which realm
        // this apply belongs to.
        adopted.set(child, { realm: child.Navigator, apply: applyChild });
        applyChild(lastSnapshot);
        for (const adopter of adopters) tell(adopter, child);
      } catch {}
    };
    const adoptFrames = () => {
      for (let i = 0; i < w.frames.length; i++) adopt(w.frames[i]);
    };

    const sameRealm = (child, realm) => {
      try {
        return child.Navigator === realm;
      } catch {
        return false; // Now cross-origin.
      }
    };

    // The storage shim installs itself in each adopted window through this:
    // those already adopted now, the rest as they are.
    Object.defineProperty(w, ADOPT, {
      value: (adopter) => {
        if (typeof adopter !== 'function') return;
        adopters.push(adopter);
        for (let i = 0; i < w.frames.length; i++) {
          try {
            const child = w.frames[i];
            const entry = adopted.get(child);
            if (entry && sameRealm(child, entry.realm)) tell(adopter, child);
          } catch {}
        }
      },
    });

    const forward = (snapshot) => {
      for (let i = 0; i < w.frames.length; i++) {
        try {
          // A frame this window adopted takes the snapshot directly, the rest
          // by message.
          const child = w.frames[i];
          const entry = adopted.get(child);
          if (entry && sameRealm(child, entry.realm)) entry.apply(snapshot);
          else child.postMessage({ [KEY]: snapshot }, '*');
        } catch {
          // A frame that went away between length and index.
        }
      }
    };

    const apply = (snapshot) => {
      if (!snapshot || !Array.isArray(snapshot.pads)) return;
      lastSnapshot = snapshot;
      const now = w.performance.now();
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
      const out = new w.Array(length).fill(null);
      for (const [index, entry] of current) out[index] = entry.gamepad;
      return out;
    }

    Object.defineProperty(w.Navigator.prototype, 'getGamepads', {
      value: getGamepads,
      writable: true,
      configurable: true,
    });

    // The browser's own connection events would name pads this pane was not
    // given; untrusted ones are the shim's own.
    const hideNative = (event) => {
      if (event.isTrusted) event.stopImmediatePropagation();
    };
    w.addEventListener('gamepadconnected', hideNative, true);
    w.addEventListener('gamepaddisconnected', hideNative, true);

    // A pointer a pad moves must not start a drag of a link, an image or
    // anything draggable: the system's drag follows the real mouse, so it would
    // never end. The page gets plain moves in its place. A page's own
    // (untrusted) drag events pass.
    w.addEventListener(
      'dragstart',
      (event) => {
        if (!event.isTrusted || !lastSnapshot.pointing) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );

    // Every way a page reaches a child window: through the frame element, by
    // index (`frames[i]`, which nothing can intercept, so the shim installs as
    // soon as a frame joins the document), or from `open`.
    const afterGet = (proto, name, toWindow) => {
      const d = proto && Object.getOwnPropertyDescriptor(proto, name);
      if (!d || !d.get) return;
      Object.defineProperty(proto, name, {
        ...d,
        get() {
          const value = d.get.call(this);
          adopt(toWindow(value));
          return value;
        },
      });
    };
    for (const element of ['HTMLIFrameElement', 'HTMLFrameElement', 'HTMLObjectElement', 'HTMLEmbedElement']) {
      const proto = w[element] && w[element].prototype;
      afterGet(proto, 'contentWindow', (win) => win);
      afterGet(proto, 'contentDocument', (doc) => doc && doc.defaultView);
    }

    const thenAdopt = (proto, name) => {
      const original = proto && Object.prototype.hasOwnProperty.call(proto, name) && proto[name];
      if (typeof original !== 'function') return;
      proto[name] = function (...args) {
        try {
          return original.apply(this, args);
        } finally {
          adoptFrames();
        }
      };
    };
    const setThenAdopt = (proto, name) => {
      const d = proto && Object.getOwnPropertyDescriptor(proto, name);
      if (!d || !d.set) return;
      Object.defineProperty(proto, name, {
        ...d,
        set(value) {
          try {
            d.set.call(this, value);
          } finally {
            adoptFrames();
          }
        },
      });
    };
    const inserters = {
      Node: ['appendChild', 'insertBefore', 'replaceChild'],
      Element: ['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren', 'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe', 'moveBefore'],
      CharacterData: ['before', 'after', 'replaceWith'],
      DocumentType: ['before', 'after', 'replaceWith'],
      Document: ['append', 'prepend', 'replaceChildren', 'write', 'writeln', 'moveBefore'],
      DocumentFragment: ['append', 'prepend', 'replaceChildren', 'moveBefore'],
      Range: ['insertNode', 'surroundContents'],
    };
    for (const [type, names] of Object.entries(inserters)) {
      for (const name of names) thenAdopt(w[type] && w[type].prototype, name);
    }
    setThenAdopt(w.Element && w.Element.prototype, 'innerHTML');
    setThenAdopt(w.Element && w.Element.prototype, 'outerHTML');
    setThenAdopt(w.ShadowRoot && w.ShadowRoot.prototype, 'innerHTML');
    thenAdopt(w.ShadowRoot && w.ShadowRoot.prototype, 'setHTMLUnsafe');
    // A frame's next document is a new window: catch one the shim did not run in
    // when it loads. Load does not bubble, but it does pass the capture phase.
    w.addEventListener('load', adoptFrames, true);
    if (typeof w.open === 'function') {
      const open = w.open;
      w.open = function (...args) {
        const opened = open.apply(this, args);
        adopt(opened);
        return opened;
      };
    }

    if (w === w.top) {
      // The app pushes snapshots into the top frame only. A window from `open`
      // is a top frame too, and so shows no pads at all.
      Object.defineProperty(w, KEY, { value: apply });
      w.addEventListener('message', (event) => {
        if (event.data && event.data[HELLO] === true && event.source) {
          try {
            event.source.postMessage({ [KEY]: lastSnapshot }, '*');
          } catch {}
        }
      });
    } else {
      // A child frame takes snapshots from its parent alone, and passes them on.
      Object.defineProperty(w, KEY, { value: () => {} });
      w.addEventListener('message', (event) => {
        if (event.source !== w.parent || !event.data) return;
        if (KEY in event.data) apply(event.data[KEY]);
      });
      w.addEventListener('message', (event) => {
        if (event.data && event.data[HELLO] === true && event.source && event.source !== w.parent) {
          try {
            event.source.postMessage({ [KEY]: lastSnapshot }, '*');
          } catch {}
        }
      });
      try {
        w.parent.postMessage({ [HELLO]: true }, '*');
      } catch {}
    }
    adoptFrames();
    return apply;
  };

  install(window);
})();
