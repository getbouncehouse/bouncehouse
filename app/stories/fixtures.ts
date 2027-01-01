// The households the toolbar stories show.
import type { PaneName, PaneState, Problem, PersonSummary, ToolbarState } from '../src/api';

export const fox: PersonSummary = { id: 1, nickname: 'Player 1', color: '#e2552d', avatar: '🦊', opens: 'click', hasHistory: false };
export const frog: PersonSummary = { id: 2, nickname: 'Sam', color: '#2d7be2', avatar: '🐸', opens: 'click', hasHistory: false };
export const unicorn: PersonSummary = { id: 3, nickname: 'Mia', color: '#9b51e0', avatar: '🦄', opens: 'click', hasHistory: false };
export const robot: PersonSummary = { id: 4, nickname: 'Alex', color: '#2c9a4b', avatar: '🤖', opens: 'click', hasHistory: false };

/** The controller check every pane opens on: the address bar shows it as empty. */
export const START = 'tauri://localhost/padtest.html';
export const RETRO = 'https://retro.bouncehou.se/';

export function pane(person: number | null, over: Partial<PaneState> = {}): PaneState {
  return { url: START, person, app: null, offered: false, origin: null, category: null, request: null, playing: null, starred: null, temporary: false, opening: null, ...over };
}

/** A page in the retro player, which saves here, in the default category. */
export const retro = (person: number, over: Partial<PaneState> = {}) =>
  pane(person, { url: RETRO, app: 'Retro', origin: 'https://retro.bouncehou.se', category: { own: null, inherited: 'candy' }, ...over });

/** A game being played in the retro player. Limits and time left are worked out by the backend. */
export const game = (name: string, own: 'candy' | 'veggies' | null, ownLimitMs: number | null = null): PaneState['playing'] => ({
  name,
  category: { own, inherited: 'candy' },
  ownLimitMs,
  categoryLimitMs: null,
  remainingMs: null,
});

export function household(over: Partial<ToolbarState> = {}): ToolbarState {
  return {
    pads: [{ id: 1, name: 'Xbox Wireless Controller', route: 'left', pointer: false }],
    people: [fox, frog],
    left: pane(fox.id),
    right: pane(frog.id),
    third: pane(unicorn.id),
    fourth: pane(robot.id),
    split: 'cols2',
    screens: false,
    categories: { default: 'candy', limits: { candy: 60 * 60_000, veggies: null } },
    saving: true,
    problems: [],
    update: null,
    family: { joined: false, step: 'none' },
    ...over,
  };
}

/** What the app reports for each failure, in its words (problems.rs). */
const WORDS: Record<string, [title: string, body: string]> = {
  'BH-STORE-OPEN': [
    'Saving and daily time limits are off.',
    "Bounce House couldn't open its saved data, so games can't save progress in Bounce House, players can't be added or changed, and daily play-time limits are off: games aren't asked about or stopped. Games still play in every pane. The saved data was left as it was, so a fix can bring it back.",
  ],
  'BH-PROFILE-OPEN': [
    '{pane} pane is on a temporary player.',
    "Bounce House couldn't open this player's sign-ins and site data, so the pane uses a temporary set that is gone when Bounce House closes. Games still play there, and progress saved in Bounce House still goes to the player. Their data was left as it was.",
  ],
  'BH-UPDATE': [
    "The update didn't install.",
    'Bounce House is still the version it was, and everything in it still works. It offers the update again the next time it is opened.',
  ],
  'BH-PADS': ['Controllers are off.', "Bounce House couldn't read game controllers. The panes still work with a mouse and keyboard."],
};

/** A problem as the app reports it, with made-up details. */
export function problem(code: keyof typeof WORDS, error: string, pane: PaneName | null = null): Problem {
  const [title, body] = WORDS[code];
  const details = [`Code: ${code}`, ...(pane ? [`Pane: ${pane}`] : []), `Error: ${error}`, 'Bounce House: 0.1.0', 'OS: Windows 11 (26100)', 'Webview: WebView2 131.0.2903.70', 'Log: ~\\AppData\\Local\\com.bouncehousebrowser.desktop\\logs\\bouncehouse.log'];
  return {
    code,
    pane,
    title: title.replace('{pane}', `The ${pane}`),
    body,
    details: details.join('\n'),
    search: `https://github.com/playbouncehouse/bouncehouse/issues?q=is%3Aissue%20%22${code}%22`,
  };
}
