// The controller check every pane opens on (app/padtest.html), drawn from
// fixtures in place of the pane's Gamepad API.
import type { Meta, StoryObj } from '@storybook/react-vite';
import padCss from '../src/padtest.css?inline';
import { padHtml, type PadView } from '../src/padview';

function ControllerCheck({ pads, log }: { pads: PadView[]; log: string[] }) {
  return <main id="padtest" dangerouslySetInnerHTML={{ __html: padHtml(pads, log) }} />;
}

const buttons = (pressed: number[]) => Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 }));

const meta = {
  title: 'Controller check',
  component: ControllerCheck,
  parameters: { pageCss: padCss, layout: 'fullscreen' },
  args: { pads: [], log: [] },
} satisfies Meta<typeof ControllerCheck>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoController: Story = {};

export const LiveXbox360: Story = {
  args: { pads: [{ index: 0, id: 'Xbox 360', axes: [0.9, -0.7, 0, 0], buttons: buttons([0, 5, 7, 12]) }] },
};

export const DiagonalPress: Story = {
  args: { pads: [{ index: 0, id: 'Xbox Series', axes: [0, 0, 0, 0], buttons: buttons([12, 14]) }] },
};

export const TwoControllers: Story = {
  args: {
    pads: [
      { index: 0, id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', axes: [0.6, -0.4, 0, 0], buttons: buttons([0, 12]) },
      { index: 1, id: 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)', axes: [0, 0, -1, 1], buttons: buttons([]) },
    ],
    log: ['4:02:11 PM  connected #1  DualSense Wireless Controller', '4:01:58 PM  connected #0  Xbox Wireless Controller'],
  },
};
