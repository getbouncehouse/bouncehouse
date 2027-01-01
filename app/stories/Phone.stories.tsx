// An adult's phone: a child's history and the time zone, from the real pages
// in server/src, with a stand-in for the server.
import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { FamilyPages } from '../../server/src/Family';
import type { Family } from '../../server/src/api';
import phoneCss from '../../server/src/index.css?inline';
import { lastDays, visits, zones } from './familyHistory';

const family: Family = {
  isAdmin: true,
  adults: [{ id: 1, name: 'Dana', avatar: '🦊', color: 0xe2552d, you: true, isAdmin: true, kidSafe: true }],
  children: [{ id: 2, name: 'Mia', avatar: '🦄', color: 0x9b51e0, cardCode: null, mode: 2 }, { id: 3, name: 'Sam', avatar: '🐸', color: 0x2d7be2, cardCode: 'AAAAAAAAAAAAAAAAAAAAAA', mode: 1 }],
  computers: [{ id: 1, name: 'Living room PC', seenMs: Date.now() }],
  timeZones: zones,
  requests: [],
  invitations: [],
};
/** Hears each change sent. */
const sent = fn();

/** Answers the pages' requests. `history`: whether there is any, or the server is down. */
function answer(history: 'some' | 'none' | 'down') {
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://bouncehou.se');
    if (init?.method && init.method !== 'GET') {
      sent(init.method, url.pathname, JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    if (url.pathname === '/api/family') return Response.json(family);
    if (history === 'down') return Response.json({ message: 'Bounce House is having trouble. Try again in a few minutes.' }, { status: 503 });
    const from = url.searchParams.get('from');
    const days = from ? Math.round((Date.parse(url.searchParams.get('to')!) - Date.parse(from)) / 86_400_000) + 1 : 0;
    const { time, hours } = history === 'some' ? lastDays(days) : { time: { totalMs: 0, sites: [] }, hours: [] };
    if (url.pathname.endsWith('/sites')) return Response.json(time);
    if (url.pathname.endsWith('/hours')) return Response.json(hours);
    const site = url.searchParams.get('site');
    const all = history === 'some' ? visits.filter((visit) => !site || visit.site.id === Number(site)) : [];
    // Two answers, so that there is more to show.
    const rest = url.searchParams.has('before');
    return Response.json({ visits: rest ? all.slice(4) : all.slice(0, 4), before: !rest && all.length > 4 ? { startedMs: all[3]!.startedMs, deviceId: 1, visitId: all[3]!.visitId } : null });
  };
}

const onPhone: Decorator = (Story) => <div style={{ maxWidth: 400, margin: '0 auto' }}><main><Story /></main></div>;
const meta = {
  title: 'Adult’s phone',
  component: FamilyPages,
  args: { errand: null, onErrandDone: () => {}, busy: false, act: async (_, action) => void (await action()) },
  decorators: [onPhone],
  parameters: { pageCss: phoneCss, history: 'some' },
  loaders: [({ parameters }) => answer(parameters.history)],
} satisfies Meta<typeof FamilyPages>;
export default meta;
type Story = StoryObj<typeof meta>;
type Play = NonNullable<Story['play']>;

const toHistory: Play = async ({ canvas, userEvent }) => {
  await userEvent.click(await canvas.findByRole('button', { name: /Mia/ }));
  await userEvent.click(await canvas.findByRole('button', { name: 'See Mia’s history' }));
};

export const ChildsHistory: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    await toHistory(context);
    await expect(await canvas.findByRole('button', { name: /poki\.com.*59 min · 3 pages opened/ })).toBeVisible();
    await expect(await canvas.findByRole('link', { name: 'Tetris - Play on Poki' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Show more' }));
    await expect(await canvas.findByRole('link', { name: 'https://poki.com/en' })).toBeVisible();
  },
};

export const ChildsDay: Story = {
  play: async (context) => {
    await toHistory(context);
    await context.userEvent.click(context.canvas.getByRole('button', { name: 'Today' }));
    await expect(await context.canvas.findByRole('button', { name: /poki\.com.*24 min · 1 page opened/ })).toBeVisible();
  },
};

export const OneSite: Story = {
  play: async (context) => {
    await toHistory(context);
    await context.userEvent.click(await context.canvas.findByRole('button', { name: /youtube\.com/ }));
    await expect(await context.canvas.findByText('Sign-in page')).toBeVisible();
    await expect(context.canvas.queryByText('Tetris - Play on Poki')).toBeNull();
  },
};

export const NoHistoryYet: Story = {
  parameters: { history: 'none' },
  play: async (context) => {
    await toHistory(context);
    await expect(await context.canvas.findByText('Nothing in these days.')).toBeVisible();
  },
};

export const HistoryWontLoad: Story = {
  parameters: { history: 'down' },
  play: async (context) => {
    await toHistory(context);
    await expect((await context.canvas.findAllByRole('alert')).length).toBeGreaterThan(0);
  },
};

/** An adult who gives up a child's card is told what that lets a sibling see. */
export const GiveUpTheCard: Story = {
  play: async ({ canvas, userEvent }) => {
    sent.mockClear();
    await userEvent.click(await canvas.findByRole('button', { name: /Sam/ }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Click their name instead' }));
    await expect(canvas.getByText(/then see Sam’s history/)).toBeVisible();
    await expect(sent).not.toHaveBeenCalled();
  },
};

export const SetTheTimeZone: Story = {
  play: async ({ canvas, userEvent }) => {
    sent.mockClear();
    await userEvent.click(await canvas.findByRole('button', { name: 'America/Los Angeles' }));
    await userEvent.selectOptions(await canvas.findByRole('combobox', { name: 'Time zone' }), 'Europe/Paris');
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(sent).toHaveBeenCalledWith('PUT', '/api/family/time-zone', { name: 'Europe/Paris' });
  },
};
