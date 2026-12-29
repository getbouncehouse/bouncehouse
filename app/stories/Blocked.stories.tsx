// The page a pane shows in place of a site that kid safe blocked (app/blocked.html).
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import blockedCss from '../src/blocked.css?inline';
import { blockedHtml } from '../src/blockedview';

function Blocked({ why, to }: { why: string; to: string }) {
  return <main id="blocked" dangerouslySetInnerHTML={{ __html: blockedHtml(`?${new URLSearchParams({ why, to })}`) }} />;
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
    await expect(canvas.getByRole('heading', { name: 'example.com is blocked' })).toBeVisible();
    await expect(canvas.queryByRole('link')).toBeNull();
  },
};

export const SearchEngine: Story = { args: { why: 'search', to: 'https://www.startpage.com/' } };

export const WebProxy: Story = { args: { why: 'proxy', to: 'https://www.croxyproxy.com/' } };

/** The one that may pass: it offers the site again. */
export const Unchecked: Story = {
  args: { why: 'unchecked', to: 'https://poki.com/en/g/drive-mad' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', 'https://poki.com/en/g/drive-mad');
  },
};

/** A page can open this one with anything in its address. */
export const MadeUpAddress: Story = {
  args: { why: 'constructor', to: 'javascript:alert(1)//<img src=x onerror=alert(1)>' },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { name: 'This site is blocked' })).toBeVisible();
    await expect(canvasElement.querySelector('a, img')).toBeNull();
  },
};
