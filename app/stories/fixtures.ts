// The households the toolbar stories show.
import type { PaneState, ProfileSummary, ToolbarState } from '../src/api';

export const fox: ProfileSummary = { id: 'fox', nickname: 'Player 1', color: '#e2552d', avatar: '🦊' };
export const frog: ProfileSummary = { id: 'frog', nickname: 'Sam', color: '#2d7be2', avatar: '🐸' };
export const unicorn: ProfileSummary = { id: 'unicorn', nickname: 'Mia', color: '#9b51e0', avatar: '🦄' };

/** The controller check every pane opens on: the address bar shows it as empty. */
export const START = 'tauri://localhost/padtest.html';
export const RETRO = 'https://retro.bouncehou.se/';

export function pane(profile: string, over: Partial<PaneState> = {}): PaneState {
  return { url: START, profile, app: null, offered: false, origin: null, category: null, request: null, playing: null, ...over };
}

/** A page in the retro player, which saves here, in the default category. */
export const retro = (profile: string, over: Partial<PaneState> = {}) =>
  pane(profile, { url: RETRO, app: 'Retro', origin: 'https://retro.bouncehou.se', category: { own: null, inherited: 'candy' }, ...over });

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
    pads: [{ id: 1, name: 'Xbox Wireless Controller', route: 'left' }],
    profiles: [fox, frog],
    left: pane('fox'),
    right: pane('frog'),
    categories: { default: 'candy', limits: { candy: 60 * 60_000, veggies: null } },
    ...over,
  };
}
