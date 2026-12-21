import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type Route = 'off' | 'left' | 'right' | 'both';
export type PaneName = 'left' | 'right';

export interface PadSummary {
  id: number;
  name: string;
  route: Route;
}

export type Category = 'candy' | 'veggies';

/** Something's category: its own, when a parent picked one, or else what it inherits. */
export interface CategoryChoice {
  own: Category | null;
  inherited: Category;
}

export interface PaneState {
  url: string;
  /** The pane's profile: a CSS hex color and a one-character avatar. */
  color: string;
  avatar: string;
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
}

export interface ToolbarState {
  pads: PadSummary[];
  left: PaneState;
  right: PaneState;
  /** The category of an app without its own, and each category's daily limit. */
  categories: { default: Category; limits: Record<Category, number | null> };
}

export const getState = () => invoke<ToolbarState>('get_state');
export const setRoute = (pad: number, route: Route) => invoke<void>('set_route', { pad, route });
export const navigate = (pane: PaneName, address: string) => invoke<void>('navigate', { pane, address });
export const paneHistory = (pane: PaneName, action: 'back' | 'forward' | 'reload') =>
  invoke<void>('pane_history', { pane, action });
export const pageTitle = (pane: PaneName) => invoke<string>('page_title', { pane });
export const addApp = (pane: PaneName) => invoke<void>('add_app', { pane });
export const removeApp = (pane: PaneName) => invoke<void>('remove_app', { pane });
export const setProfile = (pane: PaneName, look: { color?: string; avatar?: string }) => invoke<void>('set_profile', { pane, ...look });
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
