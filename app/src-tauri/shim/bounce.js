// Bounce House storage shim: defines `window.bounce` at document start in a
// top-level document inside an app's URL scope, and in its same-origin
// frames. A top-level document outside every app gets one thing instead: a
// way to offer itself as an app. This file is one function; the app calls it with the pane's apps
// and installs the result as a document-start script of every frame.
// Contract: docs/specs/app-storage.md -> "The bounce object".
((cfg) => {
  'use strict';

  // What the app answers and pushes changes through, in the top frame only.
  const STORE = '__bouncehouseStore';
  // The gamepad shim's hook for same-origin windows no script ran in.
  const ADOPT = '__bouncehouseAdopt';
  // What `sdk/bounce.js` calls, in a document that is not an app, to ask to be one.
  const OFFER = '__bouncehouseOffer';
  const MAX_KEY_BYTES = 256;
  const MAX_VALUE_BYTES = 1 << 20;
  const MAX_TITLE_ID_BYTES = 128;

  const hasOwn = (object, name) => Object.prototype.hasOwnProperty.call(object, name);
  if (hasOwn(window, STORE) || hasOwn(window, OFFER) || hasOwn(window, 'bounce')) return;

  if (window !== window.top) {
    // A frame has `bounce` only as a same-origin frame of an app's document:
    // reaching into a cross-origin top throws.
    try {
      const join = window.top[STORE];
      if (typeof join === 'function') join({ adopt: window });
    } catch {}
    return;
  }

  // The same origin and path spelling the app resolves a URL with, so the two
  // agree on which app this is. The app decides; this only saves a page that
  // is not an app from having `bounce` at all.
  const origin = `${location.protocol}//${location.host}`;
  let app = null;
  for (const candidate of cfg.apps) {
    if (candidate.origin !== origin || !location.pathname.startsWith(candidate.path)) continue;
    if (!app || candidate.path.length > app.path.length) app = candidate;
  }

  // Everything a call's envelope passes through is taken now, before any page
  // script runs, and the envelope is built from strings alone: a page that
  // later replaces `JSON.stringify`, or adds `Object.prototype.toJSON`, never
  // sees the invoke key or this app's token.
  const { stringify } = JSON;
  const post = (() => {
    try {
      const webview = window.chrome && window.chrome.webview;
      if (webview && typeof webview.postMessage === 'function') return webview.postMessage.bind(webview);
    } catch {}
    try {
      const handler = window.webkit.messageHandlers.ipc;
      if (handler) return handler.postMessage.bind(handler);
    } catch {}
    const ipc = window.ipc;
    return ipc && typeof ipc.postMessage === 'function' ? (message) => ipc.postMessage(message) : null;
  })();
  const envelope =
    '{"cmd":"bounce_call","callback":0,"error":0,"options":{"customProtocolIpcBlocked":true},' +
    `"__TAURI_INVOKE_KEY__":${stringify(String(cfg.key))},"payload":`;

  if (!app) {
    // An offer says only that it was made: the app reads which page made it
    // from the pane, and a person decides.
    let offered = false;
    Object.defineProperty(window, OFFER, {
      value: () => {
        if (offered || !post) return;
        offered = true;
        post(`${envelope}{"op":"offer"}}`);
      },
    });
    return;
  }

  const head = `${envelope}{"token":${stringify(String(app.token))},"doc":`;
  const field = (name, value) => (value === undefined ? '' : `,"${name}":${stringify(value)}`);

  const btoa = window.btoa.bind(window);
  const atob = window.atob.bind(window);
  const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
  const objectTag = Object.prototype.toString;

  const newId = () => {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  /** The UTF-8 length of a string, or -1 if it holds a lone surrogate. */
  const utf8Length = (text) => {
    let length = 0;
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      if (unit < 0x80) length += 1;
      else if (unit < 0x800) length += 2;
      else if (unit < 0xd800 || unit > 0xdfff) length += 3;
      else if (unit < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        length += 4;
        i++;
      } else return -1;
    }
    return length;
  };

  const keyProblem = (key) => {
    if (typeof key !== 'string') return 'a key is a string';
    const length = utf8Length(key);
    if (length < 0) return 'a key is well-formed Unicode';
    if (length < 1 || length > MAX_KEY_BYTES) return `a key is 1 to ${MAX_KEY_BYTES} UTF-8 bytes`;
    return null;
  };

  const toBase64 = (bytes) => {
    // Each chunk is a multiple of three bytes, so the pieces join unpadded.
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x6000) {
      out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x6000)));
    }
    return out;
  };

  /** The fields that carry a value, or the name of the error it earns. */
  const encode = (value) => {
    const tag = typedArrayTag.call(value);
    if (tag === 'Uint8Array') {
      return value.length > MAX_VALUE_BYTES ? 'QuotaExceededError' : field('b64', toBase64(value));
    }
    // Another view, or a bare buffer, would be stored as `{}`.
    if (tag !== undefined || ArrayBuffer.isView(value)) return 'TypeError';
    const kind = objectTag.call(value);
    if (kind === '[object ArrayBuffer]' || kind === '[object SharedArrayBuffer]') return 'TypeError';
    let text;
    try {
      text = stringify(value);
    } catch {
      return 'TypeError';
    }
    if (typeof text !== 'string') return 'TypeError';
    return utf8Length(text) > MAX_VALUE_BYTES ? 'QuotaExceededError' : field('json', text);
  };

  let sequence = 0;
  /** call id -> { doc, settle } */
  const pending = new Map();
  /** document id -> { w, realm, listeners: { storage, shared, titles } } */
  const facades = new Map();

  /** A stored value as an object of the window that asked for it. */
  const decode = (w, v) => {
    if (!v) return undefined;
    if (typeof v.json === 'string') return w.JSON.parse(v.json);
    const binary = atob(v.b64);
    const bytes = new w.Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  };

  /** Defines `bounce` in `w`: this window, or a same-origin frame of it. */
  const install = (w) => {
    if (hasOwn(w, 'bounce')) return;
    const doc = newId();
    const listeners = { storage: new Set(), shared: new Set(), titles: new Set() };
    facades.set(doc, { w, realm: w.Object, listeners });

    const error = (name, message) => {
      if (name === 'TypeError') return new w.TypeError(message);
      if (name === 'QuotaExceededError') return new w.DOMException(message, name);
      return new w.Error(message);
    };
    const refuse = (name, message) => w.Promise.reject(error(name, message));
    const call = (op, area, fields, done) =>
      new w.Promise((resolve, reject) => {
        if (!post) {
          reject(error('Error', 'Bounce House storage is not available'));
          return;
        }
        const id = ++sequence;
        pending.set(id, {
          doc,
          settle: (reply) => (reply.e ? reject(error(reply.e.name, reply.e.message)) : resolve(done(reply))),
        });
        const where = area ? `,"area":"${area}"` : '';
        post(`${head}${stringify(doc)},"id":${id},"op":"${op}"${where}${fields}}}`);
      });

    const area = (name) => {
      const methods = new w.Object();
      methods.get = (key) => {
        const problem = keyProblem(key);
        return problem ? refuse('TypeError', problem) : call('get', name, field('key', key), (reply) => decode(w, reply.v));
      };
      methods.set = (key, value) => {
        const problem = keyProblem(key);
        if (problem) return refuse('TypeError', problem);
        const fields = encode(value);
        if (fields === 'TypeError') return refuse(fields, 'a value is anything JSON holds, or a Uint8Array');
        if (fields === 'QuotaExceededError') return refuse(fields, 'a value is at most 1 MB');
        return call('set', name, field('key', key) + fields, () => undefined);
      };
      methods.delete = (key) => {
        const problem = keyProblem(key);
        return problem ? refuse('TypeError', problem) : call('delete', name, field('key', key), () => undefined);
      };
      methods.keys = (prefix) => {
        if (prefix !== undefined && (typeof prefix !== 'string' || utf8Length(prefix) < 0)) {
          return refuse('TypeError', 'a prefix is a string');
        }
        return call('keys', name, field('prefix', prefix), (reply) => w.Array.from(reply.keys));
      };
      methods.onChange = (listener) => {
        if (typeof listener !== 'function') throw new w.TypeError('onChange takes a function');
        // Each call is its own subscription, even for one function twice.
        const entry = { listener };
        listeners[name].add(entry);
        return () => {
          listeners[name].delete(entry);
        };
      };
      return w.Object.freeze(methods);
    };

    // bounce.titles: docs/specs/titles.md.
    const titleProblem = (id) => {
      if (typeof id !== 'string') return 'a title ID is a string';
      const length = utf8Length(id);
      if (length < 1 || length > MAX_TITLE_ID_BYTES) return `a title ID is 1 to ${MAX_TITLE_ID_BYTES} UTF-8 bytes`;
      return null;
    };
    const titles = new w.Object();
    titles.get = (id) => {
      const problem = titleProblem(id);
      return problem ? refuse('TypeError', problem) : call('title_get', null, field('title', id), (reply) => titleOf(w, reply.title));
    };
    titles.request = (title) => {
      const id = title === null || typeof title !== 'object' ? undefined : title.id;
      const name = title === null || typeof title !== 'object' ? undefined : title.name;
      const problem = titleProblem(id) || (typeof name === 'string' && utf8Length(name) >= 0 ? null : 'a title name is a string');
      return problem ? refuse('TypeError', problem) : call('title_request', null, field('title', id) + field('name', name), (reply) => titleOf(w, reply.title));
    };
    titles.play = (id) => {
      if (id === null || id === undefined) return call('title_play', null, '', () => undefined);
      const problem = titleProblem(id);
      return problem ? refuse('TypeError', problem) : call('title_play', null, field('title', id), (reply) => titleOf(w, reply.title));
    };
    titles.onChange = (listener) => {
      if (typeof listener !== 'function') throw new w.TypeError('onChange takes a function');
      const entry = { listener };
      listeners.titles.add(entry);
      return () => {
        listeners.titles.delete(entry);
      };
    };

    const player = new w.Object();
    player.id = String(app.player.id);
    player.color = String(app.player.color);
    player.avatar = String(app.player.avatar);
    const bounce = new w.Object();
    bounce.version = 1;
    bounce.player = w.Object.freeze(player);
    bounce.storage = area('storage');
    bounce.shared = area('shared');
    bounce.titles = w.Object.freeze(titles);
    // Not writable and not configurable: a page cannot replace it.
    Object.defineProperty(w, 'bounce', { value: w.Object.freeze(bounce), enumerable: true });

    // A frame no document-start script runs in gets `bounce` when the gamepad
    // shim adopts it, before a page can reach it.
    try {
      if (typeof w[ADOPT] === 'function') w[ADOPT](install);
    } catch {}
  };

  /** A title's status as a frozen object of the window that asked. */
  const titleOf = (w, t) => {
    const title = new w.Object();
    title.id = String(t.id);
    title.approved = t.approved === true;
    title.remainingMs = typeof t.remainingMs === 'number' ? t.remainingMs : null;
    return w.Object.freeze(title);
  };

  const answer = (reply) => {
    const call = pending.get(reply.id);
    // An answer to the document that was here before this one is not ours.
    if (!call || call.doc !== reply.doc) return;
    pending.delete(reply.id);
    call.settle(reply);
  };

  /** Each live document of this app, dropping those that are gone. */
  const live = function* () {
    for (const [doc, facade] of facades) {
      let alive = false;
      try {
        alive = !facade.w.closed && facade.w.Object === facade.realm;
      } catch {}
      if (alive) yield [doc, facade];
      else facades.delete(doc);
    }
  };

  /** A title's status changed: every document of this app hears it. */
  const titleChanged = (t) => {
    if (t.token !== app.token) return;
    for (const [, facade] of live()) {
      for (const entry of Array.from(facade.listeners.titles)) {
        try {
          entry.listener(titleOf(facade.w, t.title));
        } catch (e) {
          console.error(e);
        }
      }
    }
  };

  const change = (c) => {
    if (c.token !== app.token) return;
    for (const [doc, facade] of facades) {
      // A frame that was removed, or that now holds another document.
      let live = false;
      try {
        live = !facade.w.closed && facade.w.Object === facade.realm;
      } catch {}
      if (!live) {
        facades.delete(doc);
        continue;
      }
      // Never the document's own write.
      if (doc === c.from) continue;
      const entries = facade.listeners[c.area];
      if (!entries || entries.size === 0) continue;
      for (const entry of Array.from(entries)) {
        try {
          // A fresh value each time, so one listener cannot alter another's.
          entry.listener(c.key, decode(facade.w, c.v));
        } catch (e) {
          console.error(e);
        }
      }
    }
  };

  Object.defineProperty(window, STORE, {
    value: (message) => {
      if (!message) return;
      try {
        if (message.adopt) install(message.adopt);
        else if (message.r) answer(message.r);
        else if (message.c) change(message.c);
        else if (message.t) titleChanged(message.t);
      } catch {}
    },
  });
  install(window);
})
