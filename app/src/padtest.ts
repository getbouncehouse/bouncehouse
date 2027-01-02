import { invoke } from '@tauri-apps/api/core';
import { padHtml } from './padview';
import { updateAvatar, type Paint } from './liveAvatar';
import { showStart, type Start } from './startview';
import './padtest.css';
import './start.css';

const root = document.getElementById('padtest')!;
const log: string[] = [];
let paint: Paint[] = [];
let dirty = true;
let previous: Gamepad[] = [];

declare global {
  interface Window {
    __bouncehouseAppearance?: (styles: Paint[]) => void;
    /** The app calls it when what one of its own pages shows may have changed. */
    __bouncehouseRefresh?: () => void;
  }
}
window.__bouncehouseAppearance = (styles) => {
  if (JSON.stringify(paint) === JSON.stringify(styles)) return;
  paint = styles;
  dirty = true;
};

window.__bouncehouseRefresh = showStart(document.getElementById('start')!, {
  read: () => invoke<Start | null>('start_page'),
  open: (id) => invoke<void>('open_activity', { id }),
});

function note(line: string) {
  log.unshift(new Date().toLocaleTimeString() + '  ' + line);
  log.length = Math.min(log.length, 6);
  dirty = true;
}
window.addEventListener('gamepadconnected', (e) => note('connected #' + e.gamepad.index + '  ' + e.gamepad.id));
window.addEventListener('gamepaddisconnected', (e) => note('disconnected #' + e.gamepad.index));

function render() {
  const pads = navigator.getGamepads().filter((p): p is Gamepad => p !== null);
  const changed = pads.length !== previous.length || pads.some((p, i) => p !== previous[i]);
  if (dirty || changed) {
    const cards = root.querySelectorAll<HTMLElement>('.card');
    if (dirty || pads.length !== previous.length || pads.some((p, i) =>
      p.index !== previous[i].index || p.id !== previous[i].id || (p !== previous[i] && !cards[i]?.querySelector('svg')))) {
      root.innerHTML = padHtml(pads, log, paint);
      dirty = false;
    } else {
      pads.forEach((pad, i) => {
        if (pad !== previous[i]) updateAvatar(cards[i].querySelector('svg')!, pad);
      });
    }
    previous = pads;
  }
  requestAnimationFrame(render);
}
requestAnimationFrame(render);
