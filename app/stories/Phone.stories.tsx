// An adult's phone: a child's history, what each may open, and the time zone,
// from the real pages
// in server/src, with a stand-in for the server.
import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { FamilyPages } from '../../server/src/Family';
import type { Ask, Blocked, Family, Rules } from '../../server/src/api';
import phoneCss from '../../server/src/index.css?inline';
import { lastDays, visits, zones } from './familyHistory';

const family: Family = {
  isAdmin: true,
  adults: [{ id: 1, name: 'Dana', avatar: '🦊', color: 0xe2552d, you: true, isAdmin: true, kidSafe: true }],
  children: [{ id: 2, name: 'Mia', avatar: '🦄', color: 0x9b51e0, cardCode: null, mode: 2 }, { id: 3, name: 'Sam', avatar: '🐸', color: 0x2d7be2, cardCode: 'AAAAAAAAAAAAAAAAAAAAAA', mode: 1 }],
  computers: [{ id: 1, name: 'Living room PC', seenMs: Date.now() }],
  timeZones: zones,
  asks: [],
  requests: [],
  invitations: [],
};
const rules: Rules = {
  version: 3,
  activities: [
    { id: 1, name: 'Scratch', startUrl: 'https://scratch.mit.edu/', places: ['scratch.mit.edu'], isCandy: true, children: null },
    { id: 2, name: 'Poki', startUrl: 'https://poki.com/en', places: ['poki.com', 'games.example'], isCandy: true, children: [3] },
    { id: 3, name: 'Minecraft', startUrl: 'https://classic.minecraft.net/', places: ['classic.minecraft.net'], isCandy: true, children: [] },
  ],
  blocks: [
    { id: 1, place: 'roblox.com', personId: null, message: 'Ask me first.', saidBy: 'Dana' },
    { id: 2, place: 'youtube.com/shorts', personId: 2, message: null, saidBy: 'Dana' },
  ],
};
const MIN = 60_000;
const now = Date.now();
/** Sam, in Playroom and inside Poki, where a game signs in through another site. */
const fromPlayroom: Ask = {
  id: 1, childId: 3, askedMs: now - 5 * MIN, site: 'youtube.com', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
  activity: { name: 'Poki', isOwn: true }, blocks: [], lately: ['accounts.google.com', 'cdn.games.example'],
};
/** Mia, in Adventure, for a page two blocks cover. */
const pastBlocks: Ask = {
  id: 2, childId: 2, askedMs: now - 3 * MIN, site: 'roblox.com', url: 'https://www.roblox.com/games/920587237/Adopt-Me',
  activity: null, blocks: [{ place: 'roblox.com', personId: null }, { place: 'roblox.com/games', personId: 2 }], lately: [],
};
const was = (blockedId: number, ago: number, site: string, url: string, reason: Blocked['reason'], more: Partial<Blocked> = {}): Blocked =>
  ({ blockedId, deviceId: 1, blockedMs: now - ago * MIN, site, url, reason, times: 1, activity: null, ...more });
const blocked: Blocked[] = [
  was(4, 5, 'youtube.com', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 1, { activity: 'Poki', times: 3 }),
  was(3, 6, 'google.com', 'https://accounts.google.com/', 1, { activity: 'Poki' }),
  was(2, 50, 'roblox.com', 'https://www.roblox.com/', 2),
  was(1, 1500, 'casino.example', 'https://casino.example/', 3),
];
/** The plainest yes an adult can send. */
const yes = { yes: true, alone: false, place: null, also: [], everyone: false, join: false };
/** Hears each change sent. */
const sent = fn();

/** Answers the pages' requests. `history`: whether there is any, or the server is down. */
function answer(history: 'some' | 'none' | 'down', asks: Ask[], holds: boolean) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://bouncehou.se');
    if (init?.method && init.method !== 'GET') {
      sent(init.method, url.pathname, init.body ? JSON.parse(String(init.body)) : undefined);
      // Held, the page stays on the screen the story is of.
      return holds ? new Promise(() => {}) : Response.json({ ok: true });
    }
    if (url.pathname === '/api/family') return Response.json({ ...family, asks });
    if (history === 'down') return Response.json({ message: 'Bounce House is having trouble. Try again in a few minutes.' }, { status: 503 });
    if (url.pathname === '/api/family/rules') return Response.json(rules);
    if (url.pathname.endsWith('/favorites'))
      return Response.json([{ site: 'youtube.com', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', title: 'How volcanoes work' }]);
    if (url.pathname.endsWith('/blocked')) return Response.json({ blocked: history === 'some' ? blocked : [], before: null });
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
  parameters: { pageCss: phoneCss, history: 'some', asks: [], holds: true },
  loaders: [({ parameters }) => answer(parameters.history, parameters.asks, parameters.holds)],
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

const press = async ({ canvas, userEvent }: Parameters<Play>[0], ...names: (string | RegExp)[]) => {
  for (const name of names) await userEvent.click(await canvas.findByRole('button', { name }));
};

/** Each usual answer is one press. */
export const ChildrenAsk: Story = {
  parameters: { asks: [fromPlayroom, pastBlocks] },
  play: async ({ canvas, userEvent }) => {
    sent.mockClear();
    const sam = within(await canvas.findByRole('region', { name: 'Sam asks for a page' }));
    await expect(sam.getByText('Sam asks to open youtube.com')).toBeVisible();
    await expect(sam.getByRole('button', { name: 'Allow all of youtube.com' })).toBeVisible();
    // Two blocks cover this one: it says which before they go.
    const mia = within(canvas.getByRole('region', { name: 'Mia asks for a page' }));
    await expect(mia.queryByRole('button', { name: /^Allow all of/ })).toBeNull();
    await userEvent.click(mia.getByRole('button', { name: 'Allow this page' }));
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', { ...yes, alone: true });
    await userEvent.click(sam.getByRole('button', { name: 'Allow this page' }));
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/1', { ...yes, place: 'youtube.com/watch?v=aqz-KE-bpKQ' });
  },
};

/** One block covers the page, and it is every child's. */
export const AsksPastOneBlock: Story = {
  parameters: { asks: [{ ...pastBlocks, blocks: pastBlocks.blocks.slice(0, 1) }] },
  play: async (context) => {
    sent.mockClear();
    await press(context, 'Allow all of roblox.com for every child');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', yes);
    await press(context, 'Keep it blocked');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', { yes: false, message: null });
  },
};

/** In Playroom, a yes is an activity of its own, unless the adult puts it where Sam was. */
export const AnswerInPlayroom: Story = {
  parameters: { asks: [fromPlayroom] },
  play: async (context) => {
    const { canvas, userEvent } = context;
    sent.mockClear();
    await press(context, 'More choices');
    await userEvent.click(await canvas.findByRole('radio', { name: /^This page/ }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Allow all of accounts.google.com too' }));
    await expect(canvas.getByRole('radio', { name: /^An activity of its own/ })).toBeChecked();
    await press(context, 'Allow this page');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/1', { ...yes, place: 'youtube.com/watch?v=aqz-KE-bpKQ', also: ['accounts.google.com'] });
  },
};

/** An activity other children have too says so before it grows. */
export const AnswerForEveryone: Story = {
  parameters: { asks: [{ ...fromPlayroom, activity: { name: 'Scratch', isOwn: false }, lately: [] }] },
  play: async (context) => {
    sent.mockClear();
    await press(context, 'More choices');
    await context.userEvent.click(await context.canvas.findByRole('radio', { name: /^Scratch, where Sam was.*For everyone who has it/ }));
    await press(context, 'Allow all of youtube.com');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/1', { ...yes, place: 'youtube.com', join: true });
  },
};

/** Both blocks cover the page, so both are named and both go. */
export const AnswerPastBlocks: Story = {
  parameters: { asks: [pastBlocks] },
  play: async (context) => {
    sent.mockClear();
    await press(context, 'More choices', 'Allow only this page, only for Mia');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', { ...yes, alone: true });
    await press(context, 'Allow all of these pages for every child');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', yes);
  },
};

/** In Playroom, removing the block opens nothing by itself, so what to allow comes next. */
export const AnswerPastABlockInPlayroom: Story = {
  parameters: { asks: [{ ...fromPlayroom, blocks: [{ place: 'youtube.com', personId: null }] }] },
  play: async (context) => {
    sent.mockClear();
    await press(context, 'More choices');
    await context.userEvent.click(await context.canvas.findByRole('checkbox', { name: 'Allow all of accounts.google.com too' }));
    await press(context, 'Allow only this page, only for Sam');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/1', { ...yes, alone: true, also: ['accounts.google.com'] });
    await press(context, 'Choose what to allow', 'Remove the block for every child and allow all of youtube.com');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/1', { ...yes, place: 'youtube.com', also: ['accounts.google.com'] });
    await press(context, 'Back');
  },
};

/** Only the host of a sign-in page is kept: nothing there is narrower than a block on a path. */
export const AnswerForASignInPage: Story = {
  parameters: { asks: [{ ...pastBlocks, site: 'google.com', url: 'https://accounts.google.com/', blocks: [{ place: 'accounts.google.com/signin', personId: null }] }] },
  play: async (context) => {
    await expect(await context.canvas.findByRole('button', { name: 'Allow all of accounts.google.com/signin for every child' })).toBeVisible();
    await expect(context.canvas.queryByRole('button', { name: 'Allow this page' })).toBeNull();
    await press(context, 'More choices');
    await expect(await context.canvas.findByRole('button', { name: 'Allow all of accounts.google.com/signin for every child' })).toBeVisible();
    await expect(context.canvas.queryByRole('button', { name: /only this page/ })).toBeNull();
  },
};

/** The block went after Mia asked. Another may cover the page since, so a yes names the page, and a no doesn't say it is blocked. */
export const AskNothingBlocksNow: Story = {
  parameters: { asks: [{ ...pastBlocks, blocks: [] }] },
  play: async (context) => {
    sent.mockClear();
    await expect(await context.canvas.findByText(/^What blocked it when Mia asked is gone/)).toBeVisible();
    await expect(context.canvas.queryByRole('button', { name: /^Keep/ })).toBeNull();
    await press(context, 'Allow this page');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', { ...yes, alone: true });
    await press(context, 'Tell Mia no');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/2', { yes: false, message: null });
    await press(context, 'More choices', 'Allow this page');
    await expect(sent).toHaveBeenLastCalledWith('POST', '/api/family/asks/2', { ...yes, alone: true });
    await press(context, 'Tell Mia no and say why', 'Back', 'Back');
  },
};

export const KeepItBlocked: Story = {
  parameters: { asks: [fromPlayroom] },
  play: async (context) => {
    sent.mockClear();
    await press(context, 'More choices', 'Keep it blocked and say why');
    await context.userEvent.type(await context.canvas.findByLabelText(/Tell Sam why/), 'After homework.');
    await press(context, 'Keep it blocked');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/asks/1', { yes: false, message: 'After homework.' });
  },
};

export const ActivitiesAndBlocks: Story = {
  play: async (context) => {
    await press(context, 'Activities and blocks');
    await expect(await context.canvas.findByRole('button', { name: /Minecraft.*Nobody/ })).toBeVisible();
    await expect(context.canvas.getByRole('button', { name: /youtube\.com\/shorts.*Mia/ })).toBeVisible();
  },
};

export const MakeAnActivity: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    sent.mockClear();
    await press(context, 'Activities and blocks', 'Make an activity');
    await userEvent.type(await canvas.findByLabelText('Name'), 'Chess');
    await userEvent.type(canvas.getByLabelText('Opens'), 'lichess.org/training');
    await userEvent.click(canvas.getByRole('checkbox', { name: /Every child/ }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Sam' }));
    await press(context, 'Save');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/activities', { name: 'Chess', startUrl: 'https://lichess.org/training', places: ['lichess.org'], isCandy: true, children: [2] });
  },
};

export const ChangeAnActivity: Story = {
  play: async (context) => {
    await press(context, 'Activities and blocks', /^Poki/);
    await expect(await context.canvas.findByLabelText(/Everything it may open/)).toHaveValue('poki.com\ngames.example');
  },
};

export const NotAnAddress: Story = {
  play: async (context) => {
    sent.mockClear();
    await press(context, 'Activities and blocks', 'Block a site or a page');
    await context.userEvent.type(await context.canvas.findByLabelText('Address'), 'that game');
    await press(context, 'Block it');
    await expect(await context.canvas.findByRole('alert')).toHaveTextContent('that game isn’t an address.');
    await expect(sent).not.toHaveBeenCalled();
  },
};

export const BlockASite: Story = {
  play: async (context) => {
    sent.mockClear();
    await press(context, 'Activities and blocks', 'Block a site or a page');
    await context.userEvent.type(await context.canvas.findByLabelText('Address'), 'example.com');
    await context.userEvent.selectOptions(context.canvas.getByLabelText('For'), 'Mia');
    await context.userEvent.type(context.canvas.getByLabelText(/What they’ll read/), 'Too scary.');
    await press(context, 'Block it');
    await expect(sent).toHaveBeenCalledWith('PUT', '/api/family/blocks', { place: 'example.com', personId: 2, message: 'Too scary.' });
  },
};

export const ChildsMode: Story = {
  play: async (context) => {
    await press(context, /^Mia/, 'Adventure: what Mia may open');
    await expect(await context.canvas.findByRole('radio', { name: /^Adventure/ })).toBeChecked();
    // Nothing to change until the other is picked.
    await expect(context.canvas.queryByRole('button', { name: /^(Choose|Switch)/ })).toBeNull();
  },
};

/** A child who moves to Playroom keeps what the adult picks of what they use. */
export const MoveToPlayroom: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    sent.mockClear();
    await press(context, /^Mia/, 'Adventure: what Mia may open');
    await userEvent.click(await canvas.findByRole('radio', { name: /^Playroom/ }));
    await press(context, 'Choose Mia’s activities');
    await userEvent.click(await canvas.findByRole('checkbox', { name: /How volcanoes work/ }));
    // Every child has it already.
    await expect(canvas.queryByRole('checkbox', { name: /scratch/ })).toBeNull();
    await press(context, 'Start Playroom');
    await expect(sent).toHaveBeenCalledWith('POST', '/api/family/children/2/playroom', {
      activities: [{ name: 'How volcanoes work', startUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', places: ['youtube.com/watch?v=aqz-KE-bpKQ'], isCandy: true, children: [2] }],
    });
  },
};

export const WhatWasBlocked: Story = {
  play: async (context) => {
    const { canvas } = context;
    await press(context, /^Sam/, 'See what Sam couldn’t open');
    await expect(await canvas.findByRole('region', { name: 'By Kid safe' })).toHaveTextContent('casino.example');
    // Only for what no rule names.
    await expect(canvas.getAllByRole('button', { name: 'Make it an activity' })).toHaveLength(2);
  },
};

export const NothingWasBlocked: Story = {
  parameters: { history: 'none' },
  play: async (context) => {
    await press(context, /^Sam/, 'See what Sam couldn’t open');
    await expect(await context.canvas.findByText(/^Nothing here\. When your rules or Kid safe stop Sam/)).toBeVisible();
  },
};
