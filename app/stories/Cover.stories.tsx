// What a child sees as their time runs out: the strip that warns them
// (app/warning.html), then the page over theirs (app/cover.html).
import { useEffect, useRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import coverCss from '../src/cover.css?inline';
import { showCover, type Told } from '../src/coverview';
import warningCss from '../src/warning.css?inline';
import { showWarning } from '../src/warningview';

const [asked, started, left] = [fn(), fn(), fn()];

function Cover({ refused, ...told }: Told & { refused?: string }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    showCover(root.current!, {
      read: () => Promise.resolve(told),
      ask: async () => { asked(); if (refused) throw refused; },
      start: async () => void started(),
      leave: async () => void left(),
    });
  }, []);
  return <main id="cover" ref={root} />;
}

/** At 7 in the morning on Tuesday, for a family in Los Angeles. */
const morning = { atMs: Date.parse('2027-01-05T07:00:00-08:00'), zone: 'America/Los_Angeles', days: 1, isMidnight: false };
const midnight = { ...morning, atMs: Date.parse('2027-01-05T00:00:00-08:00'), isMidnight: true };

const meta = {
  title: 'Time is up',
  component: Cover,
  parameters: { pageCss: coverCss },
  args: { what: { kind: 'candy' }, more: midnight, asked: null, elsewhere: true },
} satisfies Meta<typeof Cover>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Out of candy, with veggies on the start page. */
export const Candy: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'That’s all the candy for today' })).toBeVisible();
    await expect(canvas.getByText('There’s more tomorrow.')).toBeVisible();
    started.mockClear();
    await userEvent.click(canvas.getByRole('button', { name: 'Pick something else' }));
    await expect(started).toHaveBeenCalled();
  },
};

export const OneActivity: Story = { args: { what: { kind: 'activity', name: 'Minecraft' } } };

/** Nothing else opens either, so there is nothing to pick. */
export const TheDay: Story = {
  args: { what: { kind: 'day' }, more: morning, elsewhere: false },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('There’s more tomorrow at 7:00 AM.')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Pick something else' })).toBeNull();
    left.mockClear();
    await userEvent.click(canvas.getByRole('button', { name: 'Let someone else play' }));
    await expect(left).toHaveBeenCalled();
  },
};

export const Bedtime: Story = {
  args: { what: { kind: 'bedtime' }, more: morning, elsewhere: false },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('You can play again tomorrow at 7:00 AM.')).toBeVisible();
  },
};

/** A limit of none at all on school days. */
export const OnlyOnWeekends: Story = {
  args: { what: { kind: 'activity', name: 'Minecraft' }, more: { ...midnight, atMs: Date.parse('2027-01-09T00:00:00-08:00'), days: 5 } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('There’s more on Saturday.')).toBeVisible();
  },
};

/** No day of the week has any. */
export const NoMoreThisWeek: Story = { args: { what: { kind: 'activity', name: 'Minecraft' }, more: null } };

export const Waiting: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ask for more time' }));
    await expect(await canvas.findByText('You asked for more time. A grown-up can say yes.')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Ask/ })).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Pick something else' })).toBeVisible();
  },
};

export const AnAdultSaidNo: Story = {
  args: { what: { kind: 'day' }, more: morning, elsewhere: false, asked: { isAllowed: false, message: 'Dinner first. Ask me after.', saidBy: 'Mommy' } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Mommy said no')).toBeVisible();
    await expect(canvas.getByText('Dinner first. Ask me after.')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Ask again' })).toBeEnabled();
  },
};

export const Offline: Story = {
  args: { refused: 'Can’t reach Bounce House. Check the internet, then try again.' },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ask for more time' }));
    await expect(await canvas.findByText(/^Can’t reach Bounce House/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Ask for more time' })).toBeEnabled();
  },
};

function Warning({ search }: { search: string }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => showWarning(root.current!, search), [search]);
  return <main id="warning" ref={root} style={{ width: 380 }} />;
}
const warning = (search: string, says: string): Story => ({
  parameters: { pageCss: warningCss },
  render: () => <Warning search={search} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(says)).toBeVisible();
  },
});
export const FiveMinutesLeft = warning('?kind=candy&name=&minutes=5', '5 minutes of candy left');
export const AMinuteLeftOfAnActivity = warning('?kind=activity&name=Minecraft&minutes=1', '1 minute of Minecraft left');
export const AMinuteLeftToday = warning('?kind=day&name=&minutes=1', '1 minute left today');
export const BedtimeSoon = warning('?kind=bedtime&name=&minutes=5', 'Bedtime in 5 minutes');
