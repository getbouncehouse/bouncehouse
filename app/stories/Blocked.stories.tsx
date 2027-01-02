// The page a pane shows in place of a site that is blocked (app/blocked.html).
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import blockedCss from '../src/blocked.css?inline';
import { useEffect, useRef } from 'react';
import { showBlocked, type Told } from '../src/blockedview';

function Blocked({ why, to, message = null, saidBy = 'Mommy', asked = null, refused }: { why: string; to: string; refused?: string } & Partial<Told>) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const ask = () => (refused ? Promise.reject(refused) : Promise.resolve());
    showBlocked(root.current!, `?${new URLSearchParams({ why, to })}`, { read: () => Promise.resolve({ message, saidBy, asked }), ask });
  }, [why, to, message, saidBy, asked, refused]);
  return <main id="blocked" ref={root} />;
}

const meta = {
  title: 'Blocked',
  component: Blocked,
  parameters: { pageCss: blockedCss },
  args: { why: 'filter', to: 'https://www.example.com/page' },
} satisfies Meta<typeof Blocked>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ByTheFilter: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'example.com is blocked' })).toBeVisible();
    await expect(canvas.queryByRole('link')).toBeNull();
    // An adult's yes opens nothing that kid safe blocks.
    await expect(canvas.queryByRole('button', { name: 'Ask a grown-up' })).toBeNull();
  },
};

/** In Playroom, and no activity has it. */
export const NotInAnActivity: Story = {
  args: { why: 'unnamed', to: 'https://www.nationalgeographic.com/animals' },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ask a grown-up' }));
    await expect(await canvas.findByRole('heading', { name: 'You asked for nationalgeographic.com' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Ask/ })).toBeNull();
  },
};

export const ByAnAdult: Story = { args: { why: 'block', to: 'https://www.roblox.com/home' } };

export const ByAnAdultWithAMessage: Story = {
  args: { why: 'block', to: 'https://www.roblox.com/home', message: 'Not on school nights. Ask me on Saturday.' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Not on school nights. Ask me on Saturday.')).toBeVisible();
    await expect(canvas.getByText('Mommy said')).toBeVisible();
  },
};

/** Whoever wrote it has left the family. */
export const ByAnAdultWhoLeft: Story = {
  args: { why: 'block', to: 'https://www.roblox.com/home', message: 'Not on school nights.', saidBy: null },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('A grown-up said')).toBeVisible();
  },
};

/** Opened again before an adult answers. */
export const StillAsked: Story = {
  args: { why: 'unnamed', to: 'https://poki.com/', asked: { isAllowed: null, message: null, saidBy: null } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'You asked for poki.com' })).toBeVisible();
  },
};

/** Blocked with a message, which stays while the ask waits. */
export const AskedPastABlock: Story = {
  args: { why: 'block', to: 'https://www.roblox.com/home', message: 'Not on school nights.' },
  play: async ({ canvas }) => {
    await canvas.findByText('Not on school nights.');
    await userEvent.click(canvas.getByRole('button', { name: 'Ask a grown-up' }));
    await expect(await canvas.findByRole('heading', { name: 'You asked for roblox.com' })).toBeVisible();
    await expect(canvas.getByText('Mommy blocked it and said')).toBeVisible();
    await expect(canvas.getByText('Not on school nights.')).toBeVisible();
  },
};

export const AnAdultSaidNo: Story = {
  args: { why: 'block', to: 'https://www.roblox.com/home', message: 'Not on school nights.', saidBy: 'Dad', asked: { isAllowed: false, message: 'After homework.', saidBy: 'Mommy' } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Mommy said no to roblox.com' })).toBeVisible();
    await expect(canvas.getByText('After homework.')).toBeVisible();
    await expect(canvas.getByText('Dad blocked it and said')).toBeVisible();
    await expect(canvas.getByText('Not on school nights.')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Ask again' })).toBeEnabled();
    await expect(canvas.getByRole('link', { name: 'Pick something else' })).toBeVisible();
  },
};

export const AskedForTooMany: Story = {
  args: { why: 'unnamed', to: 'https://poki.com/', refused: 'You’ve asked for 10 pages. Wait for a grown-up to answer.' },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ask a grown-up' }));
    await expect(await canvas.findByText(/^You’ve asked for 10 pages/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Ask a grown-up' })).toBeEnabled();
  },
};

export const SearchEngine: Story = { args: { why: 'search', to: 'https://www.startpage.com/' } };

export const WebProxy: Story = { args: { why: 'proxy', to: 'https://www.croxyproxy.com/' } };

/** The one that may pass: it offers the site again. */
export const Unchecked: Story = {
  args: { why: 'unchecked', to: 'https://poki.com/en/g/drive-mad' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('link', { name: 'Try again' })).toHaveAttribute('href', 'https://poki.com/en/g/drive-mad');
  },
};

/** A page can open this one with anything in its address. */
export const MadeUpAddress: Story = {
  args: { why: 'constructor', to: 'javascript:alert(1)//<img src=x onerror=alert(1)>' },
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('heading', { name: 'This site is blocked' })).toBeVisible();
    await expect(canvasElement.querySelector('a, img')).toBeNull();
  },
};
