import { describe, expect, it } from 'vitest';
import type { PaneState, ProfileSummary, ToolbarState } from '../src/api';
import { chipTitle, nicknameEdit, paneProfile, panesOn, sharesProfile } from '../src/profiles';

const fox: ProfileSummary = { id: 1, nickname: 'Player 1', color: '#e2552d', avatar: '🦊', opens: 'click' };
const frog: ProfileSummary = { id: 2, nickname: 'Sam', color: '#2d7be2', avatar: '🐸', opens: 'click' };
const pane = (profile: number | null): PaneState => ({ url: '', profile, app: null, offered: false, origin: null, temporary: false, opening: null, category: null, request: null, playing: null });
const state = (left: number | null, right: number | null): ToolbarState => ({ pads: [], profiles: [fox, frog], left: pane(left), right: pane(right), third: pane(1), fourth: pane(1), split: 'cols2', screens: false, saving: true, problems: [], update: null, family: { joined: false, step: 'none' }, categories: { default: 'candy', limits: { candy: null, veggies: null } } });

describe('which profile a pane is on', () => {
  it('is one profile in both panes at first launch', () => {
    const first = state(1, 1);
    expect(paneProfile(first, 'left')).toBe(fox);
    expect(paneProfile(first, 'right')).toBe(fox);
    expect(sharesProfile(first, 'left')).toBe(true);
    expect(panesOn(first, 1)).toEqual(['left', 'right']);
    expect(panesOn(first, 2)).toEqual([]);
  });
  it('is each pane’s own once one is switched', () => {
    const split = state(1, 2);
    expect(paneProfile(split, 'right')).toBe(frog);
    expect(sharesProfile(split, 'left')).toBe(false);
    expect(panesOn(split, 2)).toEqual(['right']);
  });
  it('is nothing for a profile the toolbar has not heard of', () => {
    expect(paneProfile(state(1, 99), 'right')).toBeNull();
  });
});

describe('two panes with nobody in them', () => {
  it('share nothing', () => {
    expect(paneProfile(state(null, null), 'left')).toBeNull();
    expect(sharesProfile(state(null, null), 'left')).toBe(false);
  });
});

describe('the left pane alone', () => {
  const alone: ToolbarState = { ...state(1, 1), split: 'one' };
  it('leaves the closed pane out', () => {
    expect(panesOn(alone, 1)).toEqual(['left']);
    expect(sharesProfile(alone, 'left')).toBe(false);
  });
});

describe('four panes', () => {
  const four: ToolbarState = { ...state(1, 2), split: 'grid' };
  it('share a profile by twos and threes', () => {
    expect(panesOn(four, 1)).toEqual(['left', 'third', 'fourth']);
    expect(sharesProfile(four, 'fourth')).toBe(true);
    expect(sharesProfile(four, 'right')).toBe(false);
  });
});

describe('the profile chip', () => {
  it('says when panes share the profile', () => {
    expect(chipTitle(frog, false)).toBe('Sam. Change or add a player');
    expect(chipTitle(frog, true)).toContain('in more than one pane');
  });
});

describe('a nickname edit', () => {
  it('is saved trimmed, and only when it changes something', () => {
    expect(nicknameEdit('  Robin ', 'Sam')).toBe('Robin');
    expect(nicknameEdit('Sam ', 'Sam')).toBeNull();
    expect(nicknameEdit('   ', 'Sam')).toBeNull();
  });
});
