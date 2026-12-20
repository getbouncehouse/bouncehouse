// The controller check every pane opens on: draws what this pane's Gamepad
// API reports, so routing can be seen without a game.
import './padtest.css';

const root = document.getElementById('padtest')!;
const log: string[] = [];

const note = (line: string) => {
  log.unshift(`${new Date().toLocaleTimeString()}  ${line}`);
  log.length = Math.min(log.length, 6);
};
window.addEventListener('gamepadconnected', (e) => note(`connected #${e.gamepad.index}  ${e.gamepad.id}`));
window.addEventListener('gamepaddisconnected', (e) => note(`disconnected #${e.gamepad.index}`));

const stick = (x: number, y: number) =>
  `<span class="stick"><span class="dot" style="left:${50 + x * 45}%;top:${50 + y * 45}%"></span></span>`;

function render() {
  const pads = navigator.getGamepads().filter((p): p is Gamepad => p !== null);
  const cards = pads
    .map(
      (p) => `<section class="card">
        <h2><span class="index">#${p.index}</span> ${escape(p.id)}</h2>
        <div class="sticks">${stick(p.axes[0] ?? 0, p.axes[1] ?? 0)}${stick(p.axes[2] ?? 0, p.axes[3] ?? 0)}</div>
        <div class="buttons">${p.buttons
          .map((b, i) => `<span class="button${b.pressed ? ' pressed' : ''}" style="--v:${b.value}">${i}</span>`)
          .join('')}</div>
      </section>`,
    )
    .join('');
  root.innerHTML = `<h1>Controller check</h1>
    ${cards || '<p class="empty">No controller is routed to this pane. Pick one in the toolbar, or type an address above.</p>'}
    <pre class="log">${log.map(escape).join('\n')}</pre>`;
  requestAnimationFrame(render);
}

function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

requestAnimationFrame(render);
