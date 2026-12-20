import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type Route = 'off' | 'left' | 'right' | 'both';
export type PaneName = 'left' | 'right';

export interface PadSummary {
  id: number;
  name: string;
  route: Route;
}

export interface ToolbarState {
  pads: PadSummary[];
  left: { url: string };
  right: { url: string };
}

export const getState = () => invoke<ToolbarState>('get_state');
export const setRoute = (pad: number, route: Route) => invoke<void>('set_route', { pad, route });
export const navigate = (pane: PaneName, address: string) => invoke<void>('navigate', { pane, address });
export const paneHistory = (pane: PaneName, action: 'back' | 'forward' | 'reload') =>
  invoke<void>('pane_history', { pane, action });
export const onState = (handler: (state: ToolbarState) => void): Promise<UnlistenFn> =>
  listen<ToolbarState>('state', (event) => handler(event.payload));
