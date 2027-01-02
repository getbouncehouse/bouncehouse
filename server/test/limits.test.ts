// What limits a family's children, and what their computers hear of each
// other's time, on Node's SQLite with a clock of its own.
import { expect, test } from 'vitest';
import { Family, randomCode } from '../worker/family.ts';
import type { SentVisit } from '../worker/history.ts';
import { KIND, type LimitOf } from '../worker/limits.ts';
import { nodeStorage } from '../worker/local-families.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ZONE = 'America/Los_Angeles';

function family(at = '2027-01-04T15:00:00-08:00') {
  const clock = { ms: Date.parse(at) };
  const one = new Family(nodeStorage(), () => clock.ms, 'a-test-secret');
  const join = (known: number[]) => {
    const tokenHash = randomCode(32);
    const joined = one.join({ tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known, timeZone: ZONE });
    if (joined.state !== 'joined') throw new Error(joined.state);
    return { tokenHash, you: joined.you };
  };
  const { tokenHash: den, you: dana } = join([]);
  const [mia, leo] = [one.addChild('Mia')!, one.addChild('Leo')!];
  const { tokenHash: attic } = join([dana, mia, leo]);
  const sync = (tokenHash: string, rulesVersion = 0) => {
    const answer = one.sync(tokenHash, { os: 'os', version: '1', changed: [], rulesVersion });
    if (answer.state !== 'ok') throw new Error(answer.state);
    return answer;
  };
  const [poki, math] = [true, false].map((isCandy) => one.saveActivity(null, { name: 'A', startUrl: 'https://a.example/', places: ['a.example'], isCandy, children: null }) as number) as [number, number];
  /** A visit that has just counted this many minutes, all of it toward the day. */
  const visit = (id: number, minutes: number, change: Partial<SentVisit> = {}): SentVisit => ({
    id, personId: mia, startedMs: clock.ms - minutes * MINUTE, lastMs: clock.ms, activeMs: minutes * MINUTE, unsharedMs: minutes * MINUTE,
    activityId: null, candyMs: minutes * MINUTE, activityMs: 0, site: 'a.example', url: 'https://a.example/', title: null, ...change,
  });
  return { one, clock, dana, mia, leo, den, attic, join, sync, poki, math, visit };
}

test('a limit is for every child or for one, and goes with its activity or its child', () => {
  const { one, sync, den, dana, mia, leo, poki } = family();
  const day: LimitOf = { personId: null, kind: KIND.day, activityId: null };
  const version = sync(den).rules!.version;
  expect(one.saveLimit(day, { schoolMs: HOUR, weekendMs: null })).toBe('ok');
  // Set again, it is the same one.
  one.saveLimit(day, { schoolMs: 2 * HOUR, weekendMs: null });
  one.saveLimit({ ...day, personId: mia }, { schoolMs: null, weekendMs: null });
  one.saveLimit({ personId: leo, kind: KIND.activity, activityId: poki }, { schoolMs: 0, weekendMs: 0 });
  one.saveBedtime(null, { school: { from: 480, until: 1140 }, weekend: null });
  one.saveBedtime(leo, { school: null, weekend: null });
  one.setWeekend(96);
  const { rules } = sync(den, version);
  expect(rules).toMatchObject({
    version: version + 7,
    limits: [
      { ...day, schoolMs: 2 * HOUR, weekendMs: null },
      { ...day, personId: mia, schoolMs: null, weekendMs: null },
      { personId: leo, kind: KIND.activity, activityId: poki, schoolMs: 0, weekendMs: 0 },
    ],
    bedtimes: [{ personId: null, school: { from: 480, until: 1140 }, weekend: null }, { personId: leo, school: null, weekend: null }],
    weekend: 96,
    extra: [],
  });
  const gone = [
    one.saveLimit({ ...day, personId: dana }, null), one.saveLimit({ ...day, personId: 99 }, null),
    one.saveLimit({ personId: null, kind: KIND.activity, activityId: 99 }, null), one.saveBedtime(dana, null), one.giveTime(dana, 15, 1),
  ];
  expect(new Set(gone)).toEqual(new Set(['gone']));
  expect(sync(den, rules!.version).rules).toBeNull();

  one.saveLimit({ ...day, personId: mia }, null);
  one.saveBedtime(null, null);
  one.removeActivity(poki);
  expect(one.limits()).toMatchObject({ limits: [{ personId: null }], bedtimes: [{ personId: leo }] });
  one.removeChild(leo);
  expect(one.limits().bedtimes).toEqual([]);
});

test('time given is added to what has not ended, and is given again from now once it has', () => {
  const { one, clock, mia, leo } = family('2027-01-04T19:45:00-08:00');
  const now = clock.ms;
  expect(one.giveTime(mia, 30, 1)).toEqual({ untilMs: now + 30 * MINUTE });
  clock.ms += 20 * MINUTE;
  expect(one.giveTime(mia, 30, 1)).toEqual({ untilMs: now + HOUR });
  expect(one.limits().extra).toEqual([{ personId: mia, givenMs: now + 20 * MINUTE, untilMs: now + HOUR }]);
  clock.ms = now + 2 * HOUR;
  one.giveTime(leo, 60, 1);
  expect(one.giveTime(mia, 15, 1)).toEqual({ untilMs: clock.ms + 15 * MINUTE });
  expect(one.limits().extra).toMatchObject([{ personId: mia, givenMs: clock.ms }, { personId: leo }]);
});

test('a computer hears what the others counted today, and never its own', () => {
  const { one, clock, sync, den, attic, mia, leo, poki, math, visit } = family();
  expect(sync(den).counted).toEqual([]);
  one.takeVisits(den, [visit(1, 10, { activityId: poki, activityMs: 10 * MINUTE }), visit(2, 5, { activityId: math, candyMs: 0, activityMs: 5 * MINUTE })]);
  one.takeVisits(attic, [visit(1, 7, { unsharedMs: 3 * MINUTE, activityId: poki, activityMs: 4 * MINUTE }), visit(2, 2, { personId: leo })]);
  expect(sync(den).counted).toEqual([
    { personId: mia, dayMs: 3 * MINUTE, candyMs: 7 * MINUTE, activities: [{ id: poki, ms: 4 * MINUTE }] },
    { personId: leo, dayMs: 2 * MINUTE, candyMs: 2 * MINUTE, activities: [] },
  ]);
  const fromDen = [{ personId: mia, dayMs: 15 * MINUTE, candyMs: 10 * MINUTE, activities: [{ id: poki, ms: 10 * MINUTE }, { id: math, ms: 5 * MINUTE }] }];
  expect(sync(attic).counted).toEqual(fromDen);
  // Sent again, as after a lost answer, it counts once; and more of it counts as more.
  one.takeVisits(den, [visit(1, 10, { activityId: poki, activityMs: 10 * MINUTE })]);
  expect(sync(attic).counted).toEqual(fromDen);
  const startedMs = clock.ms - 10 * MINUTE;
  clock.ms += 2 * MINUTE;
  one.takeVisits(den, [visit(1, 12, { startedMs, activityId: poki, activityMs: 12 * MINUTE })]);
  expect(sync(attic).counted).toMatchObject([{ dayMs: 17 * MINUTE, candyMs: 12 * MINUTE, activities: [{ ms: 12 * MINUTE }, { ms: 5 * MINUTE }] }]);
  // Without its activity, it was time of the day and of candy still.
  one.removeActivity(poki);
  one.takeVisits(den, [visit(3, 1, { activityId: poki, activityMs: MINUTE })]);
  expect(sync(attic).counted).toMatchObject([{ dayMs: 18 * MINUTE, candyMs: 13 * MINUTE, activities: [{ id: math }] }]);
});

test('what others counted is of the family’s day, which begins at its midnight', () => {
  const { one, clock, sync, den, attic, mia, visit } = family('2027-01-04T23:58:00-08:00');
  one.takeVisits(den, [visit(1, 30)]);
  expect(sync(attic)).toMatchObject({ nowMs: clock.ms, counted: [{ dayMs: 30 * MINUTE }] });
  // A visit ends with its day, and is sent late.
  clock.ms += 3 * MINUTE;
  expect(sync(attic).counted).toEqual([]);
  one.takeVisits(den, [visit(2, 1), visit(1, 32, { startedMs: clock.ms - 33 * MINUTE, lastMs: clock.ms - MINUTE })]);
  expect(sync(attic).counted).toEqual([{ personId: mia, dayMs: MINUTE, candyMs: MINUTE, activities: [] }]);
});

test('a computer that joined again hears what it counted before, as it kept none of it', () => {
  const { one, sync, join, den, dana, mia, leo, visit } = family();
  one.takeVisits(den, [visit(1, 30)]);
  one.removeComputer(1);
  const { tokenHash } = join([dana, mia, leo]);
  expect(sync(tokenHash).counted).toMatchObject([{ personId: mia, dayMs: 30 * MINUTE }]);
});

test('one ask for more time waits at a time, the first answer stands, and it ends with the day', () => {
  const { one, clock, sync, den, attic, mia, leo } = family('2027-01-04T19:45:00-08:00');
  expect(one.askForTime(den, 99)).toEqual({ state: 'gone' });
  const version = sync(attic).rules!.version;
  expect(one.askForTime(den, mia)).toEqual({ state: 'ok', notify: { child: 'Mia', computer: 'PC' } });
  // Pressed again, or on another computer, it is the same ask.
  expect(one.askForTime(attic, mia)).toEqual({ state: 'ok', notify: null });
  expect(sync(attic, version).rules!.timeAsks).toEqual([{ personId: mia, askedMs: clock.ms, isAllowed: null, message: null, saidBy: null }]);
  const [first] = one.overview([]).timeAsks;
  expect(one.answerTimeAsk(first!.id, { yes: false, message: 'Dinner first.' }, 1)).toEqual({ untilMs: null });
  expect(one.answerTimeAsk(first!.id, { yes: true, minutes: 30 }, 1)).toBe('gone');
  expect(sync(den).rules).toMatchObject({ extra: [], timeAsks: [{ isAllowed: false, message: 'Dinner first.', saidBy: 'Dana' }] });

  // Another child's asks are their own; and time given unasked is a yes.
  one.askForTime(den, leo);
  one.askForTime(den, mia);
  one.giveTime(mia, 15, 1);
  expect(sync(den).rules).toMatchObject({ extra: [{ personId: mia }], timeAsks: [{ personId: mia, isAllowed: true, message: null, saidBy: 'Dana' }, { personId: leo, isAllowed: null }] });
  one.askForTime(den, mia);
  const waits = one.overview([]).timeAsks.find((ask) => ask.childId === mia)!;
  expect(one.answerTimeAsk(waits.id, { yes: true, minutes: 30 }, 1)).toEqual({ untilMs: clock.ms + 45 * MINUTE });
  // Three were emailed: the fourth stands without.
  expect(one.askForTime(den, mia)).toEqual({ state: 'ok', notify: null });
  expect(one.overview([]).timeAsks).toHaveLength(2);

  const [late] = one.overview([]).timeAsks;
  clock.ms = Date.parse('2027-01-05T00:00:00-08:00');
  expect(one.answerTimeAsk(late!.id, { yes: true, minutes: 15 }, 1)).toBe('gone');
  expect(one.overview([]).timeAsks).toEqual([]);
  expect(one.forgetAt()).toBeNull();
  expect(one.askForTime(den, mia)).toMatchObject({ notify: { child: 'Mia' } });
  expect(one.forgetAt()).toBe(clock.ms + 24 * HOUR);
});

test('what an adult says to a child is sealed', () => {
  const storage = nodeStorage();
  const one = new Family(storage, () => Date.parse('2027-01-04T12:00:00Z'), 'a-test-secret');
  const tokenHash = randomCode(32);
  one.join({ tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known: [], timeZone: 'UTC' });
  one.askForTime(tokenHash, one.addChild('Mia')!);
  one.answerTimeAsk(one.overview([]).timeAsks[0]!.id, { yes: false, message: 'Dinner first.' }, 1);
  const [row] = storage.sql.exec('SELECT message FROM time_ask').toArray();
  expect(Buffer.from(row!.message as ArrayBuffer).toString('latin1')).not.toContain('Dinner');
});

test('an adult sees what each child has used today, on every computer', () => {
  const { one, clock, den, attic, mia, leo, poki, visit } = family();
  one.takeVisits(den, [visit(1, 20, { activityId: poki, activityMs: 20 * MINUTE })]);
  one.takeVisits(attic, [visit(1, 10), visit(2, 5, { personId: leo, candyMs: 0 })]);
  expect(one.limits().used).toEqual([
    { personId: mia, dayMs: 30 * MINUTE, candyMs: 30 * MINUTE, activities: [{ id: poki, ms: 20 * MINUTE }] },
    { personId: leo, dayMs: 5 * MINUTE, candyMs: 0, activities: [] },
  ]);
  clock.ms += 24 * HOUR;
  expect(one.limits().used).toEqual([]);
});
