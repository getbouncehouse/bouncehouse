// What the controller check draws for the pads its pane's Gamepad API
// reports. Kept apart from the page's loop so it can be drawn from fixtures.

import { liveAvatar, styleFor, type Paint } from './liveAvatar';
import { escape } from './escape';

/** The parts of a `Gamepad` the check draws. */
export interface PadView {
  index: number;
  id: string;
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
}

const stick = (x: number, y: number) =>
  `<span class="stick"><span class="dot" style="left:${50 + x * 45}%;top:${50 + y * 45}%"></span></span>`;

/** The check's HTML: a card per pad, or a hint when there is none, then the recent events. */
export function padHtml(pads: readonly PadView[], log: readonly string[], styles: Paint[] = []): string {
  const cards = pads
    .map(
      (p) => {
        const { family, number, fill } = styleFor(p, styles.find((style) => style.index === p.index));
        const known = family !== 'Generic';
        const heading = '<h2><span class="badge" style="background:' + fill + '">' + number + '</span>' + (known ? family : escape(p.id)) + '<small>#' + p.index + '</small></h2>';
        if (known) return '<section class="card">' + heading + liveAvatar(p, family, fill) + '</section>';
        return `<section class="card generic">${heading}
        <div class="sticks">${stick(p.axes[0] ?? 0, p.axes[1] ?? 0)}${stick(p.axes[2] ?? 0, p.axes[3] ?? 0)}</div>
        <div class="buttons">${p.buttons
          .map((b, i) => `<span class="button${b.pressed ? ' pressed' : ''}" style="--v:${b.value}">${i}</span>`)
          .join('')}</div>
      </section>`;
      },
    )
    .join('');
  // The pane's bar is along its top or its bottom, by where the pane is, so the hint names the bar, not a side.
  return `${cards ? '<div class="deck">' + cards + '</div>' : '<p class="empty">No controller is playing in this pane. Drag one here from Controllers, or type an address in this pane’s bar.</p>'}
    <footer><details><summary>Controller check &middot; Activity</summary><pre class="log">${log.map(escape).join('\n')}</pre></details><a href="storagetest.html">Storage check</a></footer>`;
}
