import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type Route = 'off' | 'left' | 'right' | 'both';
export type PaneName = 'left' | 'right';

export interface PadSummary {
  id: number;
  name: string;
  route: Route;
  /** Whether it is being a mouse in the panes it is routed to. */
  pointer: boolean;
}

export type Category = 'candy' | 'veggies';

/** Something's category: its own, when a parent picked one, or else what it inherits. */
export interface CategoryChoice {
  own: Category | null;
  inherited: Category;
}

/** A profile: a nickname, a CSS hex color and a one-character avatar. */
export interface ProfileSummary {
  id: string;
  nickname: string;
  color: string;
  avatar: string;
}

export interface PaneState {
  url: string;
  /** The ID of the profile this pane is on. */
  profile: string;
  /** The title of the app this pane's page is in, if it is in one. */
  app: string | null;
  /** Whether this pane's page, in no app, has asked to save here. */
  offered: boolean;
  /** The origin of that app, or of this pane's page. */
  origin: string | null;
  /** The category of the app this pane's page is in. */
  category: CategoryChoice | null;
  /** The title this pane's page asked a parent to allow. */
  request: string | null;
  /** The title this pane's page is playing: its category, its own daily limit and its category's, and what is left today of whichever is less. */
  playing: { name: string; category: CategoryChoice; ownLimitMs: number | null; categoryLimitMs: number | null; remainingMs: number | null } | null;
  /** Whether this pane is on a temporary profile, its own having failed to open. */
  temporary: boolean;
}

/** One thing that isn't working, written for a parent. */
export interface Problem {
  /** A stable code to search the issues for, like `BH-STORE-OPEN`. */
  code: string;
  /** The pane it is about, if one. */
  pane: PaneName | null;
  /** What isn't working, in a few words. */
  title: string;
  /** What still works, and what was kept. */
  body: string;
  /** What to paste into an issue. */
  details: string;
  /** The issue search for the code. */
  search: string;
}

export interface ToolbarState {
  pads: PadSummary[];
  /** Every profile, oldest first. */
  profiles: ProfileSummary[];
  left: PaneState;
  right: PaneState;
  /** The category of an app without its own, and each category's daily limit. */
  categories: { default: Category; limits: Record<Category, number | null> };
  /** False while the household store could not be opened: nothing is kept. */
  saving: boolean;
  /** What isn't working, oldest first. */
  problems: Problem[];
}

export const getState = () => invoke<ToolbarState>('get_state');
export const setRoute = (pad: number, route: Route) => invoke<void>('set_route', { pad, route });
/** Makes a pad a mouse in the panes it is routed to, or a pad again. */
export const setPointer = (pad: number, pointer: boolean) => invoke<void>('set_pointer', { pad, pointer });
export const navigate = (pane: PaneName, address: string) => invoke<void>('navigate', { pane, address });
export const paneHistory = (pane: PaneName, action: 'back' | 'forward' | 'reload') =>
  invoke<void>('pane_history', { pane, action });
export const pageTitle = (pane: PaneName) => invoke<string>('page_title', { pane });
export const addApp = (pane: PaneName) => invoke<void>('add_app', { pane });
export const removeApp = (pane: PaneName) => invoke<void>('remove_app', { pane });
/** Changes the profile a pane is on. */
export const setProfile = (pane: PaneName, edit: { nickname?: string; color?: string; avatar?: string }) =>
  invoke<void>('set_profile', { pane, ...edit });
/** Puts a pane on another profile. */
export const switchProfile = (pane: PaneName, profile: string) => invoke<void>('switch_profile', { pane, profile });
/** Makes a profile and puts a pane on it. */
export const addProfile = (pane: PaneName) => invoke<void>('add_profile', { pane });
export const onState = (handler: (state: ToolbarState) => void): Promise<UnlistenFn> =>
  listen<ToolbarState>('state', (event) => handler(event.payload));
export const allowTitle = (pane: PaneName, category: Category | null, limitMinutes: number | null) =>
  invoke<void>('allow_title', { pane, category, limitMinutes });
export const setTitleCategory = (pane: PaneName, category: Category | null) => invoke<void>('set_title_category', { pane, category });
export const setAppCategory = (pane: PaneName, category: Category | null) => invoke<void>('set_app_category', { pane, category });
export const setDefaultCategory = (category: Category) => invoke<void>('set_default_category', { category });
export const setCategoryLimit = (category: Category, limitMinutes: number | null) => invoke<void>('set_category_limit', { category, limitMinutes });
export const dismissTitle = (pane: PaneName) => invoke<void>('dismiss_title', { pane });
export const setTitleLimit = (pane: PaneName, limitMinutes: number | null) => invoke<void>('set_title_limit', { pane, limitMinutes });
export const disallowTitle = (pane: PaneName) => invoke<void>('disallow_title', { pane });
/** Makes the toolbar taller while it shows what isn't working. */
export const showReport = (open: boolean) => invoke<void>('show_report', { open });
/** Opens the issue search for a problem's code in the system browser. */
export const openIssueSearch = (code: string) => invoke<void>('open_issue_search', { code });
/** Puts a problem's details on the system clipboard. */
export const copyDetails = (problem: Problem) => invoke<void>('copy_details', { code: problem.code, pane: problem.pane });
