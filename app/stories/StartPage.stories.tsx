// What a pane opens on for a child (app/padtest.html): their activities, and
// in Adventure their favorites, above the controller check.
import { useEffect, useRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import padCss from '../src/padtest.css?inline';
import startCss from '../src/start.css?inline';
import { padHtml } from '../src/padview';
import { showStart, type Start } from '../src/startview';

const opened = fn();

function StartPage(start: Start) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    void showStart(root.current!, { read: () => Promise.resolve(start), open: async (id) => void opened(id) });
  }, [start]);
  return (
    <>
      <nav id="start" aria-label="Your start page" ref={root} />
      <main id="padtest" dangerouslySetInnerHTML={{ __html: padHtml([{ index: 0, id: 'Xbox Series', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }], []) }} />
    </>
  );
}

const meta = {
  title: 'Start page',
  component: StartPage,
  parameters: { pageCss: padCss + startCss, layout: 'fullscreen' },
  args: {
    isPlayroom: true,
    activities: [{ id: 1, name: 'Minecraft' }, { id: 2, name: 'Scratch' }, { id: 3, name: 'Drawing with Grandma' }],
    favorites: [],
    answers: [],
  },
  decorators: [(Story) => <div><Story /></div>],
} satisfies Meta<typeof StartPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Playroom: Story = {
  play: async ({ canvas }) => {
    opened.mockClear();
    await userEvent.click(await canvas.findByRole('button', { name: 'Scratch' }));
    await expect(opened).toHaveBeenCalledWith(2);
  },
};

export const Adventure: Story = {
  args: {
    isPlayroom: false,
    activities: [{ id: 2, name: 'Scratch' }],
    favorites: [
      { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', name: 'How volcanoes work', site: 'youtube.com' },
      { url: 'https://poki.com/en/g/tetris', name: 'Tetris - Play on Poki, the best place to play free games with your friends and family', site: 'poki.com' },
      { url: 'https://chess.com/', name: 'chess.com', site: 'chess.com' },
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('link', { name: /How volcanoes work/ })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ');
  },
};

export const AnAdultAnswered: Story = {
  args: {
    answers: [
      { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', site: 'youtube.com', isAllowed: true, message: null, saidBy: 'Mommy' },
      { url: 'https://www.roblox.com/home', site: 'roblox.com', isAllowed: false, message: 'After homework. Promise!', saidBy: 'Mommy' },
      { url: 'https://poki.com/', site: 'poki.com', isAllowed: false, message: null, saidBy: 'Mommy' },
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('link', { name: 'youtube.com' })).toBeVisible();
    await expect(canvas.getByText('Mommy said no to roblox.com')).toBeVisible();
    await expect(canvas.getByText('After homework. Promise!')).toBeVisible();
  },
};

export const NothingYet: Story = {
  args: { activities: [] },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/A grown-up in your family can give you activities/)).toBeVisible();
  },
};
