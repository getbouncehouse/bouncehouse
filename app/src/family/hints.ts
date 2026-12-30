// What tells an adult whose a profile was, in words.
const DAY = 24 * 60 * 60_000;

/** When a profile was last played, by the calendar here. */
export function playedText(playedMs: number | null, now: number): string {
  if (playedMs === null) return 'Never played';
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  // Rounded, since a day is 23 or 25 hours when the clocks change.
  const days = Math.max(0, Math.round((midnight(now) - midnight(playedMs)) / DAY));
  if (days === 0) return 'Played today';
  if (days === 1) return 'Played yesterday';
  if (days < 14) return `Played ${days} days ago`;
  if (days < 60) return `Played ${Math.floor(days / 7)} weeks ago`;
  return `Played in ${new Date(playedMs).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`;
}

export const savesText = (saves: number) => (saves === 0 ? 'no saves' : saves === 1 ? '1 save' : `${saves} saves`);

/** Time on a site, to the minute. */
export function timeText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [h, min] = [Math.floor(minutes / 60), minutes % 60];
  return [h > 0 && `${h} h`, min > 0 && `${min} min`].filter(Boolean).join(' ');
}
