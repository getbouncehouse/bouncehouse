// The family's days and hours, from its time zones. Nothing stored holds one.
// Contract: docs/specs/family-data.md -> "Time". The pages use it too.
export interface Zone {
  /** From this moment until the next one's. The first is from 0. */
  fromMs: number;
  name: string;
}

const MINUTE = 60_000;
export const HOUR_MS = 60 * MINUTE;
export const DAY_MS = 24 * HOUR_MS;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string) {
  let found = formats.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(zone, found);
  }
  return found;
}

/** What a clock in the zone says at a moment, as if it were UTC. */
function clock(zone: string, ms: number): number {
  const part = Object.fromEntries(format(zone).formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!) + (((ms % 1000) + 1000) % 1000);
}

/** The family's time zone at a moment. */
export const zoneAt = (zones: Zone[], ms: number): string => (zones.filter((zone) => zone.fromMs <= ms).at(-1) ?? zones[0])?.name ?? 'UTC';

const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The family's date at a moment, such as 2026-12-31. */
export const dateAt = (zones: Zone[], ms: number): string => dateOf(clock(zoneAt(zones, ms), ms));
/** A date some days later, or earlier. */
export const addDays = (date: string, days: number): string => dateOf(Date.parse(date) + days * DAY_MS);

/** The first moment in a zone that has this date, or a later one. */
function starts(date: string, zone: string): number {
  // No zone is as far as 15 hours from UTC, and a zone's date never goes back.
  let [before, after] = [Date.parse(date) - 15 * HOUR_MS, Date.parse(date) + 15 * HOUR_MS];
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (dateOf(clock(zone, middle)) >= date) after = middle;
    else before = middle;
  }
  return after;
}

/** Every moment with a date from `from` to `to`, both included: from each start until its end. */
export function spans(zones: Zone[], from: string, to: string): [start: number, end: number][] {
  return zones.flatMap(({ fromMs, name }, n): [number, number][] => {
    const start = Math.max(starts(from, name), n ? fromMs : -Infinity);
    const end = Math.min(starts(addDays(to, 1), name), zones[n + 1]?.fromMs ?? Infinity);
    return start < end ? [[start, end]] : [];
  });
}

/** Spreads `amount` evenly from one moment to another over the family's hours, 0 to 23. */
export function spread(zones: Zone[], start: number, end: number, amount: number, add: (hour: number, part: number) => void): void {
  for (let at = start; at < end; ) {
    const local = clock(zoneAt(zones, at), at);
    // Clocks change on a quarter of an hour, at the least.
    const next = Math.min(end, at + 15 * MINUTE - (local % (15 * MINUTE)));
    add(Math.floor(local / HOUR_MS) % 24, (amount * (next - at)) / (end - start));
    at = next;
  }
}

// --- In words, for a person ---

export function duration(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return 'Under a minute';
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

/** The time of day it was for the family, wherever this is read. */
export const timeOf = (zones: Zone[], ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { timeZone: zoneAt(zones, ms), hour: 'numeric', minute: '2-digit' });

export function recentDay(date: string, today: string): string {
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  return new Date(date).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}
