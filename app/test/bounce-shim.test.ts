// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { Bounce } from '../../sdk/bounce';

const SHIM = readFileSync(new URL('../src-tauri/shim/bounce.js', import.meta.url), 'utf8');
const GAMEPAD_SHIM = readFileSync(new URL('../src-tauri/shim/gamepad.js', import.meta.url), 'utf8');

const KEY = 'invoke-key';
const player = (id: string) => ({ id, color: '#e2552d', avatar: '🦊' });
const APPS = [
  { origin: 'https://game.example', path: '/', token: 'token-root', player: player('root-player') },
  { origin: 'https://game.example', path: '/play/', token: 'token-play', player: player('play-player') },
  { origin: 'https://game.example:8443', path: '/', token: 'token-port', player: player('port-player') },
];

type Win = Window & typeof globalThis & { bounce: Bounce; eval(src: string): unknown; __bouncehouseStore(message: unknown): void };
type Wire = { json?: string; b64?: string } | null;
interface Call {
  token: string;
  doc: string;
  id: number;
  op: 'get' | 'set' | 'delete' | 'keys' | 'title_get' | 'title_request' | 'title_play';
  area: 'storage' | 'shared';
  title?: string;
  name?: string;
  key?: string;
  json?: string;
  b64?: string;
  prefix?: string;
}

/** A page at `url` with the shim, and a stand-in for the app that answers its calls. */
function page(url: string, options: { gamepads?: boolean; before?: string; answer?: boolean } = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url });
  const window = dom.window as unknown as Win;
  const posted: string[] = [];
  const calls: Call[] = [];
  const entries = new Map<string, Wire>();
  const reply = (call: Call, body: object) => window.__bouncehouseStore({ r: { doc: call.doc, id: call.id, ...body } });
  (window as unknown as { ipc: unknown }).ipc = {
    postMessage(message: string) {
      posted.push(message);
      const envelope = JSON.parse(message);
      const call: Call = envelope.payload;
      calls.push(call);
      if (options.answer === false || (call.op as string) === 'offer') return;
      if (call.op.startsWith('title_')) {
        // A stand-in that allows "ok" with ten minutes left, and nothing else.
        const title = call.title === undefined ? null : { id: call.title, approved: call.title === 'ok', remainingMs: call.title === 'ok' ? 600_000 : null };
        setTimeout(() => {
          if (call.op === 'title_play' && call.title !== undefined && call.title !== 'ok') reply(call, { e: { name: 'Error', message: 'a parent has not allowed this title' } });
          else reply(call, { title });
        });
        return;
      }
      const at = `${call.area}:${call.key}`;
      // Answers and changes arrive later, as evaluated script does.
      setTimeout(() => {
        if (call.op === 'get') reply(call, { v: entries.get(at) ?? null });
        else if (call.op === 'keys') {
          const keys = [...entries.keys()].filter((k) => k.startsWith(`${call.area}:${call.prefix ?? ''}`)).map((k) => k.slice(call.area.length + 1));
          reply(call, { keys: keys.sort() });
        } else {
          const v: Wire = call.op === 'delete' ? null : call.json !== undefined ? { json: call.json } : { b64: call.b64 };
          if (v) entries.set(at, v);
          else entries.delete(at);
          reply(call, {});
          // The writer's own pane is told too; the shim drops what its document wrote.
          window.__bouncehouseStore({ c: { token: call.token, area: call.area, key: call.key, from: call.doc, v } });
        }
      });
    },
  };
  if (options.gamepads) window.eval(GAMEPAD_SHIM);
  if (options.before) window.eval(options.before);
  window.eval(`${SHIM}(${JSON.stringify({ key: KEY, apps: APPS })})`);
  return { window, posted, calls, entries, reply };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const failure = (promise: Promise<unknown>) => promise.then(() => null, (e: Error) => e);

describe('where bounce is defined', () => {
  it('is defined in a document inside an app’s scope', () => {
    const { window } = page('https://game.example/about.html');
    expect(window.bounce.version).toBe(1);
    expect({ ...window.bounce.player }).toEqual(player('root-player'));
    expect(Object.keys(window.bounce)).toEqual(['version', 'player', 'storage', 'shared', 'titles']);
    expect(Object.keys(window.bounce.titles)).toEqual(['get', 'request', 'play', 'onChange']);
    expect(Object.isFrozen(window.bounce.titles)).toBe(true);
  });

  it('takes the app with the longest path prefix', () => {
    expect(page('https://game.example/play/level/2?x#y').window.bounce.player.id).toBe('play-player');
    expect(page('https://game.example/player').window.bounce.player.id).toBe('root-player');
  });

  it('tells origins apart by scheme, host and port', () => {
    expect(page('https://game.example:8443/play/').window.bounce.player.id).toBe('port-player');
    for (const url of ['http://game.example/', 'https://other.example/play/', 'https://game.example.evil.test/', 'https://game.example:9000/']) {
      const { window } = page(url);
      expect('bounce' in window, url).toBe(false);
      expect('__bouncehouseStore' in window, url).toBe(false);
    }
  });

  it('cannot be replaced or changed by the page', () => {
    const { window } = page('https://game.example/');
    const before = window.bounce;
    window.eval('bounce = 1; window.bounce = 2; delete window.bounce; bounce.version = 2; bounce.player.id = "me"; bounce.storage.get = null;');
    expect(() => Object.defineProperty(window, 'bounce', { value: 1 })).toThrow(TypeError);
    expect(window.bounce).toBe(before);
    expect([window.bounce.version, window.bounce.player.id, typeof window.bounce.storage.get]).toEqual([1, 'root-player', 'function']);
  });

  it('installs once even if injected twice', () => {
    const { window } = page('https://game.example/');
    const before = window.bounce;
    window.eval(`${SHIM}(${JSON.stringify({ key: KEY, apps: APPS })})`);
    expect(window.bounce).toBe(before);
  });
});

describe('a document outside every app', () => {
  type Offering = Win & { __bouncehouseOffer(): void };

  it('can offer itself, once, saying nothing but that it did', () => {
    const { window, posted } = page('https://other.example/play/');
    expect(posted).toEqual([]);
    (window as Offering).__bouncehouseOffer();
    (window as Offering).__bouncehouseOffer();
    expect(posted.map((message) => JSON.parse(message))).toEqual([
      { cmd: 'bounce_call', callback: 0, error: 0, options: { customProtocolIpcBlocked: true }, __TAURI_INVOKE_KEY__: KEY, payload: { op: 'offer' } },
    ]);
    expect('bounce' in window).toBe(false);
  });

  it('cannot offer from a frame, or once it is an app', () => {
    const { window } = page('https://other.example/', { gamepads: true });
    const child = window.document.body.appendChild(window.document.createElement('iframe')).contentWindow as unknown as Win;
    child.eval(`${SHIM}(${JSON.stringify({ key: KEY, apps: APPS })})`);
    expect('__bouncehouseOffer' in child).toBe(false);
    expect('__bouncehouseOffer' in page('https://game.example/').window).toBe(false);
  });
});

describe('calls', () => {
  it('go out as one bounce_call that never uses fetch, carrying the app’s token', async () => {
    const { window, posted } = page('https://game.example/play/');
    await window.bounce.storage.set('progress', { level: 4 });
    const envelope = JSON.parse(posted[0]);
    expect(envelope).toMatchObject({
      cmd: 'bounce_call',
      __TAURI_INVOKE_KEY__: KEY,
      options: { customProtocolIpcBlocked: true },
      payload: { token: 'token-play', id: 1, op: 'set', area: 'storage', key: 'progress', json: '{"level":4}' },
    });
    expect(envelope.payload.doc).toMatch(/^[0-9a-f]{24}$/);
  });

  it('round-trip JSON and bytes, each as its own kind', async () => {
    const { window, calls } = page('https://game.example/');
    const { storage, shared } = window.bounce;
    expect(await storage.get('progress')).toBeUndefined();
    expect(await storage.set('progress', { level: 4, tags: ['a', null] })).toBeUndefined();
    expect(await storage.get('progress')).toEqual({ level: 4, tags: ['a', null] });
    expect(await shared.get('progress')).toBeUndefined();
    const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 251);
    await shared.set('save', bytes);
    expect(calls.at(-1)!.b64).toBe(Buffer.from(bytes).toString('base64'));
    const back = await shared.get('save');
    expect(back).toBeInstanceOf(window.Uint8Array);
    expect(Buffer.from(back as Uint8Array).equals(Buffer.from(bytes))).toBe(true);
    expect(await shared.delete('save')).toBeUndefined();
    expect(await shared.get('save')).toBeUndefined();
  });

  it('list keys, with an optional prefix', async () => {
    const { window, calls } = page('https://game.example/');
    for (const key of ['levels/2', 'levels/1', 'other']) await window.bounce.storage.set(key, 0);
    const keys = await window.bounce.storage.keys('levels/');
    expect(keys).toEqual(['levels/1', 'levels/2']);
    expect(keys).toBeInstanceOf(window.Array);
    expect(calls.at(-1)).toMatchObject({ op: 'keys', prefix: 'levels/' });
    expect(await window.bounce.storage.keys()).toHaveLength(3);
    expect('prefix' in calls.at(-1)!).toBe(false);
  });

  it('reject a bad key or value with TypeError, sending nothing', async () => {
    const { window, posted } = page('https://game.example/');
    const { storage } = window.bounce;
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const bad: Promise<unknown>[] = [
      storage.get(''),
      storage.get(7 as never),
      storage.set('k'.repeat(257), 1),
      storage.set('é'.repeat(129), 1),
      storage.delete('\ud800'),
      storage.keys(7 as never),
      storage.set('k', undefined as never),
      storage.set('k', (() => 1) as never),
      storage.set('k', Symbol('s') as never),
      storage.set('k', 1n as never),
      storage.set('k', cycle as never),
      storage.set('k', new window.Float32Array(1) as never),
      storage.set('k', new window.ArrayBuffer(1) as never),
      storage.set('k', new window.DataView(new window.ArrayBuffer(1)) as never),
    ];
    for (const promise of bad) expect(await failure(promise)).toBeInstanceOf(window.TypeError);
    expect(posted).toEqual([]);
    await storage.set('é'.repeat(128), 1);
    expect(posted).toHaveLength(1);
  });

  it('reject a value over a megabyte with QuotaExceededError, sending nothing', async () => {
    const { window, posted } = page('https://game.example/');
    for (const value of [new window.Uint8Array((1 << 20) + 1), 'x'.repeat(1 << 20), 'é'.repeat(1 << 19)]) {
      const error = await failure(window.bounce.shared.set('k', value));
      expect(error).toBeInstanceOf(window.DOMException);
      expect(error!.name).toBe('QuotaExceededError');
    }
    expect(posted).toEqual([]);
    await window.bounce.shared.set('k', new window.Uint8Array(1 << 20));
    expect(posted).toHaveLength(1);
  });

  it('reject with the error the app names', async () => {
    const { window, calls, reply } = page('https://game.example/', { answer: false });
    const results = [window.bounce.storage.set('a', 1), window.bounce.storage.set('b', 1), window.bounce.storage.get('c')].map(failure);
    reply(calls[0], { e: { name: 'QuotaExceededError', message: 'full' } });
    reply(calls[1], { e: { name: 'TypeError', message: 'bad' } });
    reply(calls[2], { e: { name: 'Error', message: 'this document is not inside an app' } });
    const [quota, type, other] = await Promise.all(results);
    expect([quota!.name, quota!.message, quota instanceof window.DOMException]).toEqual(['QuotaExceededError', 'full', true]);
    expect(type).toBeInstanceOf(window.TypeError);
    expect([other!.name, other!.message]).toEqual(['Error', 'this document is not inside an app']);
  });

  it('ignore an answer meant for the document that was here before', async () => {
    const { window, calls, reply } = page('https://game.example/', { answer: false });
    let settled = false;
    const result = window.bounce.storage.get('k').then((v) => ((settled = true), v));
    window.__bouncehouseStore({ r: { doc: 'another-document', id: calls[0].id, v: { json: '"stale"' } } });
    await settle();
    expect(settled).toBe(false);
    reply(calls[0], { v: { json: '"mine"' } });
    expect(await result).toBe('mine');
  });

  it('never show the invoke key or the token to a page that patches JSON', async () => {
    const { window, posted } = page('https://game.example/');
    window.eval(`window.seen = [];
      Object.prototype.toJSON = function () { window.seen.push(this); return this; };
      const stringify = JSON.stringify;
      JSON.stringify = function (...args) { window.seen.push(args[0]); return stringify.apply(this, args); };
      String.prototype.toJSON = function () { window.seen.push(String(this)); return String(this); };`);
    await window.bounce.storage.set('k', { a: 1 });
    expect(posted).toHaveLength(1);
    const seen = JSON.stringify((window as unknown as { seen: unknown[] }).seen.map((s) => String(typeof s === 'object' ? Object.entries(s as object) : s)));
    expect(seen).not.toContain(KEY);
    expect(seen).not.toContain('token-root');
  });
});

describe('onChange', () => {
  const change = (window: Win, c: object) => window.__bouncehouseStore({ c: { token: 'token-root', area: 'shared', from: 'another-document', ...c } });

  it('hears another document’s writes and deletes, in its own area', () => {
    const { window } = page('https://game.example/');
    const heard: unknown[] = [];
    window.bounce.shared.onChange((key, value) => heard.push(['shared', key, value]));
    window.bounce.storage.onChange((key, value) => heard.push(['storage', key, value]));
    change(window, { key: 'score', v: { json: '{"n":1}' } });
    change(window, { key: 'save', v: { b64: 'AQL/' } });
    change(window, { key: 'score', v: null });
    change(window, { area: 'storage', key: 'mine', v: { json: '1' } });
    expect(heard).toEqual([
      ['shared', 'score', { n: 1 }],
      ['shared', 'save', new window.Uint8Array([1, 2, 255])],
      ['shared', 'score', undefined],
      ['storage', 'mine', 1],
    ]);
  });

  it('never hears this document’s own writes', async () => {
    const { window } = page('https://game.example/');
    const heard: string[] = [];
    window.bounce.shared.onChange((key) => heard.push(key));
    await window.bounce.shared.set('mine', 1);
    await window.bounce.shared.delete('mine');
    await settle();
    expect(heard).toEqual([]);
  });

  it('drops a change stamped for another app', () => {
    const { window } = page('https://game.example/');
    const heard: string[] = [];
    window.bounce.shared.onChange((key) => heard.push(key));
    change(window, { token: 'token-play', key: 'theirs', v: null });
    expect(heard).toEqual([]);
  });

  it('stops when asked, one subscription at a time, and survives a listener that throws', () => {
    const { window } = page('https://game.example/');
    window.console.error = () => {};
    const heard: string[] = [];
    const listener = (key: string) => void heard.push(key);
    const stop = window.bounce.shared.onChange(listener);
    window.bounce.shared.onChange(() => {
      throw new Error('listener failed');
    });
    window.bounce.shared.onChange(listener);
    change(window, { key: 'a', v: null });
    stop();
    stop();
    change(window, { key: 'b', v: null });
    expect(heard).toEqual(['a', 'a', 'b']);
    expect(() => window.bounce.shared.onChange('no' as never)).toThrow(window.TypeError);
  });
});

describe('same-origin frames', () => {
  const frame = (window: Win) => {
    const iframe = window.document.body.appendChild(window.document.createElement('iframe'));
    return iframe.contentWindow as unknown as Win;
  };

  it('get bounce of their own window when the gamepad shim adopts them', async () => {
    const { window } = page('https://game.example/', { gamepads: true });
    const child = frame(window);
    expect(child.bounce).not.toBe(window.bounce);
    expect({ ...child.bounce.player }).toEqual({ ...window.bounce.player });
    expect(child.bounce.player).toBeInstanceOf(child.Object);
    await child.bounce.storage.set('k', { a: 1 });
    expect(await child.bounce.storage.get('k')).toBeInstanceOf(child.Object);
    expect(await window.bounce.storage.get('k')).toBeInstanceOf(window.Object);
    expect(() => Object.defineProperty(child, 'bounce', { value: 1 })).toThrow(TypeError);
  });

  it('get bounce when they were in the document before the shim ran, and nested ones too', () => {
    const { window } = page('https://game.example/', { gamepads: true, before: 'document.body.appendChild(document.createElement("iframe"))' });
    const child = window.frames[0] as unknown as Win;
    expect(child.bounce.version).toBe(1);
    const inner = frame(child);
    expect(inner.bounce.player.id).toBe('root-player');
  });

  it('join the top document when the script runs in them', () => {
    const { window } = page('https://game.example/');
    const child = frame(window);
    expect('bounce' in child).toBe(false);
    child.eval(`${SHIM}(${JSON.stringify({ key: KEY, apps: [] })})`);
    expect(child.bounce.player.id).toBe('root-player');
    expect('__bouncehouseStore' in child).toBe(false);
  });

  it('have none when the top document is not an app', () => {
    const { window } = page('https://other.example/', { gamepads: true });
    const child = frame(window);
    child.eval(`${SHIM}(${JSON.stringify({ key: KEY, apps: APPS })})`);
    expect('bounce' in child).toBe(false);
  });

  it('hear the top document’s writes, and it theirs, but never their own', async () => {
    const { window } = page('https://game.example/', { gamepads: true });
    const child = frame(window);
    const heard: unknown[] = [];
    window.bounce.shared.onChange((key, value) => heard.push(['top', key, value]));
    child.bounce.shared.onChange((key, value) => heard.push(['frame', key, value]));
    await window.bounce.shared.set('from-top', 1);
    await child.bounce.shared.set('from-frame', new child.Uint8Array([5]));
    await settle();
    expect(heard).toEqual([
      ['frame', 'from-top', 1],
      ['top', 'from-frame', new window.Uint8Array([5])],
    ]);
    expect((heard[1] as unknown[])[2]).toBeInstanceOf(window.Uint8Array);
  });

  it('are forgotten once the frame holds another document', async () => {
    const { window } = page('https://game.example/', { gamepads: true });
    const child = frame(window);
    const heard: string[] = [];
    child.bounce.shared.onChange((key) => heard.push(key));
    // Stand in for navigation: the frame's next document is a different realm.
    Object.defineProperty(child, 'Object', { value: function Other() {}, configurable: true });
    await window.bounce.shared.set('k', 1);
    await settle();
    expect(heard).toEqual([]);
  });
});

describe('titles', () => {
  const url = 'https://game.example/';

  it('go out as bounce_call with no area, and come back as frozen statuses', async () => {
    const { window, calls } = page(url);
    const status = await window.bounce.titles.request({ id: 'rom', name: 'Game' });
    expect({ ...status }).toEqual({ id: 'rom', approved: false, remainingMs: null });
    expect(Object.isFrozen(status)).toBe(true);
    expect(calls[0]).toMatchObject({ op: 'title_request', title: 'rom', name: 'Game', token: 'token-root' });
    expect('area' in calls[0]).toBe(false);
    expect({ ...(await window.bounce.titles.get('ok')) }).toEqual({ id: 'ok', approved: true, remainingMs: 600_000 });
  });

  it('play an allowed title, refuse another, and stop with null', async () => {
    const { window, calls } = page(url);
    expect((await window.bounce.titles.play('ok'))?.remainingMs).toBe(600_000);
    expect((await failure(window.bounce.titles.play('rom')))?.message).toMatch(/not allowed/);
    expect(await window.bounce.titles.play(null)).toBeUndefined();
    expect(calls.at(-1)).not.toHaveProperty('title');
  });

  it('reject a bad ID or name with TypeError, sending nothing', async () => {
    const { window, calls } = page(url);
    for (const bad of [failure(window.bounce.titles.get('')), failure(window.bounce.titles.get('x'.repeat(129))), failure(window.bounce.titles.play(3 as unknown as string)), failure(window.bounce.titles.request({ id: 'rom' } as never)), failure(window.bounce.titles.request(null as never))]) {
      expect((await bad)?.name).toBe('TypeError');
    }
    expect(calls).toEqual([]);
  });

  it('report changes to every document of the app, and only of that app', () => {
    const { window } = page(url);
    const heard: unknown[] = [];
    const stop = window.bounce.titles.onChange((title) => heard.push({ ...title }));
    window.__bouncehouseStore({ t: { token: 'token-root', title: { id: 'rom', approved: true, remainingMs: 0 } } });
    window.__bouncehouseStore({ t: { token: 'token-play', title: { id: 'rom', approved: true, remainingMs: 5 } } });
    stop();
    window.__bouncehouseStore({ t: { token: 'token-root', title: { id: 'rom', approved: false, remainingMs: null } } });
    expect(heard).toEqual([{ id: 'rom', approved: true, remainingMs: 0 }]);
  });
});
