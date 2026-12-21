// The controller check every pane opens on: draws what this pane's Gamepad
// API reports, so routing can be seen without a game.
import { padHtml } from './padview';
import './padtest.css';

const root = document.getElementById('padtest')!;
const log: string[] = [];

const note = (line: string) => {
  log.unshift(`${new Date().toLocaleTimeString()}  ${line}`);
  log.length = Math.min(log.length, 6);
};
window.addEventListener('gamepadconnected', (e) => note(`connected #${e.gamepad.index}  ${e.gamepad.id}`));
window.addEventListener('gamepaddisconnected', (e) => note(`disconnected #${e.gamepad.index}`));

function render() {
  root.innerHTML = padHtml(navigator.getGamepads().filter((p): p is Gamepad => p !== null), log);
  requestAnimationFrame(render);
}

requestAnimationFrame(render);
