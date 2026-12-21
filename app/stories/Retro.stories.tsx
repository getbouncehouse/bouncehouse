// The retro player (retro/): its shelf in each state a game can be in, and
// the stage while a game plays. Drawn from the page's own markup and styles,
// with fixtures in place of stored games and a running core.
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useLayoutEffect, useRef } from 'react';
import { expect } from 'storybook/test';
import page from '../../retro/index.html?raw';
import retroCss from '../../retro/src/style.css?inline';
import type { BounceTitle } from '../../sdk/bounce';
import type { Game } from '../../retro/src/library';
import { renderShelf } from '../../retro/src/shelf';

const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');

interface RetroProps {
  avatar: string;
  color: string;
  games: Game[];
  /** Each game's title status, by game ID; a game with none is waiting for a parent. */
  statuses: Record<string, BounceTitle>;
  toast?: string;
  /** While a game plays: the clock's text, or null when it has no limit. */
  playing?: { clock: string | null };
}

/** Paints the canvas with a test pattern in place of a running core: no game runs in Storybook. */
function paintScreen(canvas: HTMLCanvasElement) {
  canvas.width = 256;
  canvas.height = 240;
  const g = canvas.getContext('2d');
  if (!g) return;
  const bars = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
  bars.forEach((color, i) => {
    g.fillStyle = color;
    g.fillRect((i * 256) / bars.length, 0, 256 / bars.length + 1, 240);
  });
  g.fillStyle = '#000a';
  g.fillRect(48, 100, 160, 40);
  g.fillStyle = '#fff';
  g.font = '12px monospace';
  g.textAlign = 'center';
  g.fillText('A game plays here', 128, 124);
}

function RetroPage({ avatar, color, games, statuses, toast, playing }: RetroProps) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current!;
    el.innerHTML = body;
    const $ = <T extends HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
    const me = $('.me');
    me.textContent = avatar;
    me.style.setProperty('--player', color);
    const shelf = $<HTMLUListElement>('.shelf');
    const statusMap = new Map(Object.entries(statuses));
    const draw = () => renderShelf(shelf, games, statusMap, { play: () => {}, forget: () => {}, add: () => {} });
    draw();
    if (toast) {
      $('.toast').textContent = toast;
      $('.toast').hidden = false;
    }
    if (playing) {
      $('.library').hidden = true;
      $('.stage').hidden = false;
      paintScreen($<HTMLCanvasElement>('canvas'));
      const clock = $('.time');
      clock.hidden = playing.clock === null;
      clock.textContent = playing.clock ?? '';
    }
  }, [avatar, color, games, statuses, toast, playing]);
  return <div ref={root} />;
}

const game = (id: string, name: string, fileName: string, system: Game['system']): Game => ({ id, name, fileName, system, added: 0 });
const GAMES = [
  game('a', 'Concentration Room', 'croom.nes', 'nes'),
  game('b', 'Number Munch', 'munch.gba', 'gba'),
  game('c', 'Tobu Tobu Girl', 'tobutobugirl.gb', 'gb'),
  game('d', 'µCity', 'ucity.gbc', 'gb'),
  game('e', 'Waiting Game', 'waiting.nes', 'nes'),
];
const status = (id: string, remainingMs: number | null, approved = true): BounceTitle => ({ id, approved, remainingMs });

const meta = {
  title: 'Retro player',
  component: RetroPage,
  parameters: { pageCss: retroCss },
  args: { avatar: '🦊', color: '#e2552d', games: GAMES, statuses: {} },
} satisfies Meta<typeof RetroPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EmptyShelf: Story = { args: { games: [] } };

/** One game in each state: time left, no limit, under a minute, done for today, waiting for a parent. */
export const Shelf: Story = {
  args: {
    statuses: {
      a: status('a', 25 * 60_000),
      b: status('b', null),
      c: status('c', 40_000),
      d: status('d', 0),
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: /Waiting Game/ })).toHaveTextContent('Ask a parent');
    await expect(canvas.getByRole('button', { name: /µCity/ })).toHaveTextContent('Done for today');
  },
};

export const RemovingAGame: Story = {
  args: Shelf.args,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByTitle('Remove “Concentration Room” from this shelf'));
    await expect(canvas.getByText('Remove?')).toBeVisible();
  },
};

export const AskAParent: Story = {
  args: { ...Shelf.args, toast: '“Waiting Game” is waiting for a parent. Ask them to look at the toolbar.' },
};

export const Playing: Story = { args: { playing: { clock: '25 min left' } } };

export const PlayingWithNoLimit: Story = { args: { playing: { clock: null } } };

export const PlayingLastMinute: Story = { args: { playing: { clock: 'Less than a minute left' } } };

export const PlayingWithoutSaving: Story = {
  args: { playing: { clock: '25 min left' }, toast: '“Concentration Room” is open somewhere else for this player, so this game won’t save.' },
};
