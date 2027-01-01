// The toolbar in each of its notable states, against a stand-in backend
// (backend.ts): what a parent sees and answers. Stories that open a prompt
// click through to it, as a parent would.
import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { emit } from '@tauri-apps/api/event';
import { expect, fn, waitFor, within } from 'storybook/test';
import type { HistoryBlocked, HistoryPage, PersonSummary, ToolbarState } from '../src/api';
import { Toolbar } from '../src/Toolbar';
import toolbarCss from '../src/toolbar.css?inline';
import familyCss from '../src/family/family.css?inline';
import { mockBackend, type Backend } from './backend';
import { dragPad } from './dragPad';
import { pagesCss } from './pages';
import { lastDays, visits, zones } from './familyHistory';
import { fox, frog, game, household, pane, problem, retro, unicorn } from './fixtures';

/** The whole window: the toolbar fills it, and the panes' pages are drawn as blanks. */
const inWindow: Decorator = (Story, { parameters }) => (
  <div style={{ width: parameters.windowWidth ?? '100%', height: '100vh' }}>
    <Story />
  </div>
);

const meta = {
  title: 'Toolbar',
  component: Toolbar,
  decorators: [inWindow],
  parameters: { pageCss: toolbarCss + familyCss + pagesCss },
  loaders: [({ parameters }) => mockBackend(parameters.backend as Backend)],
} satisfies Meta<typeof Toolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

const backend = (b: Backend) => ({ backend: b });

// --- Panes, players and controllers ---------------------------------------

export const TwoPlayers: Story = { parameters: backend({ state: household() }) };

export const NoController: Story = { parameters: backend({ state: household({ pads: [] }) }) };

export const GlobalControllers: Story = {
  parameters: backend({ state: household({ pads: [
    { id: 0, name: 'Xbox Controller', route: 'left', pointer: false },
    { id: 1, name: 'Xbox Controller', route: 'right', pointer: false },
    { id: 2, name: 'Xbox Controller', identity: 'device-045e-0b13-story', route: 'all', pointer: false },
  ] }) }),
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole('button', { name: 'Controllers' });
    await userEvent.click(toggle);
    const panels = () => canvas.queryAllByRole('region', { name: /controllers$/ });
    await expect(panels()).toHaveLength(2);
    for (const panel of panels()) {
      await expect(within(panel).getAllByRole('group', { name: 'Xbox Controller' })).toHaveLength(2);
    }
    const shared = panels().map((panel) => within(panel).getAllByRole('group', { name: 'Xbox Controller' })[1]);
    const family = (group: HTMLElement) => within(group).getByRole('combobox', { name: 'Controller family' });
    await userEvent.selectOptions(family(shared[0]), 'Xbox One');
    await expect(family(shared[1])).toHaveValue('Xbox One');
    await userEvent.selectOptions(family(shared[0]), '');
    await emit('pad-press', 2);
    await waitFor(() => expect(shared[1]).toHaveClass('lit'));
    await expect(shared[0]).toHaveClass('lit');
    const first = within(panels()[0]).getAllByRole('group', { name: 'Xbox Controller' })[0];
    await dragPad(userEvent, first, () => panels()[1]);
    await waitFor(() => expect(within(panels()[1]).getAllByRole('group', { name: 'Xbox Controller' })).toHaveLength(3));
    await expect(within(panels()[0]).getAllByRole('group', { name: 'Xbox Controller' })).toHaveLength(1);
    await userEvent.keyboard('{Escape}');
    await expect(panels()).toHaveLength(0);
    await userEvent.click(toggle);
  },
};

export const DragControllers: Story = {
  parameters: backend({ state: household({ pads: [
    { id: 0, name: 'Shared', route: 'all', pointer: false },
    { id: 1, name: 'Spare', route: 'off', pointer: false },
  ] }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Controllers' }));
    const [left, right] = canvas.getAllByRole('region', { name: /controllers$/ });
    async function move(name: string, to: HTMLElement | string) {
      const source = within(left).getByRole('group', { name });
      await dragPad(userEvent, source, () => typeof to === 'string' ? canvas.getByText(to) : to);
    }
    await move('Spare', canvas.getByRole('button', { name: 'Done' }));
    await expect(within(left).getByText('Unassigned')).toBeVisible();
    await move('Spare', right);
    await expect(await within(right).findByRole('group', { name: 'Spare' })).toBeVisible();
    await move('Shared', right);
    await waitFor(() => expect(within(left).queryByRole('group', { name: 'Shared' })).toBeNull());
    await expect(within(right).getByRole('group', { name: 'Shared' })).toBeVisible();
  },
};

export const ManyControllers: Story = {
  parameters: backend({
    state: household({
      pads: [
        { id: 1, name: 'Xbox Wireless Controller', route: 'left', pointer: false },
        { id: 2, name: 'DualSense Wireless Controller', route: 'right', pointer: false },
        { id: 3, name: '8BitDo SN30 Pro', route: 'all', pointer: false },
        { id: 4, name: 'Nintendo Switch Pro Controller', route: 'off', pointer: false },
      ],
    }),
  }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'right pane controllers: DualSense Wireless Controller, 8BitDo SN30 Pro' }));
    await expect(canvas.getByText('Unassigned')).toBeVisible();
    await expect(canvas.getByRole('group', { name: 'Nintendo Switch Pro Controller' })).toBeVisible();
  },
};

export const ControllerAsMouse: Story = {
  parameters: backend({
    state: household({
      pads: [
        { id: 1, name: 'Xbox Wireless Controller', route: 'left', pointer: false },
        { id: 2, name: 'DualSense Wireless Controller', route: 'right', pointer: true },
      ],
    }),
  }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /left pane controllers/ }));
    const [left, right] = await canvas.findAllByRole('button', { name: 'Use as a mouse' });
    await expect(right).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(left!);
    await waitFor(() => expect(left).toHaveAttribute('aria-pressed', 'true'));
  },
};

export const OnePlayerInBothPanes: Story = { parameters: backend({ state: household({ left: pane(fox.id), right: pane(fox.id) }) }) };

export const PickingAPlayer: Story = {
  parameters: backend({ state: household({ people: [fox, frog, unicorn] }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /left pane player/ }));
    await expect(canvas.getByRole('dialog', { name: 'left pane player' })).toBeVisible();
  },
};

/** Every color picked while the player panel is open is saved, not just the first. */
export const PickingColorsInARow: Story = {
  parameters: backend({ state: household() }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /left pane player/ }));
    for (const color of ['#00aa00', '#0000ff']) {
      const picker = canvas.getByLabelText<HTMLInputElement>('Color');
      picker.value = color;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => expect(canvas.getByRole('button', { name: 'left pane player: Player 1' })).toHaveStyle({ color }));
    }
  },
};

export const LongAddresses: Story = {
  parameters: backend({
    state: household({
      left: pane(fox.id, { url: 'https://www.example.com/a/very/long/path/that/keeps/going/until/it/cannot/fit/in/the/address/bar?with=query' }),
      right: pane(frog.id, { url: 'https://kids.example.org/' }),
    }),
  }),
};

export const NarrowWindow: Story = {
  parameters: { ...backend({ state: household({ left: retro(fox.id, { playing: game('Concentration Room', null) }), right: pane(frog.id) }) }), windowWidth: 760 },
};

export const AddressError: Story = {
  parameters: backend({ state: household(), failures: { navigate: 'not an address: ht!tp://' } }),
  play: async ({ canvas, userEvent }) => {
    const address = await canvas.findByRole('textbox', { name: 'left pane address' });
    await userEvent.type(address, 'ht!tp://{Enter}');
    await expect(address).toHaveAttribute('title', 'not an address: ht!tp://');
  },
};

// --- Saving ---------------------------------------------------------------

export const PageAsksToSave: Story = {
  parameters: backend({ state: household({ left: pane(fox.id, { url: 'https://game.example/', offered: true, origin: 'https://game.example' }) }), pageTitle: 'Tiny Tank' }),
};

export const AllowingSaving: Story = {
  parameters: PageAsksToSave.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Not saving/ }));
    await expect(await canvas.findByRole('alertdialog')).toBeVisible();
  },
};

export const SavingCandyByDefault: Story = { parameters: backend({ state: household({ left: retro(fox.id) }) }) };

export const SavingVeggiesPicked: Story = {
  parameters: backend({ state: household({ left: retro(fox.id, { app: 'Math Garden', category: { own: 'veggies', inherited: 'candy' } }) }) }),
};

/** The 💾 chip's bar: the app's category, the household default and the category's limit. */
export const AppCategoryAndLimits: Story = {
  parameters: SavingCandyByDefault.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Saving/ }));
    await expect(canvas.getByRole('combobox', { name: 'This site’s category' })).toHaveDisplayValue('Default: 🍬 Candy');
  },
};

// --- Games: allowing, playing, time -----------------------------------------

const waiting: Backend = { state: household({ left: retro(fox.id, { request: 'Concentration Room' }) }) };

export const GameWaitingForAParent: Story = { parameters: backend(waiting) };

export const AllowingAGame: Story = {
  parameters: GameWaitingForAParent.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Wants/ }));
    await expect(canvas.getByRole('combobox', { name: 'Category' })).toHaveDisplayValue('Default: 🍬 Candy');
  },
};

export const PlayingCandyByDefault: Story = {
  parameters: backend({ state: household({ left: retro(fox.id, { playing: game('Concentration Room', null) }) }), played: { left: { title: 10, category: 22 } } }),
};

export const PlayingVeggiesNoLimit: Story = {
  parameters: backend({ state: household({ left: retro(fox.id, { playing: game('Number Munch', 'veggies') }) }) }),
};

/** Its own 20 minutes run out before candy's hour does. */
export const PlayingWithItsOwnLimit: Story = {
  parameters: backend({ state: household({ left: retro(fox.id, { playing: game('Concentration Room', null, 20 * 60_000) }) }), played: { left: { title: 15, category: 30 } } }),
};

export const UnderAMinuteLeft: Story = {
  parameters: backend({ state: household({ left: retro(fox.id, { playing: game('Concentration Room', null) }) }), played: { left: { title: 59, category: 59.5 } } }),
};

export const BothPanesPlaying: Story = {
  parameters: backend({
    state: household({ left: retro(fox.id, { playing: game('Concentration Room', null) }), right: retro(frog.id, { playing: game('Number Munch', 'veggies') }) }),
    played: { left: { title: 5, category: 45 } },
  }),
};

/** The ⏱ chip's bar: the game's category, its own limit and its category's, and stopping it. */
export const GameCategoryAndLimits: Story = {
  parameters: PlayingCandyByDefault.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /min left/ }));
    await expect(canvas.getByRole('combobox', { name: 'Category' })).toHaveDisplayValue('Default: 🍬 Candy');
  },
};

export const AnswerFails: Story = {
  parameters: backend({ ...waiting, failures: { allow_title: 'this pane’s page is not asking for anything' } }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Wants/ }));
    await userEvent.click(await canvas.findByRole('button', { name: /allow/ }));
    await expect(await canvas.findByText('this pane’s page is not asking for anything')).toBeVisible();
  },
};

// --- Updating the app ------------------------------------------------------

export const UpdateAvailable: Story = { parameters: backend({ state: household({ update: { version: '0.2.0', status: 'available' } }) }) };

export const UpdateDownloading: Story = {
  parameters: UpdateAvailable.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Update' }));
    await expect(await canvas.findByRole('button', { name: 'Updating…' })).toBeDisabled();
  },
};

export const UpdateReady: Story = { parameters: backend({ state: household({ update: { version: '0.2.0', status: 'ready' } }) }) };

export const UpdateFailed: Story = {
  parameters: backend({ state: household({ problems: [problem('BH-UPDATE', 'updating from 0.1.0 to 0.2.0: the installer did not finish')] }) }),
};

// --- What isn't working ----------------------------------------------------

const storeOpen = problem('BH-STORE-OPEN', 'database disk image is malformed');
const profileOpen = problem('BH-PROFILE-OPEN', 'Access is denied. (os error 5)', 'left');

/** The household store failed to open: nothing is kept, and the toolbar says to show a grown-up. */
export const NotSaving: Story = { parameters: backend({ state: household({ saving: false, problems: [storeOpen] }) }) };

/** A pane's own profile failed to open, so it is on a temporary one: the ring is dashed. */
export const TemporaryPlayer: Story = {
  parameters: backend({ state: household({ left: pane(fox.id, { temporary: true }), problems: [profileOpen] }) }),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'left pane player: Player 1, temporary' })).toBeVisible();
  },
};

export const ControllersOff: Story = {
  parameters: backend({ state: household({ pads: [], problems: [problem('BH-PADS', 'failed to initialize gilrs')] }) }),
  play: async ({ canvas }) => {
    await expect((await canvas.findAllByText('Controllers are off'))[0]).toBeVisible();
  },
};

/** The report a parent opens from the notice: each problem, where to search, and details to paste. */
export const ShowingAGrownUp: Story = {
  parameters: backend({ state: household({ saving: false, left: pane(fox.id, { temporary: true }), problems: [storeOpen, profileOpen] }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Show a grown-up/ }));
    await expect(canvas.getByRole('dialog', { name: 'What isn’t working' })).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: 'Details for BH-STORE-OPEN' })).toHaveValue(storeOpen.details);
    await userEvent.click(canvas.getAllByRole('button', { name: 'Copy details' })[0]);
    await expect(await canvas.findByRole('button', { name: 'Copied' })).toBeVisible();
  },
};

// --- A family --------------------------------------------------------------

const dana: PersonSummary = { ...fox, nickname: 'Dana', opens: 'phone' };
const family = [dana, { ...frog, opens: 'card' as const, hasHistory: true }, { ...unicorn, hasHistory: true }];
const joined = (over: Partial<ToolbarState> = {}) => household({ people: family, left: pane(null), right: pane(unicorn.id), family: { joined: true, step: 'none' }, ...over });

/** One pane asks who is playing; the other goes on. */
export const WhosPlaying: Story = { parameters: backend({ state: joined() }) };

export const WhosPlayingInFour: Story = { parameters: backend({ state: joined({ split: 'cols4', right: pane(null), third: pane(null), fourth: pane(null) }) }) };

/** A child with no lock is in with one press, and out again from their bar. */
export const ClickYourName: Story = {
  parameters: backend({ state: joined({ split: 'one' }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Mia' }));
    await userEvent.click(await canvas.findByRole('button', { name: /player: Mia/ }));
    // An adult names a child, on their phone.
    await expect(canvas.queryByRole('textbox', { name: 'Nickname' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Someone else is playing' }));
    await expect(await canvas.findByRole('heading', { name: 'Who’s playing?' })).toBeVisible();
  },
};

const history = (over: Partial<HistoryPage> = {}): HistoryPage => ({ visits, before: null, time: lastDays(7).time, timeZones: zones, here: false, ...over });
const openHistory: NonNullable<Story['play']> = async ({ canvas, userEvent }) => {
  await userEvent.click(await canvas.findByRole('button', { name: /player: Mia/ }));
  await userEvent.click(await canvas.findByRole('button', { name: 'Your history' }));
  await expect(await canvas.findByText(/The adults in your family can see this too\./)).toBeVisible();
};

/** A child looks at their own history, and is told who else can. */
export const YourHistory: Story = {
  parameters: backend({ state: joined(), history: [history({ visits: visits.slice(0, 3), before: 1 }), history({ visits: visits.slice(3), time: null })] }),
  play: async (context) => {
    await openHistory(context);
    await expect(await context.canvas.findByText('Sign-in page')).toBeVisible();
    await context.userEvent.click(context.canvas.getByRole('button', { name: 'Show more' }));
    await expect(await context.canvas.findByText('Subway Surfers')).toBeVisible();
    await expect(context.canvas.queryByRole('button', { name: 'Show more' })).toBeNull();
  },
};

export const YourHistoryOffline: Story = {
  parameters: backend({ state: joined(), history: [history({ here: true })] }),
  play: async (context) => {
    await openHistory(context);
    await expect(await context.canvas.findByText(/only what you did on this computer shows/)).toBeVisible();
  },
};

/** An adult has none. */
export const AnAdultHasNoHistory: Story = {
  parameters: backend({ state: joined({ right: pane(dana.id) }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /player: Dana/ }));
    await expect(canvas.queryByRole('button', { name: 'Your history' })).toBeNull();
  },
};

export const OpenAnAdult: Story = {
  parameters: backend({ state: joined() }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Dana/ }));
    await expect(await canvas.findByRole('heading', { name: 'Open Dana’s profile' })).toBeVisible();
    await expect(canvas.getByRole('img', { name: 'QR code' })).toBeVisible();
  },
};

export const AnAdultSaidNo: Story = {
  parameters: backend({ state: joined({ left: pane(null, { opening: { person: dana.id, url: null, error: 'Can’t reach Bounce House. Check the internet, then try again.' } }) }) }),
};

/** Where there is no camera, as in a story's test. */
export const NoCamera: Story = {
  parameters: backend({ state: joined() }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Sam/ }));
    await expect(await canvas.findByRole('heading', { name: 'Hold up Sam’s card' })).toBeVisible();
  },
};

export const AskForAPerson: Story = {
  parameters: backend({ state: joined() }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '+ Add new profile' }));
    await userEvent.click(canvas.getByRole('button', { name: /A child/ }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'Name' }), 'Leo');
    await userEvent.click(canvas.getByRole('button', { name: 'Ask' }));
    await expect(await canvas.findByText('Leo’s profile shows up here once one of them says yes.')).toBeVisible();
  },
};

const twoPeople: Backend['match'] = {
  you: null,
  name: '',
  isAdmin: true,
  people: [],
  profiles: [
    { ...fox, playedMs: Date.now(), saves: 3, sites: [] },
    { ...frog, nickname: 'Player 2', playedMs: Date.now(), saves: 0, sites: [['poki.com', 130 * 60_000]] },
  ],
  message: null,
};
const finished = fn();

/** From the title bar's button to "Who's playing?", as an adult would. */
export const SetUpAFamily: Story = {
  parameters: backend({ state: household(), match: twoPeople, finished }),
  play: async ({ canvas, userEvent }) => {
    finished.mockClear();
    await userEvent.click(await canvas.findByRole('button', { name: 'Set up family' }));
    await expect(await canvas.findByRole('img', { name: 'QR code' })).toBeVisible();
    // The phone scanned it.
    await emit('state', household({ family: { joined: false, step: 'digits' } }));
    await userEvent.type(await canvas.findByRole('textbox', { name: 'First digit' }), '4');
    await userEvent.type(canvas.getByRole('textbox', { name: 'Second digit' }), '7');
    // The server doesn't know what the adult is called, so they are asked.
    await userEvent.click(await canvas.findByRole('button', { name: /finish$/ }));
    await expect(canvas.getByText('Type a name.')).toBeVisible();
    await userEvent.type(canvas.getByRole('textbox', { name: 'Adult’s name' }), 'Dana');
    await userEvent.click(canvas.getByRole('button', { name: 'Change how Dana looks' }));
    await userEvent.click(canvas.getByRole('button', { name: '🐻' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Purple' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Change how Dana looks' }));
    for (const name of ['Leo', 'Mia']) {
      await userEvent.type(canvas.getByRole('textbox', { name: 'New child’s name' }), name);
      await userEvent.click(canvas.getByRole('button', { name: 'Add child' }));
    }
    await userEvent.click(canvas.getByRole('button', { name: 'Don’t add Leo' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Invite another adult' }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'New adult’s name' }), 'Alex');
    await userEvent.type(canvas.getByRole('textbox', { name: 'New adult’s email' }), 'alex@example.com');
    await userEvent.click(canvas.getByRole('button', { name: 'Invite' }));
    await userEvent.click(canvas.getByRole('button', { name: /Player 2/ }));
    await userEvent.click(within(canvas.getByRole('group', { name: 'Mia’s profile' })).getByRole('button', { name: 'Put Player 2 here' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Finish' }));
    // The child takes the look of the profile they were given.
    await waitFor(() => expect(finished).toHaveBeenCalledWith({
      you: { name: 'Dana', avatar: '🐻', color: '#a24bd6' },
      children: [{ name: 'Mia', avatar: frog.avatar, color: frog.color }],
      changed: [],
      invitations: [{ name: 'Alex', email: 'alex@example.com', makesAdmin: false }],
      keep: [[fox.id, 'you'], [frog.id, { new: 0 }]],
    }));
    await expect((await canvas.findAllByRole('heading', { name: 'Who’s playing?' }))[0]).toBeVisible();
  },
};

/** An adult who isn't an admin adds nobody, and nobody's profile starts as theirs. */
export const JoinWithoutAdmin: Story = {
  parameters: backend({
    state: household({
      family: { joined: false, step: 'match', ...twoPeople, you: 7, name: 'Alex', isAdmin: false, people: [{ id: 7, name: 'Alex', avatar: '🐻', color: '#8a5a2b', isChild: false }, { id: 8, name: 'Mia', avatar: '🦄', color: '#9b51e0', isChild: true }], message: 'Your family changed. Match the profiles again.' },
    }),
  }),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Delete 2 profiles and finish' })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'New child’s name' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Invite another adult' })).toBeNull();
  },
};

export const WrongNumber: Story = { parameters: backend({ state: household({ family: { joined: false, step: 'failed', why: 'wrong', message: '' } }) }) };
export const JoiningOffline: Story = { parameters: backend({ state: household({ family: { joined: false, step: 'failed', why: 'offline', message: '' } }) }) };
export const JoiningFailedHere: Story = { parameters: backend({ state: household({ family: { joined: false, step: 'failed', why: 'refused', message: 'Something went wrong on this computer. Try again. If your phone lists this computer in your family, remove it there first.' } }) }) };
export const AlmostThere: Story = { parameters: backend({ state: household({ family: { joined: false, step: 'finishing', waiting: true } }) }) };
export const InvitationNotSent: Story = { parameters: backend({ state: household({ family: { joined: true, step: 'notInvited', names: ['Alex'] } }) }) };
export const LeftTheFamily: Story = { parameters: backend({ state: household({ family: { joined: false, step: 'left' } }) }) };

const poki = 'https://poki.com/en/g/tetris';
const playing = (starred: boolean | null) => {
  const state = joined();
  return { ...state, right: { ...state.right, url: poki, starred } };
};

/** A child in Adventure stars the page they are on. */
export const StarAPage: Story = {
  parameters: backend({ state: playing(false) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Star this page' }));
    await expect(await canvas.findByRole('button', { name: 'Take away the star' })).toHaveAttribute('aria-pressed', 'true');
  },
};

export const StarWithoutTheInternet: Story = {
  parameters: backend({ state: playing(false), failures: { star_page: 'Can’t reach Bounce House. Check the internet and try again.' } }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Star this page' }));
    await expect(await canvas.findByTitle(/Can’t reach Bounce House/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Star this page' })).toBeEnabled();
  },
};

/** In Playroom there is no star, as it would open nothing. The way back to the start page is there in both. */
export const NoStarInPlayroom: Story = {
  parameters: backend({ state: playing(null) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByTitle('Pick something else'));
    await expect(canvas.queryByRole('button', { name: /star/i })).toBeNull();
  },
};

const was = (n: number, over: Partial<HistoryBlocked>): HistoryBlocked =>
  ({ blockedId: n, deviceId: 1, blockedMs: Date.now() - n * 60_000, site: 'roblox.com', url: 'https://www.roblox.com/home', reason: 2, times: 1, activity: null, ...over });

/** A child sees what was blocked for them, as an adult does. */
export const WhatWasBlocked: Story = {
  parameters: backend({
    state: joined(),
    history: [history({ visits: [] })],
    blocked: [was(1, { reason: 1, site: 'google.com', url: 'https://accounts.google.com/', activity: 'Poki', times: 3 }), was(2, {}), was(3, { reason: 3, site: 'casino.example', url: 'https://casino.example/' })],
  }),
  play: async (context) => {
    await openHistory(context);
    await context.userEvent.click(await context.canvas.findByRole('button', { name: 'What was blocked' }));
    await expect(await context.canvas.findByRole('region', { name: 'By Kid safe' })).toHaveTextContent('casino.example');
    await expect(context.canvas.getByRole('region', { name: 'By your family' })).toHaveTextContent('from Poki · 3 times');
  },
};
