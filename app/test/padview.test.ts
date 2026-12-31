// @vitest-environment jsdom
import { detectFamily, families } from '../src/controllerFamily';
import { styleFor, updateAvatar } from '../src/liveAvatar';
import { describe, expect, it } from 'vitest';
import { padHtml } from '../src/padview';

describe('the controller check', () => {
  it('keeps the Xbox layout when wired pads share a model and only slots distinguish them', () => {
    for (const slot of [0, 1]) {
      expect(detectFamily({ name: 'Xbox Controller', identity: 'slot-045e-02ff-' + slot })).toBe('Xbox One');
    }
    expect(detectFamily({ name: 'Xbox Controller', identity: 'device-045e-0b12-abc' })).toBe('Xbox Series');
  });

  it('accepts every toolbar family and respects a manual Generic choice', () => {
    const pad = { index: 0, id: 'Xbox Controller', buttons: [], axes: [] };
    for (const family of families) {
      expect(styleFor(pad, { index: 0, family, number: 1, fill: '#2676cf' }).family).toBe(family);
    }
  });

  it('points at the pane’s bar without saying which side it is on, since a pane away from the top has it along its bottom', () => {
    const html = padHtml([], []);
    expect(html).toContain('this pane’s bar');
    expect(html).not.toMatch(/\b(above|below)\b/);
  });
  it('lights both diagonal directions above the resting D-pad and leaves the guide inert', () => {
    const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: [2, 12, 14, 16].includes(i), value: 1 }));
    const pad = { index: 0, id: 'Xbox Series', buttons, axes: [] };
    const root = document.createElement('div');
    root.innerHTML = padHtml([pad], []);
    const svg = root.querySelector('svg')!;
    const light = svg.querySelector('.dpad-light')!;
    expect(light.nextElementSibling).toBeNull();
    expect(light.querySelectorAll('.down')).toHaveLength(2);
    expect(svg.querySelector('[data-key="16"]')).toBeNull();
    expect(svg.querySelector('[data-key="2"].down text')?.textContent).toBe('X');
    buttons[12].pressed = false;
    updateAvatar(svg, pad);
    expect(light.querySelectorAll('.down')).toHaveLength(1);
    expect(light.querySelector('.down')?.getAttribute('data-key')).toBe('14');
  });
  it('maps the toolbar appearance by pane index and moves the matching controls in place', () => {
    const pad = { index: 4, id: 'Controller', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    const root = document.createElement('div');
    root.innerHTML = padHtml([pad], [], [{ index: 4, number: 2, family: 'Xbox 360', fill: '#d34442' }]);
    expect(root.querySelector('.badge')?.textContent).toBe('2');
    const svg = root.querySelector('svg')!;
    expect(svg.getAttribute('aria-label')).toBe('Xbox 360');
    expect(svg.querySelectorAll('[data-key]')).toHaveLength(16);
    pad.buttons[7] = { pressed: true, value: 0.5 };
    pad.buttons[0] = { pressed: true, value: 1 };
    pad.axes = [1, -1, 0, 0];
    updateAvatar(svg, pad);
    expect(svg.querySelector('[data-stick="0"]')?.getAttribute('transform')).toBe('translate(14 -14)');
    expect(svg.querySelector('[data-key="7"]')?.getAttribute('transform')).toBe('translate(0 8.5)');
    expect(svg.querySelector('[data-key="0"]')?.classList.contains('down')).toBe(true);
    pad.buttons[0] = { pressed: false, value: 0 };
    updateAvatar(svg, pad);
    expect(svg.querySelector('[data-key="0"]')?.classList.contains('down')).toBe(false);
  });
});
