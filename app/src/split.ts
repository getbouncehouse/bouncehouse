import type { PaneName, SplitName } from './api';

/** x, y, width and height, as fractions of the space the panes share. */
export type Box = readonly [x: number, y: number, w: number, h: number];

export interface Split {
  name: SplitName;
  /** How many screens it shows. */
  screens: number;
  label: string;
  /** In reading order: `Split::parts` in crates/bounce-core/src/lib.rs lays out the same. */
  panes: readonly Box[];
}

const T = 1 / 3;

/** Every way to split the window, fewest screens first. */
export const SPLITS: readonly Split[] = [
  { name: 'one', screens: 1, label: 'One screen', panes: [[0, 0, 1, 1]] },
  { name: 'cols2', screens: 2, label: 'Side by side', panes: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]] },
  { name: 'rows2', screens: 2, label: 'Stacked', panes: [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]] },
  { name: 'cols3', screens: 3, label: 'Three strips', panes: [[0, 0, T, 1], [T, 0, T, 1], [2 * T, 0, T, 1]] },
  { name: 'big-left', screens: 3, label: 'Big one on the left', panes: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]] },
  { name: 'big-right', screens: 3, label: 'Big one on the right', panes: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 1], [0, 0.5, 0.5, 0.5]] },
  { name: 'big-top', screens: 3, label: 'Big one on top', panes: [[0, 0, 1, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]] },
  { name: 'big-bottom', screens: 3, label: 'Big one at the bottom', panes: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 1, 0.5]] },
  { name: 'cols4', screens: 4, label: 'Four strips', panes: [[0, 0, 0.25, 1], [0.25, 0, 0.25, 1], [0.5, 0, 0.25, 1], [0.75, 0, 0.25, 1]] },
  { name: 'grid', screens: 4, label: 'Two by two', panes: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]] },
];

/** Every pane, in the order a split opens them. */
export const PANES: readonly PaneName[] = ['left', 'right', 'third', 'fourth'];

export const splitOf = (name: SplitName) => SPLITS.find((split) => split.name === name)!;

/** The panes a split shows. */
export const openPanes = (split: SplitName): readonly PaneName[] => PANES.slice(0, splitOf(split).screens);

/** Whether a pane's bar is along its bottom: it is unless the pane touches the top of the window. */
export const barAtBottom = ([, y]: Box) => y > 0;

export const screensText = (screens: number) => (screens === 1 ? '1 screen' : `${screens} screens`);

/** Past two, screens go by number, in reading order. */
export const numbered = (split: SplitName) => splitOf(split).screens > 2;

const number = (pane: PaneName) => PANES.indexOf(pane) + 1;

/** Which of two panes it is, as people see them: stacked, the left pane is the top one. */
const place = (split: SplitName, pane: PaneName) => (split === 'rows2' ? (pane === 'left' ? 'top' : 'bottom') : pane);

/** The text with its first letter capitalized. */
export const upper = (text: string) => text[0].toUpperCase() + text.slice(1);

/** "left pane", "screen 3", or just "pane" while there is one. */
export const paneText = (split: SplitName, pane: PaneName) =>
  numbered(split) ? `screen ${number(pane)}` : split === 'one' ? 'pane' : `${place(split, pane)} pane`;
export const paneTitle = (split: SplitName, pane: PaneName) => upper(paneText(split, pane));
/** The same in a sentence: "the left pane", "screen 3". */
export const thePane = (split: SplitName, pane: PaneName) => (numbered(split) ? paneText(split, pane) : `the ${paneText(split, pane)}`);
/** L, R, T, B, or its number. */
export const paneLetter = (split: SplitName, pane: PaneName) => (numbered(split) ? String(number(pane)) : place(split, pane)[0].toUpperCase());
