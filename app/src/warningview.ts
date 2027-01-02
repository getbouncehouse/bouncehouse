// The strip over a pane that says play stops soon. It closes by itself.

import { icon } from './icons';

/** What it says, from the address app/src-tauri/src/cover.rs opens it at. */
export function warningText(search: string): string {
  const query = new URLSearchParams(search);
  const minutes = Number(query.get('minutes')) === 1 ? '1 minute' : `${Number(query.get('minutes'))} minutes`;
  const kind = query.get('kind');
  if (kind === 'bedtime') return `Bedtime in ${minutes}`;
  if (kind === 'day') return `${minutes} left today`;
  return `${minutes} of ${kind === 'candy' ? 'candy' : query.get('name')} left`;
}

export function showWarning(root: HTMLElement, search: string) {
  root.innerHTML = `${icon(new URLSearchParams(search).get('kind') === 'bedtime' ? 'bedtime' : 'timeUp')}<p role="status"></p>`;
  root.querySelector('p')!.textContent = warningText(search);
}
