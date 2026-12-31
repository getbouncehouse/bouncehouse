// How the window is split: the button in the title bar, and the panel it opens
// over the panes. In the app the panel is a webview of its own; here it is
// placed where the app puts it.
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { closeScreens, getState, onState, setSplit, type SplitName, type ToolbarState } from '../src/api';
import { ScreensPanel } from '../src/Screens';
import screensCss from '../src/screens.css?inline';
import type { Platform } from '../src/Titlebar';
import { Toolbar } from '../src/Toolbar';
import toolbarCss from '../src/toolbar.css?inline';
import { mockBackend } from './backend';
import { dragPad } from './dragPad';
import { pagesCss } from './pages';
import { fox, frog, game, household, pane, retro, robot, unicorn } from './fixtures';

const close = (refocus: boolean) => void closeScreens(refocus);

function AppWindow({ platform, width = '100%' }: { platform: Platform; split: SplitName; over?: Partial<ToolbarState>; width?: number | string }) {
  const [state, setState] = useState<ToolbarState | null>(null);
  useEffect(() => {
    const unlisten = onState(setState);
    void getState().then(setState);
    return () => void unlisten.then((f) => f());
  }, []);
  return (
    <div style={{ position: 'relative', width, height: '100vh' }}>
      <Toolbar platform={platform} />
      {platform === 'mac' && (
        <span aria-hidden="true" style={{ position: 'absolute', left: 12, top: 10, display: 'flex', gap: 8 }}>
          {['#ff5f57', '#febc2e', '#28c840'].map((color) => (
            <i key={color} style={{ width: 12, height: 12, borderRadius: '50%', background: color }} />
          ))}
        </span>
      )}
      {state?.screens && (
        <div style={{ position: 'absolute', top: 38, right: 6, width: 580, height: 304 }}>
          <ScreensPanel split={state.split} onPick={(split) => void setSplit(split)} onClose={close} />
        </div>
      )}
    </div>
  );
}

const meta = {
  title: 'Screens',
  component: AppWindow,
  parameters: { pageCss: toolbarCss + screensCss + pagesCss },
  loaders: [
    ({ args }) =>
      mockBackend({
        state: household({
          split: args.split,
          people: [fox, frog, unicorn, robot],
          pads: [
            { id: 1, name: 'Xbox Wireless Controller', route: 'left', pointer: false },
            { id: 2, name: 'DualSense Wireless Controller', route: 'right', pointer: false },
            { id: 3, name: '8BitDo SN30 Pro', route: 'third', pointer: false },
            { id: 4, name: 'Nintendo Switch Pro Controller', route: 'fourth', pointer: false },
          ],
          ...args.over,
        }),
      }),
  ],
  args: { platform: 'mac', split: 'cols2' },
} satisfies Meta<typeof AppWindow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SideBySide: Story = {};

export const Picking: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '2 screens' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Side by side' })).toHaveFocus());
  },
};

export const PickingOnWindows: Story = { args: { platform: 'windows' }, play: Picking.play };

/** With one screen every controller plays there: each is on or off. */
export const OneScreen: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '2 screens' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'One screen' }));
    await expect(await canvas.findByRole('button', { name: '1 screen' })).toBeVisible();
    await expect(canvas.queryByRole('dialog')).toBeNull();
    await expect(canvas.getAllByRole('textbox')).toHaveLength(1);
    await userEvent.click(canvas.getByRole('button', { name: /pane controllers/ }));
    await expect(canvas.queryByText('Unassigned')).toBeNull();
    await expect(canvas.getAllByRole('button', { name: 'Use as a mouse' })).toHaveLength(4);
  },
};

/** Turned off and on again with one screen, a controller plays in one pane, not all, when there are two. */
export const OffAndOnWithOneScreen: Story = {
  args: { split: 'one' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /pane controllers/ }));
    const pad = () => canvas.getByRole('group', { name: 'DualSense Wireless Controller' });
    await dragPad(userEvent, pad(), () => canvas.getByText('Unassign'));
    await expect(await canvas.findByText('Unassigned')).toBeVisible();
    await dragPad(userEvent, pad(), () => canvas.getByRole('region', { name: /controllers$/ }));
    await waitFor(() => expect(canvas.queryByText('Unassigned')).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: '1 screen' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Side by side' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: /left pane controllers:.*DualSense/ })).toBeVisible());
    await expect(canvas.queryByRole('button', { name: /right pane controllers:.*DualSense/ })).toBeNull();
  },
};

/** The bottom pane doesn't touch the top of the window, so its bar is along its bottom. */
export const Stacked: Story = {
  args: { split: 'rows2', platform: 'windows' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('textbox', { name: 'bottom pane address' })).toBeVisible();
  },
};

/** From two screens to four: each controller goes to its own. */
export const Four: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '2 screens' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Two by two' }));
    await expect(await canvas.findByRole('button', { name: 'screen 4 controllers: Nintendo Switch Pro Controller' })).toBeVisible();
    await expect(canvas.getAllByRole('textbox')).toHaveLength(4);
  },
};

export const FourStripsOnWindows: Story = {
  args: { platform: 'windows', split: 'cols4', over: { left: retro(fox.id, { playing: game('Concentration Room', null) }) } },
};

/** As narrow as the window goes. */
export const FourInANarrowWindow: Story = { args: { split: 'grid', width: 640, over: { third: retro(unicorn.id, { playing: game('Concentration Room', null) }) } } };

/** The narrowest a pane gets: a page that asks for a parent still shows. */
export const FourStripsInANarrowWindow: Story = {
  args: {
    split: 'cols4',
    width: 640,
    over: { left: retro(fox.id, { playing: game('Concentration Room', null) }), right: retro(frog.id, { request: 'Tiny Tank' }) },
  },
};

/** The small panes at the right: one touches the top, the other doesn't. */
export const ThreeWithABigOne: Story = { args: { split: 'big-left', over: { third: pane(unicorn.id, { url: 'https://game.example/', offered: true, origin: 'https://game.example' }) } } };

/** Opened from a bar along the bottom, the players go above it. */
export const PickingAPlayerAtTheBottom: Story = {
  args: { split: 'grid' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'screen 3 player: Mia' }));
    await expect(canvas.getByRole('dialog', { name: 'screen 3 player' })).toBeVisible();
  },
};

/** A pane the split closes closes what its bar had open: back at four screens, screen 3's players are shut. */
export const ClosingAPaneWithItsPlayersOpen: Story = {
  args: { split: 'grid' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'screen 3 player: Mia' }));
    await expect(canvas.getByRole('dialog', { name: 'screen 3 player' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: '4 screens' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Side by side' }));
    await userEvent.click(await canvas.findByRole('button', { name: '2 screens' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Two by two' }));
    await expect(await canvas.findByRole('button', { name: 'screen 3 player: Mia' })).toBeVisible();
    await expect(canvas.queryByRole('dialog', { name: 'screen 3 player' })).toBeNull();
  },
};

/** A question asked in the bar of the pane it is about. */
export const AQuestionAtTheBottom: Story = {
  args: { split: 'grid', over: { fourth: retro(robot.id, { request: 'Concentration Room' }) } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Wants/ }));
    await expect(within(canvas.getByRole('region', { name: 'Screen 4' })).getByRole('alertdialog')).toBeVisible();
  },
};

/** Which screen each of four controllers plays on. */
export const FourControllers: Story = {
  args: { split: 'grid' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /screen 2 controllers/ }));
    const pad = canvas.getByRole('group', { name: '8BitDo SN30 Pro' });
    await dragPad(userEvent, pad, () => canvas.getByText('All screens'));
    await waitFor(() => expect(canvas.getAllByRole('group', { name: '8BitDo SN30 Pro' })).toHaveLength(4));
  },
};
