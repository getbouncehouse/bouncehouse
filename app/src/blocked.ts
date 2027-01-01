import './blocked.css';
import { invoke } from '@tauri-apps/api/core';
import { showBlocked } from './blockedview';

showBlocked(document.getElementById('blocked')!, location.search, {
  message: () => invoke<string | null>('blocked_message'),
  ask: () => invoke<void>('ask_for_page'),
});
