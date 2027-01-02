// The family's days and hours, and a child's time in them.
import { expect, test } from 'vitest';
import { addDays, dateAt, HOUR_MS, spans, spread, type Zone } from '../worker/family-time.ts';
import { Family, randomCode } from '../worker/family.ts';
import { nodeStorage } from '../worker/local-families.ts';

const at = (iso: string) => Date.parse(iso);
const zones = (...rows: [number, string][]): Zone[] => rows.map(([fromMs, name]) => ({ fromMs, name }));
const LA = zones([0, 'America/Los_Angeles']);

test('a day is as long as the family’s clocks make it', () => {
  const length = (date: string, where = LA) => spans(where, date, date).map(([start, end]) => (end - start) / HOUR_MS);
  expect(spans(LA, '2026-12-31', '2026-12-31')).toEqual([[at('2026-12-31T08:00:00Z'), at('2027-01-01T08:00:00Z')]]);
  expect(length('2026-03-08')).toEqual([23]);
  expect(length('2026-11-01')).toEqual([25]);
  // Here clocks go forward at midnight, so the day starts at 1:00.
  expect(length('2026-09-06', zones([0, 'America/Santiago']))).toEqual([23]);
  expect(spans(zones([0, 'Asia/Kathmandu']), '2026-05-01', '2026-05-01')[0]![0]).toBe(at('2026-04-30T18:15:00Z'));
  expect([dateAt(LA, at('2026-12-31T07:59:59.999Z')), dateAt(LA, at('2026-12-31T08:00:00Z'))]).toEqual(['2026-12-30', '2026-12-31']);
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});

test('a family that flew west has one date twice, and both are that day', () => {
  // They leave New York at half past midnight, when it is still the day before in Los Angeles.
  const moved = at('2026-07-02T04:30:00Z');
  const both = zones([0, 'America/New_York'], [moved, 'America/Los_Angeles']);
  expect(spans(both, '2026-07-01', '2026-07-01')).toEqual([
    [at('2026-07-01T04:00:00Z'), at('2026-07-02T04:00:00Z')],
    [moved, at('2026-07-02T07:00:00Z')],
  ]);
});

test('time is spread evenly over the hours it was in', () => {
  const hours: Record<number, number> = {};
  // From 7:30 to 9:30 in Kathmandu, which is 5:45 ahead.
  spread(zones([0, 'Asia/Kathmandu']), at('2026-05-01T01:45:00Z'), at('2026-05-01T03:45:00Z'), 1000, (hour, part) => (hours[hour] = (hours[hour] ?? 0) + part));
  expect(hours).toEqual({ 7: 250, 8: 500, 9: 250 });
});

test('a child’s time by site and by hour, which a new time zone moves', () => {
  const now = at('2026-07-10T12:00:00Z');
  const one = new Family(nodeStorage(), () => now, 'secret');
  const tokenHash = randomCode(32);
  one.join({ tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known: [], timeZone: 'America/Los_Angeles' });
  const mia = one.addChild('Mia')!;
  const visit = (id: number, site: string, start: string, minutes: number, unshared = minutes) => ({
    id, personId: mia, startedMs: at(start), lastMs: at(start) + minutes * 60_000, activeMs: minutes * 60_000, unsharedMs: unshared * 60_000, activityId: null, candyMs: 0, activityMs: 0,
    site, url: `https://${site}/`, title: null,
  });
  // 22:30 on the 8th, then two panes at once on the 9th from 17:45.
  one.takeVisits(tokenHash, [visit(1, 'poki.com', '2026-07-09T05:30:00Z', 20), visit(2, 'poki.com', '2026-07-10T00:45:00Z', 30), visit(3, 'youtube.com', '2026-07-10T00:45:00Z', 30, 0)]);
  const MIN = 60_000;
  expect(one.childSites(mia, { from: '2026-07-09', to: '2026-07-09' })).toMatchObject({
    totalMs: 30 * MIN, sites: [{ domain: 'poki.com', activeMs: 30 * MIN, visits: 1 }, { domain: 'youtube.com', activeMs: 30 * MIN, visits: 1 }],
  });
  expect(one.childSites(mia, { from: '2026-07-08', to: '2026-07-09' })).toMatchObject({ totalMs: 50 * MIN, sites: [{ domain: 'poki.com', visits: 2 }, {}] });
  const hours = one.childHours(mia, { from: '2026-07-01', to: '2026-07-31' })!;
  expect(hours.map(({ date, ms }) => [date, ms.flatMap((part, hour) => (part ? [[hour, part / MIN]] : []))])).toEqual([
    ['2026-07-08', [[22, 20]]], ['2026-07-09', [[17, 15], [18, 15]]],
  ]);
  one.setTimeZone('America/New_York');
  expect(one.childHours(mia, { from: '2026-07-01', to: '2026-07-31' })!.map(({ date }) => date)).toEqual(['2026-07-09']);
  expect(one.sync(tokenHash, { os: 'os', version: '1', rulesVersion: 0, changed: [] })).toMatchObject({ timeZones: [{ fromMs: 0, name: 'America/New_York' }] });
  expect(one.readVisits(tokenHash, mia, null, null, { from: '2026-07-09', to: '2026-07-09' })).toMatchObject({ time: { totalMs: 50 * MIN } });
  const [dana] = one.people([]);
  expect([one.childSites(dana!.id, { from: '2026-07-09', to: '2026-07-09' }), one.childVisits(99, null, null)]).toEqual([null, null]);
});
