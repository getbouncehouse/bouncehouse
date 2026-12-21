// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { Bounce } from '../../sdk/bounce';

const SDK = readFileSync(new URL('../../sdk/bounce.js', import.meta.url), 'utf8');

type Win = Window & typeof globalThis & { bounce: Bounce; eval(src: string): unknown };

function page(before = '') {
  // Room for our own 5 MB limit to be the one that is hit.
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://game.example/', storageQuota: 40_000_000 });
  const window = dom.window as unknown as Win;
  if (before) window.eval(before);
  window.eval(SDK);
  return window;
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (e: Error) => e);

describe('the fallback script', () => {
  it('defines bounce with one placeholder player', () => {
    const { bounce } = page();
    expect(bounce.version).toBe(1);
    expect(bounce.player).toEqual({ id: 'local-player', color: '#888888', avatar: '🙂' });
    expect(Object.keys(bounce)).toEqual(['version', 'player', 'storage', 'shared', 'titles']);
    expect(Object.keys(bounce.storage)).toEqual(['get', 'set', 'delete', 'keys', 'onChange']);
  });

  it('asks Bounce House for the real one where it can, and still works meanwhile', async () => {
    const window = page('window.offers = 0; window.__bouncehouseOffer = () => { window.offers++; };');
    expect((window as unknown as { offers: number }).offers).toBe(1);
    await window.bounce.storage.set('k', 1);
    expect(await window.bounce.storage.get('k')).toBe(1);
    expect(page('window.__bouncehouseOffer = () => { throw new Error("no"); };').bounce.version).toBe(1);
  });

  it('does nothing where bounce is already defined', () => {
    const offered = page('window.offers = 0; window.__bouncehouseOffer = () => { window.offers++; }; Object.defineProperty(window, "bounce", { value: {} })');
    expect((offered as unknown as { offers: number }).offers).toBe(0);
    const window = page('Object.defineProperty(window, "bounce", { value: { version: 1, injected: true } })');
    expect(window.bounce).toEqual({ version: 1, injected: true });
    expect(window.localStorage.length).toBe(0);
  });

  it('cannot be replaced or changed by the page', () => {
    const window = page();
    const before = window.bounce;
    window.eval('bounce = 1; window.bounce = 2; delete window.bounce; bounce.version = 2; bounce.player.id = "me";');
    expect(() => Object.defineProperty(window, 'bounce', { value: 1 })).toThrow(TypeError);
    expect(window.bounce).toBe(before);
    expect([window.bounce.version, window.bounce.player.id]).toEqual([1, 'local-player']);
  });

  it('round-trips JSON and bytes, each as its own kind, and keeps the two areas apart', async () => {
    const window = page();
    const { storage, shared } = window.bounce;
    expect(await storage.get('progress')).toBeUndefined();
    expect(await storage.set('progress', { level: 4, tags: ['a', null], when: new Date(0) } as never)).toBeUndefined();
    expect(await storage.get('progress')).toEqual({ level: 4, tags: ['a', null], when: '1970-01-01T00:00:00.000Z' });
    expect(await shared.get('progress')).toBeUndefined();
    for (const value of [null, false, 0, '', [], 'b64-looking text']) {
      await shared.set('v', value);
      expect(await shared.get('v')).toEqual(value);
    }
    const bytes = Uint8Array.from({ length: 70001 }, (_, i) => i % 251);
    await shared.set('save', new window.Uint8Array(bytes));
    const back = await shared.get('save');
    expect(back).toBeInstanceOf(window.Uint8Array);
    expect(Buffer.from(back as Uint8Array).equals(Buffer.from(bytes))).toBe(true);
    await shared.set('save', new window.Uint8Array(0));
    expect(await shared.get('save')).toEqual(new window.Uint8Array(0));
  });

  it('survives a reload, in localStorage', async () => {
    const window = page();
    await window.bounce.storage.set('progress', 4);
    expect(window.localStorage.getItem('bounce:1:storage:progress')).toBe('j4');
    window.eval('delete window.bounce');
    const again = new JSDOM('', { runScripts: 'outside-only', url: 'https://game.example/' }).window as unknown as Win;
    again.localStorage.setItem('bounce:1:storage:progress', window.localStorage.getItem('bounce:1:storage:progress')!);
    again.eval(SDK);
    expect(await again.bounce.storage.get('progress')).toBe(4);
  });

  it('deletes whether or not the key existed', async () => {
    const { storage } = page().bounce;
    await storage.set('k', 1);
    expect(await storage.delete('k')).toBeUndefined();
    expect(await storage.delete('k')).toBeUndefined();
    expect(await storage.get('k')).toBeUndefined();
  });

  it('lists keys by code point, with an optional prefix, leaving other items alone', async () => {
    const window = page();
    window.localStorage.setItem('unrelated', '1');
    const { storage, shared } = window.bounce;
    // U+FF5E sorts before an emoji by code point, after it by UTF-16 unit.
    for (const key of ['levels/2', 'b', 'levels/10', '\u{1F600}', '\uFF5E', 'a']) await storage.set(key, 0);
    await shared.set('elsewhere', 0);
    await storage.delete('b');
    expect(await storage.keys()).toEqual(['a', 'levels/10', 'levels/2', '\uFF5E', '\u{1F600}']);
    expect(await storage.keys('levels/')).toEqual(['levels/10', 'levels/2']);
    expect(await storage.keys('zzz')).toEqual([]);
  });

  it('rejects a bad key or value with TypeError and writes nothing', async () => {
    const window = page();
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
      storage.set('k', 1n as never),
      storage.set('k', cycle as never),
      storage.set('k', new window.Float32Array(1) as never),
      storage.set('k', new window.ArrayBuffer(1) as never),
    ];
    for (const promise of bad) expect(await failure(promise)).toBeInstanceOf(window.TypeError);
    expect(window.localStorage.length).toBe(0);
    await storage.set('é'.repeat(128), 1);
  });

  it('rejects a value over a megabyte with QuotaExceededError and writes nothing', async () => {
    const window = page();
    const { shared } = window.bounce;
    await shared.set('k', 'small');
    for (const value of [new window.Uint8Array((1 << 20) + 1), 'x'.repeat(1 << 20), 'é'.repeat(1 << 19)]) {
      const error = await failure(shared.set('k', value));
      expect(error).toBeInstanceOf(window.DOMException);
      expect(error!.name).toBe('QuotaExceededError');
    }
    expect(await shared.get('k')).toBe('small');
    await shared.set('k', new window.Uint8Array(1 << 20));
  });

  it('holds 5 MB of keys and values in each area', async () => {
    const window = page();
    const { storage, shared } = window.bounce;
    const megabyte = new window.Uint8Array((1 << 20) - 2);
    for (let i = 0; i < 5; i++) await storage.set(`k${i}`, megabyte);
    expect((await failure(storage.set('x', new window.Uint8Array(0))))!.name).toBe('QuotaExceededError');
    expect(await storage.get('x')).toBeUndefined();
    // Replacing a value counts the new one, not both; the other area has its own 5 MB.
    await storage.set('k0', megabyte);
    await shared.set('x', megabyte);
    await storage.delete('k0');
    await storage.set('x', 'fits now');
  });

  it('reports the browser’s own storage limit as QuotaExceededError', async () => {
    const dom = new JSDOM('', { runScripts: 'outside-only', url: 'https://game.example/', storageQuota: 1000 });
    const window = dom.window as unknown as Win;
    window.eval(SDK);
    expect((await failure(window.bounce.storage.set('k', 'x'.repeat(2000))))!.name).toBe('QuotaExceededError');
  });

  it('tells onChange of another document’s writes, never its own', async () => {
    const window = page();
    const { storage, shared } = window.bounce;
    const heard: unknown[] = [];
    const stop = shared.onChange((key, value) => heard.push(['shared', key, value]));
    storage.onChange((key, value) => heard.push(['storage', key, value]));
    await shared.set('mine', 1);
    await shared.delete('mine');
    // What another tab's write looks like from here.
    const other = (key: string | null, newValue: string | null, storageArea: Storage = window.localStorage) =>
      window.dispatchEvent(new window.StorageEvent('storage', { key, newValue, storageArea }));
    other('bounce:1:shared:score', 'j{"n":1}');
    other('bounce:1:shared:save', 'bAQL/');
    other('bounce:1:shared:score', null);
    other('bounce:1:storage:mine', 'j1');
    other('unrelated', '1');
    other(null, null);
    other('bounce:1:shared:session', 'j1', window.sessionStorage);
    expect(heard).toEqual([
      ['shared', 'score', { n: 1 }],
      ['shared', 'save', new window.Uint8Array([1, 2, 255])],
      ['shared', 'score', undefined],
      ['storage', 'mine', 1],
    ]);
    stop();
    other('bounce:1:shared:score', 'j2');
    expect(heard).toHaveLength(4);
    expect(() => shared.onChange('no' as never)).toThrow(window.TypeError);
  });

  it('works from memory where localStorage cannot be opened', async () => {
    const window = page('Object.defineProperty(window, "localStorage", { get() { throw new Error("denied"); } })');
    await window.bounce.storage.set('b', [1]);
    await window.bounce.storage.set('a', new window.Uint8Array([1]));
    expect(await window.bounce.storage.get('b')).toEqual([1]);
    expect(await window.bounce.storage.keys()).toEqual(['a', 'b']);
    await window.bounce.storage.delete('b');
    expect(await window.bounce.storage.keys()).toEqual(['a']);
  });
});

describe('titles in the fallback', () => {
  it('allows every title, with no limit, asking nobody', async () => {
    const { bounce } = page();
    expect({ ...(await bounce.titles.request({ id: 'rom', name: 'Game' })) }).toEqual({ id: 'rom', approved: true, remainingMs: null });
    expect((await bounce.titles.play('rom'))?.approved).toBe(true);
    expect(await bounce.titles.play(null)).toBeUndefined();
    expect(typeof bounce.titles.onChange(() => {})).toBe('function');
    expect((await failure(bounce.titles.get('')))?.name).toBe('TypeError');
    expect((await failure(bounce.titles.request({ id: 'rom' } as never)))?.name).toBe('TypeError');
  });
});
