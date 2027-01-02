// The icons of the pages a child sees. Each means one thing wherever it is,
// for a child who doesn't read yet.

const LINES = {
  ask: '<path d="M7 11V5.5a1.5 1.5 0 0 1 3 0V10m0-5.5v-1a1.5 1.5 0 0 1 3 0V10m0-5a1.5 1.5 0 0 1 3 0v6m0-3.5a1.5 1.5 0 0 1 3 0V15a6.5 6.5 0 0 1-6.5 6.5c-2.6 0-4.2-1-5.5-3L4 14.2a1.6 1.6 0 0 1 2.6-1.8L8 14"/>',
  waiting: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  blocked: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  timeUp: '<path d="M6.5 3.5h11m-11 17h11M8 3.5v3c0 2.5 4 4 4 5.5s-4 3-4 5.5v3m8-17v3c0 2.5-4 4-4 5.5s4 3 4 5.5v3"/>',
  bedtime: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
  someone: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5c.5-3.5 3-5.5 6.5-5.5s6 2 6.5 5.5M15.5 4.8a3.5 3.5 0 0 1 0 6.4m2 3.2c2.2.8 3.6 2.6 4 5.1"/>',
  yes: '<circle cx="12" cy="12" r="8.5"/><path d="m8 12.3 2.8 2.7L16 9.5"/>',
  no: '<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>',
  back: '<path d="M20 12H5m6-7-7 7 7 7"/>',
  again: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.4M20 4v5.4h-5.4"/>',
  unsure: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1.1.8-1.1 1.7M12 16.4v.1"/>',
  activities: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/>',
};
export type IconName = keyof typeof LINES;

export const icon = (name: IconName) =>
  `<svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LINES[name]}</svg>`;

const HALF = 'M0 6A6 6 0 0 1 12 6V11A3 3 0 0 0 15 14H19V20.0627A8 8 0 0 0 12 28V40H6A6 6 0 0 1 0 34Z';
/** Bounce House's own mark, as in app/src-tauri/icons/source.svg: only ever the way to the start page. */
export const HOME_ICON = `<svg class="home-icon" viewBox="0 0 40 40" aria-hidden="true"><path fill="#FF4A4D" d="${HALF}"/><path fill="#4C8DFF" transform="translate(40 0) scale(-1 1)" d="${HALF}"/><path fill="#FFBE0B" d="M14 28A6 6 0 0 1 26 28V40H14Z"/></svg>`;
/** What that way is called. */
export const HOME = 'Pick something else';
