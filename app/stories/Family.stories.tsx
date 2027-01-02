// How a family is set up and kept in sync, step by step: docs/specs/family-data.md.
// The computer's screens are the app's own, with nothing behind them; the
// phone's are drawings of the pages in `server/src`.
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Sequence, sequenceCss } from './flows/Sequence';
import {
  AdultOrChild, ChildPage, Computer, Family, Invite, Invited, MatchProfiles, Message, NewPerson, Page, Phone, Playing, Scan, ShowDigits, SignIn, TypeDigits, WhosPlaying,
  type Person,
} from './flows/screens';

const meta = {
  title: 'Family, step by step',
  component: Sequence,
  parameters: { pageCss: sequenceCss },
} satisfies Meta<typeof Sequence>;

export default meta;
type Story = StoryObj<typeof meta>;

// The example family: Dana is the parent of Mia and Sam.
const player1: Person = { name: 'Player 1', avatar: '🦊', color: '#e2552d', adult: true, hint: { daysAgo: 0, saves: 3 } };
const player2: Person = { name: 'Player 2', avatar: '🦄', color: '#9b51e0', adult: true, hint: { daysAgo: 1, saves: 14 } };
const dana: Person = { ...player1, name: 'Dana', admin: true };
/** The other parent, added later. */
const alex: Person = { name: 'Alex', avatar: '🐻', color: '#8a5a2b', adult: true };
const mia: Person = { name: 'Mia', avatar: '🦄', color: '#9b51e0' };
const sam: Person = { name: 'Sam', avatar: '🤖', color: '#2c9a4b', card: true };
const family = [dana, mia, sam];
/** As they are first added, before any has a profile's look. */
const newFamily: Person[] = [{ ...dana, isNew: true }, { ...mia, avatar: '🐢', color: '#0e8f8f', isNew: true }, { ...sam, card: false, isNew: true }];
/** Before Sam has a card. */
const noCards = [dana, mia, { ...sam, card: false }];

const PC = 'Living room PC';
const LAPTOP = 'Kitchen laptop';
const DANAS = 'Dana’s phone';

/** The computer asks only once the phone shows the digits, and those are what is typed. */
const digitsTyped = (digits: string): Story['play'] => async ({ canvas }) => {
  const step = (name: string) => within(canvas.getByRole('listitem', { name }));
  await expect(step('The phone shows two digits').getByText(digits)).toBeVisible();
  await expect(step('The phone shows two digits').getByLabelText('First digit')).toHaveValue('');
  await expect(step('Type them in').getByLabelText('First digit')).toHaveValue(digits[0]);
  await expect(step('Type them in').getByLabelText('Second digit')).toHaveValue(digits[1]);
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
        title: 'Show a QR code',
        text: 'Dana presses it. The computer makes a random token, keeps it in its keychain, and puts the token’s hash in the QR code.',
        screens: <Computer name={PC}><Scan /></Computer>,
        sent: [
          ['Computer', 'Server', 'the token and “Living room PC”'],
          ['Computer', 'Server', 'the token, every 2 seconds: “scanned yet?”'],
        ],
        stored: [['Postgres', '+ pairing, for 10 minutes']],
      },
      {
        title: 'Sign in on the phone',
        text: 'Dana scans it with their phone’s camera, which opens bouncehou.se.',
        screens: <Phone name={DANAS}><SignIn computer={PC} /></Phone>,
        stored: [['Postgres', '+ user and session, by pgstencil']],
      },
      {
        title: 'The phone shows two digits',
        text: 'Only now does the computer ask for them. The pairing is Dana’s from here: nobody else who scans the code can use it.',
        screens: (
          <>
            <Phone name={DANAS}><ShowDigits digits="47" computer={PC} /></Phone>
            <Computer name={PC}><TypeDigits /></Computer>
          </>
        ),
        sent: [
          ['Server', 'Phone', '47, picked at random'],
          ['Server', 'Computer', '“scanned: ask for the digits”, and not what they are'],
        ],
        stored: [['Postgres', 'pairing: user_id = Dana, digits = 47']],
      },
      {
        title: 'Type them in',
        text: 'This makes sure nobody scanned the code before Dana: the computer wants the number on the phone that did. The second digit sends them. There is one try: a wrong number ends the pairing.',
        screens: <Computer name={PC}><TypeDigits typed="47" /></Computer>,
        sent: [
          ['Computer', 'Server', 'the token and 47'],
          ['Server', 'Computer', 'right, and who is in the family: Dana'],
        ],
        stored: [['Postgres', 'pairing: verified. No family yet, so giving up here leaves nothing']],
      },
      {
        title: 'Match the profiles',
        text: 'Dana adds Mia and Sam. Player 1 starts as Dana’s; Dana drags Player 2 to Mia, and leaves Sam to start fresh. Nothing has changed until Dana presses Finish.',
        screens: (
          <>
            <Computer name={PC} large><MatchProfiles people={newFamily} profiles={[player1, player2]} start={{ 'Player 1': 'Dana', 'Player 2': 'Mia' }} /></Computer>
            <Phone name={DANAS}><Page title="That’s the number">Finish on {PC}.</Page></Phone>
          </>
        ),
        sent: [
          ['Computer', 'Server', 'who is new, which profile each person keeps, its OS and version'],
          ['Server', 'Computer', 'device 1, and people 1, 2 and 3'],
        ],
        stored: [
          ['Postgres', '+ family 1, + adult 1 (Dana)'],
          ['Family', '+ device 1, + people 1 (Dana), 2 (Mia) and 3 (Sam)'],
          ['Computer', 'this_device joined; Mia’s saves and sign-ins stay, now a child’s; + person 3; panes cleared'],
        ],
      },
      {
        title: 'The family is ready',
        text: 'Every pane goes to “Who’s playing?”.',
        screens: (
          <>
            <Phone name={DANAS}><Family people={noCards} computers={[[PC, 'Synced just now']]} you="Dana" /></Phone>
            <Computer name={PC}><WhosPlaying people={noCards} /><WhosPlaying people={noCards} /></Computer>
          </>
        ),
      },
      {
        title: 'Give Sam a card',
        text: 'A child clicks their name unless Dana, on the phone, gives them a card.',
        screens: (
          <>
            <Phone name={DANAS}><ChildPage person={{ ...sam, card: false }} /></Phone>
            <Phone name={DANAS}><ChildPage person={sam} /></Phone>
          </>
        ),
        stored: [['Family', 'person 3: + card_code']],
      },
      {
        title: 'Play',
        text: 'Mia clicks their name in one pane. Sam holds a card up to the camera in the other.',
        screens: <Computer name={PC}><Playing person={mia} /><Playing person={sam} /></Computer>,
        stored: [['Computer', 'pane 1 = person 2, pane 2 = person 3']],
      },
    ],
  },
  play: digitsTyped('47'),
};

const frog: Person = {
  name: 'Player 3',
  avatar: '🐸',
  color: '#2d7be2',
  adult: true,
  hint: { daysAgo: 21, saves: 0, sites: [['poki.com', 130], ['youtube.com', 45], ['wikipedia.org', 5]] },
};
/** The one profile of a computer someone tried once. */
const tried: Person = { ...player1, hint: { daysAgo: 70, saves: 0, sites: [['poki.com', 6]] } };

/** The screen works: drag a profile, or press it and then a slot. */
export const MatchTheProfiles: Story = {
  args: {
    title: 'Match the profiles',
    intro: 'Right after the two digits, on the computer. A person keeps the saves and sign-ins of the profile they are given; every other profile is deleted, but not before the last button is pressed.',
    numbered: false,
    steps: [
      {
        title: 'A new family',
        text: 'Player 1 starts as Dana’s, and the rest start under “Profiles to delete”. Each says when it was last played and how many saves it has, or with none, the three sites it spent longest on. Dana drags Player 2 to Mia. Player 3 goes.',
        screens: <Computer name={PC} large><MatchProfiles people={newFamily} profiles={[player1, player2, frog]} start={{ 'Player 1': 'Dana' }} /></Computer>,
      },
      {
        title: 'A computer that joins later',
        text: 'The usual case for a new laptop: its one profile is nobody’s, so Dana just presses the button. Given to Mia instead, its saves would be Mia’s on this computer, and Mia’s avatar would stay.',
        screens: <Computer name={LAPTOP} screens={1} large><MatchProfiles people={family} profiles={[tried]} /></Computer>,
      },
      {
        title: 'Starting totally fresh',
        text: 'Dana moved Player 1 to “Profiles to delete” too.',
        screens: <Computer name={PC} large><MatchProfiles people={newFamily} profiles={[player1, player2]} /></Computer>,
      },
    ],
  },
  play: async ({ canvas, userEvent }) => {
    const step = within(canvas.getByRole('listitem', { name: 'A new family' }));
    const slot = (name: string) => within(step.getByRole('group', { name }));
    await expect(step.getByRole('button', { name: 'Delete 2 profiles and finish' })).toBeVisible();
    await userEvent.click(slot('Profiles to delete').getByRole('button', { name: /Player 3/ }));
    await userEvent.click(slot('Mia’s profile').getByRole('button', { name: 'Put Player 3 here' }));
    // Dropping on a slot that is taken trades the two.
    await userEvent.click(slot('Profiles to delete').getByRole('button', { name: /Player 2/ }));
    await userEvent.click(slot('Mia’s profile').getByRole('button', { name: /Player 3/ }));
    await expect(slot('Mia’s profile').getByRole('button', { name: /Player 2/ })).toBeVisible();
    await expect(slot('Profiles to delete').getByRole('button', { name: /Player 3/ })).toBeVisible();
    await expect(step.getByRole('button', { name: 'Delete 1 profile and finish' })).toBeVisible();
  },
};

export const JoinAnotherComputer: Story = {
  args: {
    title: 'Join another computer',
    intro: 'Dana’s family has the living room PC. Now the kitchen laptop, where someone has tried Bounce House once.',
    steps: [
      {
        title: 'Show a QR code',
        text: 'The same button and the same screen: the laptop cannot know yet whether a family exists.',
        screens: <Computer name={LAPTOP} screens={1}><Scan /></Computer>,
        sent: [['Laptop', 'Server', 'the token and “Kitchen laptop”']],
        stored: [['Postgres', '+ pairing']],
      },
      {
        title: 'Press on the phone',
        text: 'Dana’s phone is still signed in, so it asks first. Opening a link does nothing by itself. An adult is in one family, so there is none to choose.',
        screens: <Phone name={DANAS}><Page title="Add this computer to your family?" yes="Add it">{LAPTOP}</Page></Phone>,
      },
      {
        title: 'The phone shows two digits',
        text: 'And the laptop asks for them.',
        screens: (
          <>
            <Phone name={DANAS}><ShowDigits digits="08" computer={LAPTOP} /></Phone>
            <Computer name={LAPTOP} screens={1}><TypeDigits /></Computer>
          </>
        ),
        stored: [['Postgres', 'pairing: user_id = Dana, digits = 8']],
      },
      {
        title: 'Type them in',
        text: 'One try, as before.',
        screens: <Computer name={LAPTOP} screens={1}><TypeDigits typed="08" /></Computer>,
        sent: [
          ['Laptop', 'Server', 'the token and 08'],
          ['Server', 'Laptop', 'right, and who is in the family: Dana, Mia and Sam'],
        ],
        stored: [['Postgres', 'pairing: verified']],
      },
      {
        title: 'Match the profiles',
        text: 'Player 1 was only a try, so Dana leaves it under “Profiles to delete”.',
        screens: <Computer name={LAPTOP} screens={1} large><MatchProfiles people={family} profiles={[tried]} /></Computer>,
        sent: [
          ['Laptop', 'Server', 'nobody new, nothing kept, its OS and version'],
          ['Server', 'Laptop', 'device 2, and everyone'],
        ],
        stored: [
          ['Family', '+ device 2'],
          ['Laptop', '− Player 1 with its saves and profile; + people 1, 2 and 3'],
        ],
      },
      {
        title: 'The laptop is in the family',
        text: 'Everyone is on it. Saves arrive when they start to sync, a later step.',
        screens: <Computer name={LAPTOP} screens={1}><WhosPlaying people={family} /></Computer>,
      },
    ],
  },
  play: digitsTyped('08'),
};

export const WhenJoiningGoesWrong: Story = {
  args: {
    title: 'When joining goes wrong',
    intro: 'Each is a case of its own. None changes a player or loses a save.',
    numbered: false,
    steps: [
      {
        title: 'Nobody finishes in 10 minutes',
        text: 'The pairing is gone, and nothing on the computer has changed. A new code needs a press, so a computer left on this screen stops asking the server.',
        screens: (
          <>
            <Computer name={PC}><Message title="That code ran out" action="Show a new QR code">Codes work for 10 minutes.</Message></Computer>
            <Phone name={DANAS}><Page title="Not added" no="Your family">That code ran out. Show a new QR code on the computer.</Page></Phone>
          </>
        ),
      },
      {
        title: 'The number is wrong',
        text: 'One wrong number ends the pairing, so a guess works 1 time in 100. Trying again takes a new QR code and a new press on the phone.',
        screens: (
          <>
            <Computer name={PC}><Message title="That’s not the number" action="Show a new QR code">Scan again to get a new one.</Message></Computer>
            <Phone name={DANAS}><Page title="Not added" no="Your family">That code ran out. Show a new QR code on the computer.</Page></Phone>
          </>
        ),
        stored: [['Postgres', '− pairing']],
      },
      {
        title: 'Someone sent Dana a link',
        text: 'It is for a computer somewhere else. Dana has nowhere to type the number, and whoever sent it can’t see it.',
        screens: <Phone name={DANAS}><ShowDigits digits="63" computer="Gaming PC" /></Phone>,
        stored: [['Postgres', 'nothing more: the pairing runs out']],
      },
      {
        title: 'Someone else scanned it first',
        text: 'This is what the digits are for. The computer wants the number on the other phone, which Dana doesn’t have, so it can’t join the wrong family. Dana cancels and starts again.',
        screens: <Phone name={DANAS}><Page title="Not added" no="Your family">That code is already in use. Press Cancel on the computer, then scan the new QR code.</Page></Phone>,
      },
      {
        title: 'The computer is offline',
        text: 'There is nothing to scan without the server. Playing goes on as before.',
        screens: <Computer name={PC}><Message title="Can’t reach Bounce House" action="Try again">Setting up a family needs the internet.</Message></Computer>,
      },
      {
        title: 'The answer to the digits is lost',
        text: 'The computer sends them again, and gets the same answer. That gives no more time.',
        screens: <Computer name={PC}><Message title="Almost there">Waiting for the internet.</Message></Computer>,
      },
      {
        title: 'The answer to Finish is lost',
        text: 'The computer kept what Dana chose, and changes nothing until it hears. It asks again, up to 30 days later, and the same computer and people come back: no second copy is made.',
        screens: <Computer name={PC}><Message title="Almost there">Waiting for the internet to finish.</Message></Computer>,
        stored: [['Family', 'nothing new: token_hash and player_key are unique']],
      },
      {
        title: 'The computer itself fails',
        text: 'Its keychain won’t give up the token, or its store can’t be written. Asking again won’t mend that, so it forgets what Dana chose and says so. The family may list the computer already.',
        screens: <Computer name={PC}><Message title="That didn’t work" action="Show a new QR code">Something went wrong on this computer. Try again. If your phone lists this computer in your family, remove it there first.</Message></Computer>,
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
        text: 'A lock and a phone: Dana’s phone opens it. Sam’s has a lock and a QR code, for Sam’s card. Mia’s has no lock.',
        screens: <Computer name={PC} screens={1}><WhosPlaying people={family} /></Computer>,
      },
      {
        title: 'Scan and approve',
        text: 'It takes Dana’s own phone: another adult’s can’t open it. No digits, since the computer is already in the family.',
        screens: (
          <>
            <Computer name={PC} screens={1}><Scan opens={dana} /></Computer>
            <Phone name={DANAS}><Page title="Open your profile?" yes="Open it">On {PC}.</Page></Phone>
          </>
        ),
        sent: [['Computer', 'Server', 'open person 1’s profile'], ['Phone', 'Server', 'approve'], ['Server', 'Computer', 'open it, once']],
        stored: [['Family', '+ opening, for 10 minutes; − opening, when the computer hears']],
      },
      {
        title: 'It opens in that pane',
        text: 'Until the pane changes player or Bounce House closes. Then it is locked again.',
        screens: <Computer name={PC} screens={1}><Playing person={dana} /></Computer>,
      },
    ],
  },
};

// --- More adults -----------------------------------------------------------

const ALEXS = 'Alex’s phone';
const withAlex = [dana, alex, mia, sam];
const computers: [string, string][] = [[PC, 'Synced just now'], [LAPTOP, 'Synced an hour ago']];

export const InviteAnAdult: Story = {
  args: {
    title: 'Invite another adult',
    intro: 'Alex is Mia and Sam’s other parent. Dana started the family, so Dana is its admin.',
    steps: [
      {
        title: 'Send it',
        text: 'Only an admin can add or delete people. Dana can make Alex one too.',
        screens: <Phone name={DANAS}><Invite name="Alex" email="alex@example.com" /></Phone>,
        sent: [['Phone', 'Server', 'a name, an address, and whether they are an admin'], ['Server', 'Phone', 'an email to Alex, with a link']],
        stored: [['Postgres', '+ invitation, for 7 days']],
      },
      {
        title: 'Accept it',
        text: 'Alex opens the link and signs in any way they like. The page says which account joins. If Alex is already in a family, the page says so and nothing changes.',
        screens: <Phone name={ALEXS}><Invited by="Dana" email="alex@example.com" /></Phone>,
        sent: [['Phone', 'Server', 'the link’s code, with Alex’s sign-in']],
        stored: [['Postgres', '+ adult 2 (Alex), − invitation'], ['Family', '+ person 4 (adult_id 2)']],
      },
      {
        title: 'Alex is in the family',
        text: 'With a new profile of their own on every computer, which only Alex’s phone opens.',
        screens: (
          <>
            <Phone name={ALEXS}><Family people={withAlex} computers={computers} you="Alex" /></Phone>
            <Computer name={PC} screens={1}><WhosPlaying people={withAlex} /></Computer>
          </>
        ),
      },
    ],
  },
};

/** Mia and Sam's cousin. */
const leo: Person = { name: 'Leo', avatar: '🐢', color: '#0e8f8f' };

export const AddANewPerson: Story = {
  args: {
    title: 'Add a new profile',
    intro: 'At a family’s computer, anyone can ask for a profile, and an admin says yes. Here, Mia and Sam’s cousin Leo asks, and so does Alex, their other parent.',
    steps: [
      {
        title: 'Start from “Who’s playing?”',
        text: 'One button, for a child or an adult.',
        screens: (
          <>
            <Computer name={PC} screens={1}><WhosPlaying people={family} /></Computer>
            <Computer name={PC} screens={1}><AdultOrChild /></Computer>
          </>
        ),
      },
      {
        title: 'Say who it is for',
        text: 'A child needs only a name. An adult gives an email address too, since they will sign in.',
        screens: (
          <>
            <Computer name={`${PC}: a child`} screens={1}><NewPerson name="Leo" /></Computer>
            <Computer name={`${PC}: an adult`} screens={1}><NewPerson name="Alex" email="alex@example.com" /></Computer>
          </>
        ),
        sent: [['Computer', 'Server', 'a name, and an adult’s address'], ['Server', 'Phone', 'an email to each admin']],
        stored: [['Family', '+ person_request, for 7 days']],
      },
      {
        title: 'Wait for an admin',
        text: 'Nothing is added yet. Everyone else can go on playing.',
        screens: <Computer name={PC} screens={1}><Message title="We asked the adults" action="OK">Leo’s profile shows up here once one of them says yes.</Message></Computer>,
      },
      {
        title: 'An admin answers',
        text: 'The email opens this page. Dana sees which kind of profile each is, and Alex’s address, since a child could have typed it. “Don’t” deletes the request.',
        screens: (
          <Phone name={DANAS}>
            <Family people={family} computers={computers} you="Dana" asked={[{ name: 'Leo', on: PC }, { name: 'Alex', email: 'alex@example.com', on: PC }]} />
          </Phone>
        ),
        sent: [['Phone', 'Server', 'yes to Leo, yes to Alex'], ['Server', 'Phone', 'an email to Alex, with a link']],
        stored: [
          ['Postgres', '+ invitation for Alex, for 7 days'],
          ['Family', '− both person_requests, + person 4 (Leo, a child)'],
        ],
      },
      {
        title: 'Leo plays, and Alex accepts',
        text: 'Leo is on every computer at its next sync, within a minute. Alex goes on as in “Invite another adult”.',
        screens: (
          <>
            <Computer name={PC} screens={1}><WhosPlaying people={[...family, leo]} /></Computer>
            <Phone name={ALEXS}><Invited by="Dana" email="alex@example.com" /></Phone>
          </>
        ),
      },
    ],
  },
  play: async ({ canvas }) => {
    const answers = within(canvas.getByRole('listitem', { name: 'An admin answers' }));
    await expect(within(answers.getByRole('region', { name: 'A profile for Leo?' })).getByRole('button', { name: 'Add Leo' })).toBeVisible();
    await expect(within(answers.getByRole('region', { name: 'A profile for Alex?' })).getByRole('button', { name: 'Send invitation' })).toBeVisible();
  },
};

// --- Sync ------------------------------------------------------------------

const dragon: Person = { ...mia, avatar: '🐲', color: '#2c9a4b' };
const owl: Person = { ...mia, avatar: '🦉', color: '#d18b00' };

export const SyncAnAvatar: Story = {
  args: {
    title: 'Sync a new avatar',
    intro: 'Both computers are online. A computer syncs at start, after a change, and every minute.',
    steps: [
      {
        title: 'Mia picks a dragon',
        text: 'It changes on the laptop at once, and is sent right after.',
        screens: <><Computer name={LAPTOP} screens={1}><Playing person={dragon} /></Computer><Computer name={PC} screens={1}><Playing person={mia} /></Computer></>,
        sent: [
          ['Laptop', 'Server', 'each avatar and color, with its last_changed_ms'],
          ['Server', 'Laptop', 'everyone, and the laptop’s name'],
        ],
        stored: [['Laptop', 'person 2: 🐲, last_changed_ms'], ['Family', 'person 2: the same, as it is later']],
      },
      {
        title: 'The living room PC catches up',
        text: 'At its next sync, within a minute. A page that shows Mia’s avatar loads again.',
        screens: <Computer name={PC} screens={1}><Playing person={dragon} /></Computer>,
        sent: [['Computer', 'Server', 'its own, older avatar for Mia'], ['Server', 'Computer', 'everyone, with the dragon']],
        stored: [['Computer', 'person 2: 🐲']],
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
        screens: <><Computer name={`${LAPTOP}, 4:02`} screens={1}><Playing person={dragon} /></Computer><Computer name={`${PC}, 4:05`} screens={1}><Playing person={owl} /></Computer></>,
        stored: [['Laptop', '🐲 at 4:02'], ['Computer', '🦉 at 4:05'], ['Family', '🦄 from before; nickname Mimi']],
      },
      {
        title: 'The PC is back first',
        text: 'The owl is later than the unicorn the server has, so it wins. The PC gets the new name.',
        screens: <Computer name={PC} screens={1}><Playing person={{ ...owl, name: 'Mimi' }} /></Computer>,
        sent: [['Computer', 'Server', '🦉 at 4:05'], ['Server', 'Computer', '🦉, Mimi']],
        stored: [['Family', '🦉 at 4:05']],
      },
      {
        title: 'Then the laptop',
        text: 'It arrives last, but its dragon is from 4:02, so the owl stays and replaces it.',
        screens: <Computer name={LAPTOP} screens={1}><Playing person={{ ...owl, name: 'Mimi' }} /></Computer>,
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
            <Phone name={DANAS}><Page danger title="Remove Sam?" yes="Remove Sam">Sam’s profile, saves and sign-ins are deleted from every computer. This can’t be undone.</Page></Phone>
            <Computer name={PC}><Playing person={mia} /><Playing person={sam} /></Computer>
          </>
        ),
        sent: [['Phone', 'Server', 'remove person 3']],
        stored: [['Family', '− person 3; the number is never used again']],
      },
      {
        title: 'At the PC’s next sync',
        text: 'Sam’s pane goes back to “Who’s playing?”. Mia’s is not touched. An offline computer does this when it is back.',
        screens: <Computer name={PC}><Playing person={mia} /><WhosPlaying people={[dana, mia]} /></Computer>,
        sent: [['Server', 'Computer', 'everyone: 3 is not there']],
        stored: [['Computer', '− person 3 and their entries; their profile is erased, then its row']],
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
        text: 'The laptop may be off. The server remembers it was removed, to tell it whenever it is back.',
        screens: <Phone name={DANAS}><Page danger title={`Remove ${LAPTOP}?`} yes="Remove it">Everyone’s profiles, saves and sign-ins are erased from it the next time it is online.</Page></Phone>,
        sent: [['Phone', 'Server', 'remove device 2']],
        stored: [['Family', 'device 2: + removed_ms']],
      },
      {
        title: 'The laptop is next online',
        text: 'The server says it was removed, and the laptop erases every profile, Dana’s too: it may be signed in to email, and the laptop is sold. It starts again with a new Player 1.',
        screens: <Computer name={LAPTOP} screens={1} button="Set up family"><Message title="This computer left the family" action="Start playing">An adult removed it. Everyone’s profiles, saves and sign-ins are gone from it.</Message></Computer>,
        sent: [['Laptop', 'Server', 'its token'], ['Server', 'Laptop', 'removed']],
        stored: [['Laptop', 'family_id and device_id = NULL; − every person and profile; token deleted; + a new Player 1']],
      },
    ],
  },
};
