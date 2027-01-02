// What a family does as days pass, on Node's SQLite with a clock of its own.
import { expect, test } from 'vitest';
import { Family, MOST_PEOPLE, randomCode } from '../worker/family.ts';
import { nodeStorage } from '../worker/local-families.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const timeZone = 'America/Los_Angeles';

function family() {
  const clock = { ms: 100 * DAY };
  const one = new Family(nodeStorage(), () => clock.ms);
  const tokenHash = randomCode(32);
  const joined = one.join({
    tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known: [], timeZone,
  });
  if (joined.state !== 'joined') throw new Error(joined.state);
  return { one, clock, tokenHash, you: joined.you };
}

test('a request ends after 7 days, and the admins’ emails have a daily limit', () => {
  const { one, clock, tokenHash } = family();
  const notified = Array.from({ length: 12 }, (_, n) => {
    const asked = one.request(tokenHash, `Child ${n}`, null);
    const [request] = one.overview([]).requests;
    one.answer(request!.id, false);
    return asked.state === 'ok' && asked.notify;
  });
  expect(notified).toEqual([...Array(10).fill(true), false, false]);
  clock.ms += DAY;
  expect(one.request(tokenHash, 'Leo', null)).toMatchObject({ notify: true });
  clock.ms += 7 * DAY + 1;
  expect(one.overview([]).requests).toEqual([]);
});

test('a child and an adult asked for by the same words are two requests', () => {
  const { one, tokenHash } = family();
  one.request(tokenHash, 'alex@example.test', null);
  one.request(tokenHash, 'Alex', 'alex@example.test');
  expect(one.overview([]).requests).toHaveLength(2);
});

test('an approved adult can be tried again but not refused, until invited', () => {
  const { one, tokenHash } = family();
  one.request(tokenHash, 'Alex', 'alex@example.test');
  const { id } = one.overview([]).requests[0]!;
  one.invited(id);
  expect(one.answer(id, true)).toMatchObject({ state: 'invite' });
  expect(one.answer(id, false)).toEqual({ state: 'gone' });
  expect(one.answer(id, true)).toMatchObject({ state: 'invite' });
  one.invited(id);
  expect(one.answer(id, true)).toEqual({ state: 'gone' });
});

test('a removed adult stays removed, though a page that listed them loads late', () => {
  const { one, you } = family();
  const both = [{ id: 1, name: 'Dana' }, { id: 2, name: 'Alex' }];
  expect(one.people(both)).toHaveLength(2);
  expect(one.removeAdult(2)).toBe(true);
  expect(one.people(both).map((person) => person.name)).toEqual(['Dana']);
  expect(one.overview(both).people).toHaveLength(1);
  // Nor does a computer they were joining get in.
  const late = one.join({
    tokenHash: randomCode(32), name: 'Laptop', os: 'os', version: '1', adult: both[1]!, you: null, children: [], changed: [], known: [you], timeZone,
  });
  expect(late).toEqual({ state: 'changed' });
  expect(one.overview([]).computers).toHaveLength(1);
  // Invited again, they are a new adult.
  expect(one.people([both[0]!, { id: 3, name: 'Alex' }])).toHaveLength(2);
});

test('an approval to open a profile ends after 10 minutes', () => {
  const { one, clock, tokenHash, you } = family();
  const asked = one.askToOpen(tokenHash, you);
  if (asked.state !== 'ok') throw new Error(asked.state);
  expect(one.opening(1, asked.code, true)).not.toBeNull();
  clock.ms += 10 * 60_000 + 1;
  expect(one.checkOpening(tokenHash, asked.code)).toEqual({ state: 'gone' });
});

test('a sync with no news writes nothing, and asking about no family stores nothing', () => {
  const storage = nodeStorage();
  const changes = () => storage.sql.exec('SELECT total_changes() AS n').toArray()[0]!.n;
  const nobody = new Family(storage);
  expect(nobody.sync(randomCode(32), { os: 'os', version: '1', rulesVersion: 0, changed: [] })).toEqual({ state: 'unknown' });
  expect(storage.sql.exec('SELECT count(*) AS n FROM sqlite_master').toArray()[0]!.n).toBe(0);
  const clock = { ms: 100 * DAY };
  const one = new Family(storage, () => clock.ms);
  const tokenHash = randomCode(32);
  const joined = one.join({ tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known: [], timeZone });
  if (joined.state !== 'joined') throw new Error(joined.state);
  const before = changes();
  clock.ms += 60_000;
  one.sync(tokenHash, { os: 'os', version: '1', rulesVersion: 0, changed: joined.people });
  expect(changes()).toBe(before);
  clock.ms += HOUR;
  one.sync(tokenHash, { os: 'os', version: '1', rulesVersion: 0, changed: [] });
  expect(changes()).toBe((before as number) + 1);
});

test('a removed child’s number is never used again', () => {
  const { one } = family();
  const first = one.addChild('Sam')!;
  expect(one.removeChild(first)).toBe(true);
  expect(one.addChild('Leo')).toBeGreaterThan(first);
});

test('a full family takes nobody more, until there is room', () => {
  const { one, tokenHash } = family();
  const join = (children: number) => one.join({
    tokenHash: randomCode(32), name: 'Laptop', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, changed: [],
    children: Array.from({ length: children }, () => ({ playerKey: randomCode(), name: 'Mia', avatar: '🦄', color: 1 })),
    known: one.people([]).map((person) => person.id), timeZone,
  });
  while (one.people([]).length < MOST_PEOPLE - 1) one.addChild('Sam');
  expect(join(2)).toEqual({ state: 'full' });
  expect(one.people([])).toHaveLength(MOST_PEOPLE - 1);
  expect(join(1)).toMatchObject({ state: 'joined' });
  expect(one.addChild('Leo')).toBeNull();
  // A computer still joins, adding nobody.
  expect(join(0)).toMatchObject({ state: 'joined' });
  one.request(tokenHash, 'Leo', null);
  const [request] = one.overview([]).requests;
  expect(one.answer(request!.id, true)).toEqual({ state: 'full' });
  // An adult's request is not left approved, which could no longer be refused.
  one.request(tokenHash, 'Alex', 'alex@example.test');
  const adult = one.overview([]).requests.at(-1)!;
  expect(one.answer(adult.id, true)).toEqual({ state: 'full' });
  expect(one.answer(adult.id, false)).toEqual({ state: 'done' });
  one.removeChild(one.people([]).at(-1)!.id);
  expect(one.answer(request!.id, true)).toEqual({ state: 'done' });
});

test('a family keeps the time zone of the computer that started it, and each answer says the time', () => {
  const { one, clock, tokenHash, you } = family();
  const timeZones = [{ fromMs: 0, name: timeZone }];
  const second = one.join({
    tokenHash: randomCode(32), name: 'Laptop', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known: [you],
    timeZone: 'Europe/Paris',
  });
  expect(second).toMatchObject({ state: 'joined', nowMs: clock.ms, timeZones });
  clock.ms += 5;
  expect(one.sync(tokenHash, { os: 'os', version: '1', rulesVersion: 0, changed: [] })).toMatchObject({ nowMs: clock.ms, timeZones });
});
