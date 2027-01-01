// A made-up child's last few days, as the server tells of them.
import { addDays, dateAt, HOUR_MS, spans, spread, type Zone } from '../../server/worker/family-time';
import type { DayHours, ReadVisit, Sites } from '../../server/worker/history';

export const zones: Zone[] = [{ fromMs: 0, name: 'America/Los_Angeles' }];
const MIN = 60_000;
const SITES = ['poki.com', 'youtube.com', 'scratch.mit.edu'];
/** Days ago, hour, minutes, site, path, title. */
const DID: [number, number, number, number, string | null, string | null][] = [
  [0, 9.1, 24, 0, 'en/g/tetris', 'Tetris - Play on Poki'],
  [0, 8.6, 18, 1, 'watch?v=aqz-KE-bpKQ', 'How volcanoes work'],
  [0, 8.5, 1, 1, null, null],
  [1, 19, 41, 2, 'projects/10128407', 'Paper Minecraft on Scratch, a remix with a very long name that goes on past the end of the line'],
  [1, 17.2, 35, 0, 'en/g/subway-surfers', 'Subway Surfers'],
  [1, 17, 0.4, 0, 'en', null],
];
const today = dateAt(zones, Date.now());

export const visits: ReadVisit[] = DID.map(([ago, hour, minutes, site, path, title], n) => {
  const startedMs = spans(zones, addDays(today, -ago), today)[0]![0] + hour * HOUR_MS;
  return {
    startedMs, deviceId: 1, visitId: DID.length - n, lastMs: startedMs + minutes * MIN, activeMs: minutes * MIN,
    site: { id: site + 1, domain: SITES[site]! }, url: path === null ? null : `https://${SITES[site]}/${path}`, title,
  };
});

/** Time over the last so many days, as the server adds it up. */
export function lastDays(days: number): { time: Sites; hours: DayHours[] } {
  const those = visits.filter((visit) => dateAt(zones, visit.startedMs) >= addDays(today, 1 - days));
  const sites = SITES.map((domain, n) => {
    const here = those.filter((visit) => visit.site.id === n + 1);
    return { id: n + 1, domain, visits: here.length, activeMs: here.reduce((sum, visit) => sum + visit.activeMs, 0) };
  });
  const hours = new Map<string, number[]>();
  for (const { startedMs, lastMs, activeMs } of those) {
    const date = dateAt(zones, startedMs);
    const ms = hours.get(date) ?? Array<number>(24).fill(0);
    hours.set(date, ms);
    spread(zones, startedMs, lastMs, activeMs, (hour, part) => (ms[hour]! += part));
  }
  return {
    time: { totalMs: those.reduce((sum, visit) => sum + visit.activeMs, 0), sites: sites.filter((site) => site.visits).sort((a, b) => b.activeMs - a.activeMs) },
    hours: [...hours].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, ms]) => ({ date, ms })),
  };
}
