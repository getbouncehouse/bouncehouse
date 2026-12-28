// The toolbar in each of its notable states, against a stand-in backend
// (backend.ts): what a parent sees and answers. Stories that open a prompt
// click through to it, as a parent would.
import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { Toolbar } from '../src/Toolbar';
import toolbarCss from '../src/toolbar.css?inline';
import { mockBackend, type Backend } from './backend';
import { pagesCss } from './pages';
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
  parameters: { pageCss: toolbarCss + pagesCss },
  loaders: [({ parameters }) => mockBackend(parameters.backend as Backend)],
} satisfies Meta<typeof Toolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

const backend = (b: Backend) => ({ backend: b });

// --- Panes, players and controllers ---------------------------------------

export const TwoPlayers: Story = { parameters: backend({ state: household() }) };

export const NoController: Story = { parameters: backend({ state: household({ pads: [] }) }) };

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
    await expect(within(canvas.getByRole('group', { name: 'Nintendo Switch Pro Controller' })).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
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

export const OnePlayerInBothPanes: Story = { parameters: backend({ state: household({ left: pane('fox'), right: pane('fox') }) }) };

export const PickingAPlayer: Story = {
  parameters: backend({ state: household({ profiles: [fox, frog, unicorn] }) }),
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
      left: pane('fox', { url: 'https://www.example.com/a/very/long/path/that/keeps/going/until/it/cannot/fit/in/the/address/bar?with=query' }),
      right: pane('frog', { url: 'https://kids.example.org/' }),
    }),
  }),
};

export const NarrowWindow: Story = {
  parameters: { ...backend({ state: household({ left: retro('fox', { playing: game('Concentration Room', null) }), right: pane('frog') }) }), windowWidth: 760 },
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
  parameters: backend({ state: household({ left: pane('fox', { url: 'https://game.example/', offered: true, origin: 'https://game.example' }) }), pageTitle: 'Tiny Tank' }),
};

export const AllowingSaving: Story = {
  parameters: PageAsksToSave.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Not saving/ }));
    await expect(await canvas.findByRole('alertdialog')).toBeVisible();
  },
};

export const SavingCandyByDefault: Story = { parameters: backend({ state: household({ left: retro('fox') }) }) };

export const SavingVeggiesPicked: Story = {
  parameters: backend({ state: household({ left: retro('fox', { app: 'Math Garden', category: { own: 'veggies', inherited: 'candy' } }) }) }),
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

const waiting: Backend = { state: household({ left: retro('fox', { request: 'Concentration Room' }) }) };

export const GameWaitingForAParent: Story = { parameters: backend(waiting) };

export const AllowingAGame: Story = {
  parameters: GameWaitingForAParent.parameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Wants/ }));
    await expect(canvas.getByRole('combobox', { name: 'Category' })).toHaveDisplayValue('Default: 🍬 Candy');
  },
};

export const PlayingCandyByDefault: Story = {
  parameters: backend({ state: household({ left: retro('fox', { playing: game('Concentration Room', null) }) }), played: { left: { title: 10, category: 22 } } }),
};

export const PlayingVeggiesNoLimit: Story = {
  parameters: backend({ state: household({ left: retro('fox', { playing: game('Number Munch', 'veggies') }) }) }),
};

/** Its own 20 minutes run out before candy's hour does. */
export const PlayingWithItsOwnLimit: Story = {
  parameters: backend({ state: household({ left: retro('fox', { playing: game('Concentration Room', null, 20 * 60_000) }) }), played: { left: { title: 15, category: 30 } } }),
};

export const UnderAMinuteLeft: Story = {
  parameters: backend({ state: household({ left: retro('fox', { playing: game('Concentration Room', null) }) }), played: { left: { title: 59, category: 59.5 } } }),
};

export const BothPanesPlaying: Story = {
  parameters: backend({
    state: household({ left: retro('fox', { playing: game('Concentration Room', null) }), right: retro('frog', { playing: game('Number Munch', 'veggies') }) }),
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
  parameters: backend({ state: household({ left: pane('fox', { temporary: true }), problems: [profileOpen] }) }),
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
  parameters: backend({ state: household({ saving: false, left: pane('fox', { temporary: true }), problems: [storeOpen, profileOpen] }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Show a grown-up/ }));
    await expect(canvas.getByRole('dialog', { name: 'What isn’t working' })).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: 'Details for BH-STORE-OPEN' })).toHaveValue(storeOpen.details);
    await userEvent.click(canvas.getAllByRole('button', { name: 'Copy details' })[0]);
    await expect(await canvas.findByRole('button', { name: 'Copied' })).toBeVisible();
  },
};
