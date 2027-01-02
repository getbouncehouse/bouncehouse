import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import type { PadSummary, PaneState, Problem, ToolbarState } from '../src/api';
import { copyText, noticeTitle, padsHint, problemTitle } from '../src/report';

const pane: PaneState = { url: '', person: 1, opening: null, app: null, offered: false, origin: null, temporary: false, starred: null, category: null, request: null, playing: null };
const problem = (code: string, title: string): Problem => ({ code, pane: null, title, body: '', details: `Code: ${code}`, search: '' });
const state = (pads: PadSummary[], problems: Problem[]): ToolbarState => ({ pads, people: [], left: pane, right: pane, third: pane, fourth: pane, split: 'cols2', screens: false, saving: true, problems, update: null, family: { joined: false, step: 'none' }, categories: { default: 'candy', limits: { candy: null, veggies: null } } });
const pad: PadSummary = { id: 0, name: 'Pad', route: 'left', pointer: false };

describe('the toolbar’s middle', () => {
  it('asks for a controller while none is connected and the reader runs', () => {
    expect(padsHint(state([], []))).toBe('Connect a controller');
    expect(padsHint(state([pad], []))).toBeNull();
  });
  it('says controllers are off once the reader has failed', () => {
    expect(padsHint(state([], [problem('BH-PADS', 'Controllers are off.')]))).toBe('Controllers are off');
  });
  it('names every problem to a grown-up, never alarmingly', () => {
    const title = noticeTitle([problem('BH-STORE-OPEN', 'Saving is off.'), problem('BH-PADS', 'Controllers are off.')], 'cols2');
    expect(title).toBe('Saving is off. Controllers are off. Show this to a grown-up.');
  });
});

describe('a problem with a pane', () => {
  const right: Problem = { ...problem('BH-PANE-OPEN', 'The right pane couldn\'t open.'), pane: 'right' };
  it('names the pane by where it is', () => {
    expect(problemTitle(right, 'cols2')).toBe("The right pane couldn't open.");
    expect(problemTitle(right, 'rows2')).toBe("The bottom pane couldn't open.");
    expect(problemTitle({ ...right, title: "The left pane couldn't open.", pane: 'left' }, 'one')).toBe("The pane couldn't open.");
    expect(problemTitle(right, 'grid')).toBe("Screen 2 couldn't open.");
  });
});

describe('copying the details', () => {
  it('uses the app’s clipboard write where it works', async () => {
    let writes = 0;
    expect(await copyText(async () => void writes++, null)).toBe(true);
    expect(writes).toBe(1);
  });
  it('selects the text and copies the selection where the app’s write fails', async () => {
    const { window } = new JSDOM('<textarea>Code: BH-PADS</textarea>');
    const area = window.document.querySelector('textarea')!;
    let copied = '';
    window.document.execCommand = (command: string) => {
      copied = command === 'copy' ? area.value.slice(area.selectionStart, area.selectionEnd) : '';
      return command === 'copy';
    };
    const refused = () => Promise.reject(new Error('the clipboard is busy'));
    expect(await copyText(refused, area)).toBe(true);
    expect(copied).toBe('Code: BH-PADS');
    window.document.execCommand = () => {
      throw new Error('no copy here');
    };
    expect(await copyText(refused, area)).toBe(false);
    expect(await copyText(refused, null)).toBe(false);
  });
});
