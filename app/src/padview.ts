// What the controller check draws for the pads its pane's Gamepad API
// reports. Kept apart from the page's loop so it can be drawn from fixtures.

/** The parts of a `Gamepad` the check draws. */
export interface PadView {
  index: number;
  id: string;
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
}

const stick = (x: number, y: number) =>
  `<span class="stick"><span class="dot" style="left:${50 + x * 45}%;top:${50 + y * 45}%"></span></span>`;

export function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The check's HTML: a card per pad, or a hint when there is none, then the recent events. */
export function padHtml(pads: readonly PadView[], log: readonly string[]): string {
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
  return `<h1>Controller check</h1>
    ${cards || '<p class="empty">No controller is playing in this pane. Pick one in the toolbar, or type an address above.</p>'}
    <pre class="log">${log.map(escape).join('\n')}</pre>`;
}
