import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type Route = 'off' | 'left' | 'right' | 'both';
export type PaneName = 'left' | 'right';

export interface PadSummary {
  id: number;
  name: string;
  route: Route;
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
}

export interface ToolbarState {
  pads: PadSummary[];
  left: PaneState;
  right: PaneState;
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
