// Drafts of how a family is set up and kept in sync, step by step, for
// docs/specs/family-data.md -> "Profiles and devices". Nothing here is built:
// the screens are drawn, and no story calls a server.
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Sequence, sequenceCss } from './flows/Sequence';
import {
  AddChild, Card, Computer, Confirm, Family, Message, NameYourself, Note, Phone, Playing, Remove, ScanToJoin, ScanToOpen, SignIn, WhosPlaying,
  type Person,
} from './flows/screens';

const meta = {
  title: 'Family (draft)',
  component: Sequence,
  parameters: { pageCss: sequenceCss },
} satisfies Meta<typeof Sequence>;

export default meta;
type Story = StoryObj<typeof meta>;

// The example family: Dana is the parent of Mia and Sam.
const player1: Person = { name: 'Player 1', avatar: '🦊', color: '#e2552d', adult: true };
const player2: Person = { name: 'Player 2', avatar: '🐸', color: '#2d7be2', adult: true };
const dana: Person = { ...player1, name: 'Dana' };
const mia: Person = { name: 'Mia', avatar: '🦄', color: '#9b51e0' };
const sam: Person = { name: 'Sam', avatar: '🤖', color: '#2c9a4b', card: true };
const family = [dana, mia, sam];

const PC = 'Living room PC';
const LAPTOP = 'Kitchen laptop';
const DANAS = 'Dana’s phone';

/** The step's phone and computer show one code. */
const sameCode = (step: string, code: string): Story['play'] => async ({ canvas }) => {
  await expect(within(canvas.getByRole('listitem', { name: step })).getAllByText(code)).toHaveLength(2);
};

// --- Sign-up ---------------------------------------------------------------

export const SetUpAFamily: Story = {
  args: {
    title: 'Set up a family',
    intro: 'Dana is a parent. Mia and Sam have been playing on the living room PC, which has no account.',
    steps: [
      {
        title: 'Before',
        text: 'An ordinary browser with two players. Nothing has been sent anywhere. The title bar offers “Set up family”.',
        screens: <Computer name={PC} button="Set up family"><Playing person={player1} /><Playing person={player2} /></Computer>,
      },
      {
        title: 'Show a code',
        text: 'Dana presses it. The computer makes a random token, keeps it in its keychain, and puts the token’s hash in the QR code.',
        screens: <Computer name={PC}><ScanToJoin code="482 913" /></Computer>,
        sent: [
          ['Computer', 'Server', 'the token’s hash and “Living room PC”'],
          ['Server', 'Computer', 'the short code, 482 913'],
          ['Computer', 'Server', 'the token, every 2 seconds: “approved yet?”'],
        ],
        stored: [['Postgres', '+ pairing, for 10 minutes']],
      },
      {
        title: 'Sign in',
        text: 'Dana scans it with their phone’s camera, which opens bouncehou.se. A phone that is already signed in skips this.',
        screens: <Phone name={DANAS}><SignIn computer={PC} /></Phone>,
        stored: [['Postgres', '+ user and session, by pgstencil']],
      },
      {
        title: 'Approve',
        text: 'The same code on both screens says this is the computer in front of Dana, not one from a link someone sent.',
        screens: (
          <>
            <Phone name={DANAS}>
              <Confirm title="Start your family with this computer?" code="482 913" yes="Yes, add it" no="No, it’s different">{PC}</Confirm>
            </Phone>
            <Computer name={PC}><ScanToJoin code="482 913" /></Computer>
          </>
        ),
        sent: [['Phone', 'Server', 'approve, with Dana’s sign-in']],
        stored: [['Postgres', '+ family 1, + adult 1 (Dana)\npairing.family_id = 1']],
      },
      {
        title: 'The computer joins',
        text: 'It sends its players, who all become adults’ profiles, since an adult may have signed in to something in any of them. The first becomes Dana’s. Every pane goes to “Who’s playing?”.',
        screens: (
          <>
            <Phone name={DANAS}><NameYourself computer={PC} value="Dana" others={[player2]} /></Phone>
            <Computer name={PC}><WhosPlaying people={[player1, player2]} half /><WhosPlaying people={[player1, player2]} half /></Computer>
          </>
        ),
        sent: [
          ['Computer', 'Server', 'the token, its two profiles, its OS and version'],
          ['Server', 'Computer', 'family 1, device 1, profiles 1 and 2'],
        ],
        stored: [
          ['Family', '+ device 1, + profile 1 (adult_id 1), + profile 2'],
          ['Computer', 'this_device joined; profiles renumbered; panes cleared'],
        ],
      },
      {
        title: 'Add the children',
        text: 'Each gets a new profile, an avatar and a color. Dana lets Mia click their name, and gives Sam a card.',
        screens: (
          <>
            <Phone name={DANAS}><AddChild name="Mia" how="click" /></Phone>
            <Phone name={DANAS}><Card person={sam} /></Phone>
          </>
        ),
        sent: [['Phone', 'Server', 'a name, and click or card, for each child']],
        stored: [['Family', '+ profile 3 (Mia), + profile 4 (Sam, with a card_code)']],
      },
      {
        title: 'Everyone is on the computer',
        text: 'They appear at its next sync, within a minute. Dana removed the leftover Player 2.',
        screens: (
          <>
            <Phone name={DANAS}><Family people={family} computers={[[PC, 'Synced just now']]} you="Dana" /></Phone>
            <Computer name={PC}><WhosPlaying people={family} half /><WhosPlaying people={family} half /></Computer>
          </>
        ),
        sent: [['Server', 'Computer', 'every profile']],
        stored: [['Computer', '+ profiles 3 and 4, − profile 2 and its browsing data']],
      },
      {
        title: 'Play',
        text: 'Mia clicks their name in one pane. Sam holds a card up to the camera in the other.',
        screens: <Computer name={PC}><Playing person={mia} /><Playing person={sam} /></Computer>,
        stored: [['Computer', 'pane 1 = profile 3, pane 2 = profile 4']],
      },
    ],
  },
  play: sameCode('Approve', '482 913'),
};

export const JoinAnotherComputer: Story = {
  args: {
    title: 'Join another computer',
    intro: 'Dana’s family has the living room PC. Now the kitchen laptop, where someone has already been playing.',
    steps: [
      {
        title: 'Show a code',
        text: 'The same button and the same screen: the laptop cannot know yet whether a family exists.',
        screens: <Computer name={LAPTOP} screens={1}><ScanToJoin code="155 207" /></Computer>,
        sent: [['Laptop', 'Server', 'the token’s hash and “Kitchen laptop”']],
        stored: [['Postgres', '+ pairing']],
      },
      {
        title: 'Approve',
        text: 'Dana’s phone is still signed in, so scanning goes straight to the question. An adult is in one family, so there is none to choose.',
        screens: (
          <>
            <Phone name={DANAS}><Confirm title="Add this computer to your family?" code="155 207" yes="Yes, add it" no="No, it’s different">{LAPTOP}</Confirm></Phone>
            <Computer name={LAPTOP} screens={1}><ScanToJoin code="155 207" /></Computer>
          </>
        ),
        sent: [['Phone', 'Server', 'approve']],
        stored: [['Postgres', 'pairing.family_id = 1']],
      },
      {
        title: 'The laptop joins',
        text: 'It gets the whole family. Its own Player 1 joins too, as an adult’s profile that is nobody’s sign-in, so nothing on it is lost.',
        screens: <Computer name={LAPTOP} screens={1}><WhosPlaying people={[...family, player1]} /></Computer>,
        sent: [
          ['Laptop', 'Server', 'the token, its one profile, its OS and version'],
          ['Server', 'Laptop', 'family 1, device 2, and every profile'],
        ],
        stored: [
          ['Family', '+ device 2, + profile 5 (Player 1)'],
          ['Laptop', 'its profile 1 becomes 5; + profiles 1, 3 and 4'],
        ],
      },
    ],
  },
  play: sameCode('Approve', '155 207'),
};

export const WhenJoiningGoesWrong: Story = {
  args: {
    title: 'When joining goes wrong',
    intro: 'Each is a case of its own. None changes a player or loses a save.',
    numbered: false,
    steps: [
      {
        title: 'Nobody approves in 10 minutes',
        text: 'The pairing is gone. A new code needs a press, so a computer left on this screen stops asking the server.',
        screens: (
          <>
            <Computer name={PC}><Message title="That code ran out" action="Show a new code">Codes work for 10 minutes.</Message></Computer>
            <Phone name={DANAS}><Note title="That code ran out">Press “Show a new code” on the computer, then scan it.</Note></Phone>
          </>
        ),
      },
      {
        title: 'The codes are different',
        text: 'Dana was sent a link to someone else’s computer. Saying so deletes the pairing.',
        screens: <Phone name={DANAS}><Note title="Not added">That was a different computer. Scan the code on the screen in front of you.</Note></Phone>,
        stored: [['Postgres', '− pairing']],
      },
      {
        title: 'The computer is offline',
        text: 'There is nothing to scan without the server. Playing goes on as before.',
        screens: <Computer name={PC}><Message title="Can’t reach Bounce House" action="Try again">Setting up a family needs the internet.</Message></Computer>,
      },
      {
        title: 'The answer is lost',
        text: 'The computer was approved but went offline before it heard. It asks again with the same token, and the same device and profiles come back: no second copy is made.',
        screens: <Computer name={PC}><Message title="Almost there">Approved. Waiting for the internet to finish.</Message></Computer>,
        stored: [['Family', 'nothing new: token_hash and player_key are unique']],
      },
    ],
  },
};

export const OpenAnAdultsProfile: Story = {
  args: {
    title: 'Open an adult’s profile',
    intro: 'Dana’s profile may be signed in to email, so on a family’s computer it opens only with a phone.',
    steps: [
      {
        title: 'Pick it',
        text: 'Adults’ profiles have a lock. Anyone can press one.',
        screens: <Computer name={PC} screens={1}><WhosPlaying people={family} /></Computer>,
      },
      {
        title: 'Approve',
        text: 'Dana scans, and the phone says which profile and which computer.',
        screens: (
          <>
            <Phone name={DANAS}><Confirm title="Open Dana’s profile?" code="730 064" yes="Open it" no="No">On {PC}.</Confirm></Phone>
            <Computer name={PC} screens={1}><ScanToOpen person={dana} code="730 064" /></Computer>
          </>
        ),
        sent: [
          ['Computer', 'Server', 'open profile 1'],
          ['Phone', 'Server', 'approve'],
          ['Server', 'Computer', 'open it, once'],
        ],
        stored: [['Family', 'nothing: a request lasts 10 minutes and is not kept']],
      },
      {
        title: 'It opens in that pane',
        text: 'Until the pane changes player or Bounce House closes. Then it is locked again.',
        screens: <Computer name={PC} screens={1}><Playing person={dana} /></Computer>,
      },
    ],
  },
  play: sameCode('Approve', '730 064'),
};

// --- Sync ------------------------------------------------------------------

const dragon: Person = { ...mia, avatar: '🐲', color: '#2c9a4b' };
const owl: Person = { ...mia, avatar: '🦉', color: '#d18b00' };
const only = (person: Person) => <Playing person={person} />;

export const SyncAnAvatar: Story = {
  args: {
    title: 'Sync a new avatar',
    intro: 'Both computers are online. A computer syncs at start, after a change, and every minute.',
    steps: [
      {
        title: 'Mia picks a dragon',
        text: 'It changes on the laptop at once, and is sent right after.',
        screens: <><Computer name={LAPTOP} screens={1}>{only(dragon)}</Computer><Computer name={PC} screens={1}>{only(mia)}</Computer></>,
        sent: [
          ['Laptop', 'Server', 'each avatar and color, with its last_changed_ms'],
          ['Server', 'Laptop', 'every profile, and the laptop’s name'],
        ],
        stored: [['Laptop', 'profile 3: 🐲, last_changed_ms'], ['Family', 'profile 3: the same, as it is later']],
      },
      {
        title: 'The living room PC catches up',
        text: 'At its next sync, within a minute. A page that shows Mia’s avatar loads again.',
        screens: <Computer name={PC} screens={1}>{only(dragon)}</Computer>,
        sent: [['Computer', 'Server', 'its own, older avatar for Mia'], ['Server', 'Computer', 'every profile, with the dragon']],
        stored: [['Computer', 'profile 3: 🐲']],
      },
    ],
  },
};

export const SyncAfterBeingOffline: Story = {
  args: {
    title: 'Sync after both were offline',
    intro: 'Mia changes avatar on two computers with no internet. The later change wins, whichever computer is back first. What an adult changed comes from the server.',
    steps: [
      {
        title: 'Two changes, no internet',
        text: 'A dragon on the laptop at 4:02, then an owl on the PC at 4:05. At 4:10, on their phone, Dana renames Mia to Mimi.',
        screens: <><Computer name={`${LAPTOP}, 4:02`} screens={1}>{only(dragon)}</Computer><Computer name={`${PC}, 4:05`} screens={1}>{only(owl)}</Computer></>,
        stored: [['Laptop', '🐲 at 4:02'], ['Computer', '🦉 at 4:05'], ['Family', '🦄 from before; nickname Mimi']],
      },
      {
        title: 'The PC is back first',
        text: 'The owl is later than the unicorn the server has, so it wins. The PC gets the new name.',
        screens: <Computer name={PC} screens={1}>{only({ ...owl, name: 'Mimi' })}</Computer>,
        sent: [['Computer', 'Server', '🦉 at 4:05'], ['Server', 'Computer', '🦉, Mimi']],
        stored: [['Family', '🦉 at 4:05']],
      },
      {
        title: 'Then the laptop',
        text: 'It arrives last, but its dragon is from 4:02, so the owl stays and replaces it.',
        screens: <Computer name={LAPTOP} screens={1}>{only({ ...owl, name: 'Mimi' })}</Computer>,
        sent: [['Laptop', 'Server', '🐲 at 4:02'], ['Server', 'Laptop', '🦉, Mimi']],
        stored: [['Laptop', '🦉 at 4:05']],
      },
    ],
  },
  play: async ({ canvas }) => {
    for (const name of ['The PC is back first', 'Then the laptop']) {
      const step = within(canvas.getByRole('listitem', { name }));
      await expect(step.getByText('Mimi')).toBeVisible();
      await expect(step.getByText('🦉')).toBeVisible();
    }
  },
};

export const RemoveAChild: Story = {
  args: {
    title: 'Remove a child’s profile',
    intro: 'Dana removes Sam on their phone while Sam’s profile is open on the PC.',
    steps: [
      {
        title: 'Confirm',
        text: 'The phone says what goes, and that it can’t be undone.',
        screens: (
          <>
            <Phone name={DANAS}><Remove title="Remove Sam?" yes="Remove Sam">Sam’s profile, saves and sign-ins are deleted from every computer. This can’t be undone.</Remove></Phone>
            <Computer name={PC}><Playing person={mia} /><Playing person={sam} /></Computer>
          </>
        ),
        sent: [['Phone', 'Server', 'remove profile 4']],
        stored: [['Family', '− profile 4; the number is never used again']],
      },
      {
        title: 'At the PC’s next sync',
        text: 'Sam’s pane goes back to “Who’s playing?”. Mia’s is not touched. An offline computer does this when it is back.',
        screens: <Computer name={PC}><Playing person={mia} /><WhosPlaying people={[dana, mia]} half /></Computer>,
        sent: [['Server', 'Computer', 'every profile: 4 is not there']],
        stored: [['Computer', '− profile 4 and its entries; its browsing data is erased, then its row']],
      },
    ],
  },
  play: async ({ canvas }) => {
    const after = within(canvas.getByRole('listitem', { name: 'At the PC’s next sync' }));
    await expect(after.queryByText('Sam')).toBeNull();
  },
};

export const RemoveAComputer: Story = {
  args: {
    title: 'Remove a computer',
    intro: 'Dana sells the kitchen laptop. A child can’t do this: it takes an adult’s phone.',
    steps: [
      {
        title: 'Confirm',
        text: 'The laptop may be off. Its token stops working now.',
        screens: <Phone name={DANAS}><Remove title={`Remove ${LAPTOP}?`} yes="Remove it">Your family is erased from it the next time it is online.</Remove></Phone>,
        sent: [['Phone', 'Server', 'remove device 2']],
        stored: [['Family', '− device 2, and its token_hash']],
      },
      {
        title: 'The laptop is next online',
        text: 'The server says it was removed, and the laptop erases the family. What happens to an adult’s profile there is undecided.',
        screens: <Computer name={LAPTOP} screens={1} button="Set up family"><Message title="This computer left the family" action="Start playing">An adult removed it. The family’s children are no longer on it.</Message></Computer>,
        sent: [['Laptop', 'Server', 'its token'], ['Server', 'Laptop', 'removed']],
        stored: [['Laptop', 'family_id and device_id = NULL; − children’s profiles and browsing data; token deleted']],
      },
    ],
  },
};
