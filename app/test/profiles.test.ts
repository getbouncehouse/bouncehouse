import { describe, expect, it } from 'vitest';
import type { PaneState, ProfileSummary, ToolbarState } from '../src/api';
import { chipTitle, nicknameEdit, paneProfile, panesOn, sharesProfile } from '../src/profiles';

const fox: ProfileSummary = { id: 'a', nickname: 'Player 1', color: '#e2552d', avatar: '🦊' };
const frog: ProfileSummary = { id: 'b', nickname: 'Sam', color: '#2d7be2', avatar: '🐸' };
const pane = (profile: string): PaneState => ({ url: '', profile, app: null, offered: false, origin: null, temporary: false, category: null, request: null, playing: null });
const state = (left: string, right: string): ToolbarState => ({ pads: [], profiles: [fox, frog], left: pane(left), right: pane(right), saving: true, problems: [], categories: { default: 'candy', limits: { candy: null, veggies: null } } });

describe('which profile a pane is on', () => {
  it('is one profile in both panes at first launch', () => {
    const first = state('a', 'a');
    expect(paneProfile(first, 'left')).toBe(fox);
    expect(paneProfile(first, 'right')).toBe(fox);
    expect(sharesProfile(first)).toBe(true);
    expect(panesOn(first, 'a')).toEqual(['left', 'right']);
    expect(panesOn(first, 'b')).toEqual([]);
  });
  it('is each pane’s own once one is switched', () => {
    const split = state('a', 'b');
    expect(paneProfile(split, 'right')).toBe(frog);
    expect(sharesProfile(split)).toBe(false);
    expect(panesOn(split, 'b')).toEqual(['right']);
  });
  it('is nothing for a profile the toolbar has not heard of', () => {
    expect(paneProfile(state('a', 'gone'), 'right')).toBeNull();
  });
});

describe('the profile chip', () => {
  it('says when both panes share the profile', () => {
    expect(chipTitle(frog, false)).toBe('Sam. Change or add a player');
    expect(chipTitle(frog, true)).toContain('in both panes');
  });
});

describe('a nickname edit', () => {
  it('is saved trimmed, and only when it changes something', () => {
    expect(nicknameEdit('  Robin ', 'Sam')).toBe('Robin');
    expect(nicknameEdit('Sam ', 'Sam')).toBeNull();
    expect(nicknameEdit('   ', 'Sam')).toBeNull();
  });
});
