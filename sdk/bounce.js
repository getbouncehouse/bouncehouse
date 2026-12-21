// The `bounce` fallback: include this file with a script tag, before the
// scripts that use `bounce`. Where Bounce House has `window.bounce` ready it
// does nothing. Anywhere else it defines the same object over localStorage,
// with one placeholder player, so the same page runs in any browser; inside
// Bounce House it first asks for the real one, which a parent then allows.
// No dependencies. What each member does: README.md, beside this file.
(() => {
  'use strict';
  if (typeof window === 'undefined' || Object.prototype.hasOwnProperty.call(window, 'bounce')) return;

  // Inside Bounce House, before this page is an app: ask to become one. The
  // toolbar shows that progress is not being saved there until someone agrees.
  try {
    if (typeof window.__bouncehouseOffer === 'function') window.__bouncehouseOffer();
  } catch {}

  const MAX_KEY_BYTES = 256;
  const MAX_VALUE_BYTES = 1 << 20;
  const QUOTA_BYTES = 5 << 20;
  // An item is `bounce:1:<area>:<key>`, holding `j` and JSON text, or `b` and base64.
  const PREFIX = 'bounce:1:';

  // localStorage can be missing or refuse to open (a sandboxed frame, some
  // privacy modes): fall back to memory, which lasts as long as the page.
  const items = (() => {
    try {
      const storage = window.localStorage;
      storage.getItem(PREFIX);
      return storage;
    } catch {
      const map = new Map();
      return {
        get length() {
          return map.size;
        },
        key: (i) => Array.from(map.keys())[i] ?? null,
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => void map.set(k, String(v)),
        removeItem: (k) => void map.delete(k),
      };
    }
  })();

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

  /** Orders strings by code point, as Bounce House orders keys. */
  const byCodePoint = (a, b) => {
    // Surrogates sort after the rest of the BMP, as the characters they encode do.
    const rank = (unit) => (unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit);
    const shared = Math.min(a.length, b.length);
    for (let i = 0; i < shared; i++) {
      const x = a.charCodeAt(i);
      const y = b.charCodeAt(i);
      if (x !== y) return rank(x) - rank(y);
    }
    return a.length - b.length;
  };

  const quotaError = (message) => new DOMException(message, 'QuotaExceededError');
  const keyProblem = (key) => {
    if (typeof key !== 'string') return 'a key is a string';
    const length = utf8Length(key);
    if (length < 0) return 'a key is well-formed Unicode';
    if (length < 1 || length > MAX_KEY_BYTES) return `a key is 1 to ${MAX_KEY_BYTES} UTF-8 bytes`;
    return null;
  };

  const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
  const toBase64 = (bytes) => {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x6000) {
      out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x6000)));
    }
    return out;
  };
  const fromBase64 = (text) => {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  };
  const base64Bytes = (text) => (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);

  /** A value as the item that stores it and the bytes it counts for, or throws. */
  const encode = (value) => {
    const bad = () => new TypeError('a value is anything JSON holds, or a Uint8Array');
    const tag = typedArrayTag.call(value);
    let item;
    let size;
    if (tag === 'Uint8Array') {
      size = value.length;
      if (size <= MAX_VALUE_BYTES) item = `b${toBase64(value)}`;
    } else {
      // Another view, or a bare buffer, would be stored as `{}`.
      const kind = Object.prototype.toString.call(value);
      if (tag !== undefined || ArrayBuffer.isView(value) || kind === '[object ArrayBuffer]' || kind === '[object SharedArrayBuffer]') {
        throw bad();
      }
      let text;
      try {
        text = JSON.stringify(value);
      } catch {
        throw bad();
      }
      if (typeof text !== 'string') throw bad();
      size = utf8Length(text);
      item = `j${text}`;
    }
    if (size > MAX_VALUE_BYTES) throw quotaError('a value is at most 1 MB');
    return { item, size };
  };
  const decode = (item) => {
    if (typeof item !== 'string') return undefined;
    return item[0] === 'b' ? fromBase64(item.slice(1)) : JSON.parse(item.slice(1));
  };
  const itemBytes = (item) => (item[0] === 'b' ? base64Bytes(item.slice(1)) : utf8Length(item.slice(1)));

  const area = (name) => {
    const prefix = `${PREFIX}${name}:`;
    const listeners = new Set();
    const allKeys = () => {
      const keys = [];
      for (let i = 0; i < items.length; i++) {
        const item = items.key(i);
        if (item !== null && item.startsWith(prefix)) keys.push(item.slice(prefix.length));
      }
      return keys;
    };
    // Every method answers later, as it does inside Bounce House.
    const later = (work) => new Promise((resolve) => resolve()).then(work);
    const checked = (key) => {
      const problem = keyProblem(key);
      if (problem) throw new TypeError(problem);
    };

    window.addEventListener('storage', (event) => {
      // Only another document's write fires this, which is all onChange reports.
      if (event.storageArea !== items || event.key === null || !event.key.startsWith(prefix)) return;
      const key = event.key.slice(prefix.length);
      for (const entry of Array.from(listeners)) {
        try {
          entry.listener(key, decode(event.newValue));
        } catch (e) {
          console.error(e);
        }
      }
    });

    return Object.freeze({
      get: (key) =>
        later(() => {
          checked(key);
          return decode(items.getItem(prefix + key));
        }),
      set: (key, value) =>
        later(() => {
          checked(key);
          const { item, size } = encode(value);
          let used = utf8Length(key) + size;
          for (const other of allKeys()) {
            if (other !== key) used += utf8Length(other) + itemBytes(items.getItem(prefix + other));
          }
          if (used > QUOTA_BYTES) throw quotaError('over the 5 MB storage limit');
          try {
            items.setItem(prefix + key, item);
          } catch {
            // The browser's own limit, which can be lower than ours.
            throw quotaError('over the browser storage limit');
          }
        }),
      delete: (key) =>
        later(() => {
          checked(key);
          items.removeItem(prefix + key);
        }),
      keys: (start) =>
        later(() => {
          if (start !== undefined && (typeof start !== 'string' || utf8Length(start) < 0)) throw new TypeError('a prefix is a string');
          return allKeys()
            .filter((key) => start === undefined || key.startsWith(start))
            .sort(byCodePoint);
        }),
      onChange: (listener) => {
        if (typeof listener !== 'function') throw new TypeError('onChange takes a function');
        const entry = { listener };
        listeners.add(entry);
        return () => {
          listeners.delete(entry);
        };
      },
    });
  };

  // Outside Bounce House no parent is asked: every title is allowed, with no limit.
  const titleProblem = (id) => {
    if (typeof id !== 'string') return 'a title ID is a string';
    const length = utf8Length(id);
    return length < 1 || length > 128 ? 'a title ID is 1 to 128 UTF-8 bytes' : null;
  };
  const allowed = (id) =>
    new Promise((resolve) => resolve()).then(() => {
      const problem = titleProblem(id);
      if (problem) throw new TypeError(problem);
      return Object.freeze({ id, approved: true, remainingMs: null });
    });
  const titles = Object.freeze({
    get: allowed,
    request: (title) =>
      allowed(title === null || typeof title !== 'object' ? undefined : title.id).then((status) => {
        if (typeof title.name !== 'string') throw new TypeError('a title name is a string');
        return status;
      }),
    play: (id) => (id === null || id === undefined ? Promise.resolve(undefined) : allowed(id)),
    onChange: (listener) => {
      if (typeof listener !== 'function') throw new TypeError('onChange takes a function');
      return () => {};
    },
  });

  const bounce = Object.freeze({
    version: 1,
    player: Object.freeze({ id: 'local-player', color: '#888888', avatar: '🙂' }),
    storage: area('storage'),
    shared: area('shared'),
    titles,
  });
  // Not writable and not configurable, as inside Bounce House.
  Object.defineProperty(window, 'bounce', { value: bounce, enumerable: true });
})();
