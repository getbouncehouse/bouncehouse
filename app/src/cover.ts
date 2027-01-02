import './cover.css';
import { invoke } from '@tauri-apps/api/core';
import { showCover, type Told } from './coverview';

window.__bouncehouseRefresh = showCover(document.getElementById('cover')!, {
  read: () => invoke<Told | null>('cover_page'),
  ask: () => invoke<void>('cover_ask'),
  start: () => invoke<void>('cover_start'),
  leave: () => invoke<void>('cover_leave'),
});
