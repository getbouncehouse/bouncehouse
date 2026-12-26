// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const SHIM = readFileSync(new URL('../src-tauri/shim/pointer.js', import.meta.url), 'utf8');

type At = { x: number; y: number; held: boolean } | null;

function page() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://game.example/' });
  const window = dom.window as unknown as Window & typeof globalThis & { __bouncehousePointer(at: At): void; eval(src: string): unknown };
  window.eval(SHIM);
  const arrow = () => window.document.querySelector<HTMLElement>('html > div[aria-hidden]');
  return { window, arrow, point: (at: At) => window.__bouncehousePointer(at) };
}

describe('the pointer shim', () => {
  it('adds nothing to a page until a controller points there', () => {
    const { arrow, point } = page();
    expect(arrow()).toBeNull();
    point(null);
    expect(arrow()).toBeNull();
  });

  it('draws one arrow where the pointer is, which no click can land on', () => {
    const { window, arrow, point } = page();
    point({ x: 10, y: 20.5, held: false });
    point({ x: 11, y: 20.5, held: true });
    expect(window.document.querySelectorAll('html > div').length).toBe(1);
    expect(arrow()!.style.transform).toBe('translate(11px, 20.5px)');
    expect(arrow()!.style.pointerEvents).toBe('none');
  });

  it('takes the arrow away, and puts it back in a document that dropped it', () => {
    const { arrow, point } = page();
    point({ x: 1, y: 1, held: false });
    arrow()!.remove();
    point({ x: 2, y: 1, held: false });
    expect(arrow()).not.toBeNull();
    point(null);
    expect(arrow()).toBeNull();
  });
});
