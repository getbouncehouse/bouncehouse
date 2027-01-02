import './blocked.css';
import { invoke } from '@tauri-apps/api/core';
import { showBlocked, type Told } from './blockedview';

window.__bouncehouseRefresh = showBlocked(document.getElementById('blocked')!, location.search, {
  read: () => invoke<Told | null>('blocked_page'),
  ask: () => invoke<void>('ask_for_page'),
});
