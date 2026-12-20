// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const SHIM = readFileSync(new URL('../src-tauri/shim/gamepad.js', import.meta.url), 'utf8');

type Snapshot = { pads: { index: number; id: string; seq: number; buttons: number[]; pressed: number; axes: number[] }[] };

function page() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://game.example/' });
  const window = dom.window as unknown as Window & typeof globalThis & { __bouncehousePads(s: Snapshot): void; eval(src: string): unknown };
  window.eval(SHIM);
  const events: string[] = [];
  window.addEventListener('gamepadconnected', (e) => events.push(`+${(e as GamepadEvent).gamepad.index}`));
  window.addEventListener('gamepaddisconnected', (e) => events.push(`-${(e as GamepadEvent).gamepad.index}`));
  return { window, events, push: (s: Snapshot) => window.__bouncehousePads(s) };
}

const pad = (index: number, seq = 0, over: Partial<Snapshot['pads'][number]> = {}) => ({
  index,
  id: `Pad ${index} (STANDARD GAMEPAD)`,
  seq,
  buttons: new Array(17).fill(0),
  pressed: 0,
  axes: [0, 0, 0, 0],
  ...over,
});

describe('the gamepad shim', () => {
  it('shows no pads until the app sends some', () => {
    const { window } = page();
    expect(window.navigator.getGamepads()).toEqual([]);
  });

  it('shows exactly the pads in the snapshot, at their indices', () => {
    const { window, push, events } = page();
    push({ pads: [pad(1)] });
    const pads = window.navigator.getGamepads();
    expect(pads.length).toBe(2);
    expect(pads[0]).toBeNull();
    expect(pads[1]).toMatchObject({ index: 1, connected: true, mapping: 'standard', id: 'Pad 1 (STANDARD GAMEPAD)' });
    expect(events).toEqual(['+1']);
  });

  it('reports buttons and axes', () => {
    const { window, push } = page();
    const buttons = new Array(17).fill(0);
    buttons[0] = 1;
    buttons[7] = 0.6;
    push({ pads: [pad(0, 1, { buttons, pressed: (1 << 0) | (1 << 7), axes: [0.5, -1, 0, 0] })] });
    const p = window.navigator.getGamepads()[0]!;
    expect(p.buttons).toHaveLength(17);
    expect(p.buttons[0]).toMatchObject({ pressed: true, value: 1 });
    expect(p.buttons[7]).toMatchObject({ pressed: true, value: 0.6 });
    expect(p.buttons[1]).toMatchObject({ pressed: false, value: 0 });
    expect(p.axes).toEqual([0.5, -1, 0, 0]);
  });

  it('keeps the same object while a pad is unchanged, and a new snapshot when it changes', () => {
    const { window, push } = page();
    push({ pads: [pad(0, 3)] });
    const first = window.navigator.getGamepads()[0];
    push({ pads: [pad(0, 3)] });
    expect(window.navigator.getGamepads()[0]).toBe(first);
    push({ pads: [pad(0, 4)] });
    expect(window.navigator.getGamepads()[0]).not.toBe(first);
  });

  it('fires disconnect when a pad leaves, and both events when a different pad takes its index', () => {
    const { window, push, events } = page();
    push({ pads: [pad(0), pad(1)] });
    push({ pads: [pad(1)] });
    expect(events).toEqual(['+0', '+1', '-0']);
    push({ pads: [{ ...pad(1), id: 'Other (STANDARD GAMEPAD)' }] });
    expect(events).toEqual(['+0', '+1', '-0', '-1', '+1']);
    expect(window.navigator.getGamepads()[1]!.id).toBe('Other (STANDARD GAMEPAD)');
  });

  it('installs once even if injected twice', () => {
    const { window, push, events } = page();
    window.eval(SHIM);
    push({ pads: [pad(0)] });
    expect(events).toEqual(['+0']);
  });
});

describe('same-origin child frames the shim did not run in', () => {
  const frame = (window: Window & typeof globalThis) => {
    const iframe = window.document.createElement('iframe');
    window.document.body.appendChild(iframe);
    return iframe;
  };

  it('get the shim, and the latest snapshot, as soon as the frame joins the document', () => {
    const { window, push } = page();
    push({ pads: [pad(0), pad(2)] });
    frame(window);
    const child = window.frames[0] as Window & typeof globalThis;
    const pads = child.navigator.getGamepads();
    expect(pads.map((p) => p && p.index)).toEqual([0, null, 2]);
    expect(Array.isArray(pads)).toBe(true);
    expect(pads instanceof child.Array).toBe(true);
  });

  it('get the shim when the page builds the frame from HTML', () => {
    const { window, push } = page();
    push({ pads: [pad(1)] });
    window.document.body.innerHTML = '<iframe></iframe>';
    const iframe = window.document.querySelector('iframe') as HTMLIFrameElement;
    expect(iframe.contentWindow!.navigator.getGamepads()[1]).toMatchObject({ index: 1, connected: true });
    expect(iframe.contentDocument!.defaultView!.navigator.getGamepads()).toHaveLength(2);
  });

  it('get the shim when the frame was in the document before the shim ran', () => {
    const dom = new JSDOM('<!doctype html><html><body><iframe></iframe></body></html>', { runScripts: 'outside-only', url: 'https://game.example/' });
    const window = dom.window as unknown as Window & typeof globalThis & { __bouncehousePads(s: Snapshot): void; eval(src: string): unknown };
    window.eval(SHIM);
    window.__bouncehousePads({ pads: [pad(0)] });
    expect((window.frames[0] as Window & typeof globalThis).navigator.getGamepads()).toHaveLength(1);
  });

  it('follow later snapshots at once, and fire their own events', () => {
    const { window, push } = page();
    frame(window);
    const child = window.frames[0] as Window & typeof globalThis;
    const events: string[] = [];
    child.addEventListener('gamepadconnected', (e) => events.push(`+${(e as GamepadEvent).gamepad.index}`));
    push({ pads: [pad(0)] });
    expect(child.navigator.getGamepads()[0]).toMatchObject({ index: 0 });
    expect(events).toEqual(['+0']);
  });

  it('reach nested frames too', () => {
    const { window, push } = page();
    push({ pads: [pad(0)] });
    const outer = frame(window);
    const inner = outer.contentDocument!.createElement('iframe');
    outer.contentDocument!.body.appendChild(inner);
    const grandchild = window.frames[0].frames[0] as Window & typeof globalThis;
    expect(grandchild.navigator.getGamepads()).toHaveLength(1);
  });

  it('get later snapshots by message once the frame holds a new document', () => {
    const { window, push } = page();
    frame(window);
    const first = window.frames[0] as Window & typeof globalThis;
    const posted: unknown[] = [];
    // Stand in for navigation: the frame's next document is a different realm.
    Object.defineProperty(first, 'Navigator', { value: function Other() {}, configurable: true });
    first.postMessage = ((data: unknown) => posted.push(data)) as typeof first.postMessage;
    push({ pads: [pad(0)] });
    expect(posted).toEqual([{ __bouncehousePads: { pads: [pad(0)] } }]);
  });
});
