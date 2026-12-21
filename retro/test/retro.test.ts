import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type { BounceArea, BounceValue } from '../../sdk/bounce';
import cores from '../src/cores.json';
import { Library, sha256 } from '../src/library';
import { held, quitHeld, watchPads } from '../src/pad';
import { MAX_SAVE_BYTES, Saves, saveKey } from '../src/saves';
import { statusText, tileState } from '../src/status';
import { ACCEPT, SYSTEMS, coreFiles, displayName, systemFor } from '../src/systems';

describe('systems', () => {
  it('pick the core by file extension, whatever its case', () => {
    expect(systemFor('Tilt.NES')?.core).toBe('nestopia');
    expect(systemFor('a.gb')?.core).toBe('gambatte');
    expect(systemFor('a.gbc')?.core).toBe('gambatte');
    expect(systemFor('a.gba')?.core).toBe('mgba');
    for (const other of ['a.sfc', 'a.zip', 'nes', 'a.nes.txt']) expect(systemFor(other)).toBeUndefined();
    expect(ACCEPT).toBe('.nes,.gb,.gbc,.gba');
  });

  it('serve each core at /<core>/<version>/, pinned with a hash', () => {
    expect(coreFiles('nestopia', '/')).toEqual({ name: 'nestopia', js: '/nestopia/1.22.2/nestopia_libretro.js', wasm: '/nestopia/1.22.2/nestopia_libretro.wasm' });
    for (const system of SYSTEMS) expect(cores.sha256[system.core]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never include a core whose license forbids a commercial product', () => {
    const forbidden = /snes9x|genesis_plus_gx|picodrive|mame|fbalpha|fbneo/;
    for (const core of Object.keys(cores.sha256)) expect(core).not.toMatch(forbidden);
  });

  it('name a game after its file', () => {
    expect(displayName('Super_Tilt_Bro.nes')).toBe('Super Tilt Bro');
    expect(displayName('.nes')).toBe('.nes');
    expect(displayName(`${'x'.repeat(300)}.gb`)).toHaveLength(200);
  });
});

describe('the library', () => {
  it('keeps games by the hash of their contents, once each', async () => {
    const library = await Library.open(new IDBFactory());
    const bytes = new TextEncoder().encode('NES\x1a not really a game').buffer as ArrayBuffer;
    const game = await library.add('Game.nes', bytes);
    expect(game.id).toBe(await sha256(bytes));
    expect(game).toMatchObject({ name: 'Game', fileName: 'Game.nes', system: 'nes' });
    expect((await library.add('Copy.nes', bytes)).name).toBe('Game');
    expect(await library.list()).toEqual([game]);
    expect(new Uint8Array((await library.bytes(game.id))!)).toEqual(new Uint8Array(bytes));
    await library.remove(game.id);
    expect(await library.list()).toEqual([]);
    await expect(library.add('song.mp3', bytes)).rejects.toThrow();
  });
});

describe('saves', () => {
  function area() {
    const values = new Map<string, BounceValue>();
    let writes = 0;
    const area: BounceArea = {
      get: async (key) => values.get(key),
      set: async (key, value) => {
        writes++;
        values.set(key, value);
      },
      delete: async (key) => void values.delete(key),
      keys: async () => [...values.keys()],
      onChange: () => () => {},
    };
    return { area, values, writes: () => writes };
  }

  it('write an in-game save only when it changed, under sram/<game>', async () => {
    const { area: a, values, writes } = area();
    const saves = new Saves(a, 'abc');
    expect(await saves.load()).toBeUndefined();
    expect(await saves.store(new Uint8Array([1, 2]))).toBe(true);
    expect(await saves.store(new Uint8Array([1, 2]))).toBe(false);
    expect(await saves.store(new Uint8Array([1, 3]))).toBe(true);
    expect(values.get(saveKey('abc'))).toEqual(new Uint8Array([1, 3]));
    expect(writes()).toBe(2);
    expect(await new Saves(a, 'abc').load()).toEqual(new Uint8Array([1, 3]));
  });

  it('skip an empty save, and one too big to keep', async () => {
    const { area: a, writes } = area();
    const saves = new Saves(a, 'abc');
    expect(await saves.store(new Uint8Array(0))).toBe(false);
    expect(await saves.store(new Uint8Array(MAX_SAVE_BYTES + 1))).toBe(false);
    expect(writes()).toBe(0);
  });
});

describe('tiles', () => {
  it('read from the title’s status', () => {
    expect([tileState(undefined), statusText(undefined)]).toEqual(['waiting', 'Ask a parent']);
    expect(statusText({ id: 'a', approved: true, remainingMs: null })).toBe('Ready');
    expect(statusText({ id: 'a', approved: true, remainingMs: 61_000 })).toBe('2 min today');
    expect(statusText({ id: 'a', approved: true, remainingMs: 5_000 })).toBe('Under a minute today');
    expect([tileState({ id: 'a', approved: true, remainingMs: 0 }), statusText({ id: 'a', approved: true, remainingMs: 0 })]).toEqual(['done', 'Done for today']);
  });
});

describe('pads', () => {
  const pad = (pressed: number[], axes = [0, 0]) => ({ buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })), axes });

  it('read the d-pad, the left stick, A and B', () => {
    expect([...held(pad([12, 0]))].sort()).toEqual(['pick', 'up']);
    expect([...held(pad([], [0.9, -0.9]))].sort()).toEqual(['right', 'up']);
    expect([...held(pad([1], [0.3, 0.3]))]).toEqual(['back']);
    expect(quitHeld(pad([8, 9]))).toBe(true);
    expect(quitHeld(pad([9]))).toBe(false);
  });

  it('report each press once, and quit after Select and Start are held', () => {
    const frames: ((t: number) => void)[] = [];
    globalThis.requestAnimationFrame = (f) => frames.push(f);
    globalThis.cancelAnimationFrame = () => {};
    let pads = [pad([13])];
    const actions: string[] = [];
    let quits = 0;
    watchPads({ onAction: (a) => actions.push(a), onQuit: () => quits++ }, () => pads);
    const tick = (t: number) => frames.shift()!(t);
    tick(0);
    tick(16);
    pads = [pad([8, 9])];
    tick(32);
    tick(600);
    tick(1100);
    tick(2500);
    pads = [pad([])];
    tick(2600);
    expect(actions).toEqual(['down']);
    expect(quits).toBe(1);
  });
});
