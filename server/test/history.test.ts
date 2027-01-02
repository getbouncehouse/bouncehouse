// A family's history, on Node's SQLite with a clock of its own.
import { expect, test } from 'vitest';
import { Family, randomCode } from '../worker/family.ts';
import { HistoryKey } from '../worker/history-key.ts';
import { ASK_MS, MOST_WAITING, type NewAsk } from '../worker/asks.ts';
import { KEPT_MS, REASON, type SentBlocked, type SentVisit, type VisitKey } from '../worker/history.ts';
import { nodeStorage } from '../worker/local-families.ts';

const DAY = 24 * 3_600_000;
const SECRET = 'a-test-secret';

function family(secret: string | undefined = SECRET) {
  const clock = { ms: 1000 * DAY };
  const storage = nodeStorage();
  const one = new Family(storage, () => clock.ms, secret);
  const join = (known: number[]) => {
    const tokenHash = randomCode(32);
    const joined = one.join({
      tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known, timeZone: 'UTC',
    });
    if (joined.state !== 'joined') throw new Error(joined.state);
    return { tokenHash, you: joined.you };
  };
  const { tokenHash, you } = join([]);
  const [mia, leo] = [one.addChild('Mia')!, one.addChild('Leo')!];
  const visit = (id: number, change: Partial<SentVisit> = {}): SentVisit => ({
    id, personId: mia, startedMs: clock.ms - 60_000, lastMs: clock.ms, activeMs: 50_000, unsharedMs: 40_000, activityId: null, candyMs: 0, activityMs: 0,
    site: 'poki.com', url: `https://poki.com/${id}`, title: `Game ${id}`, ...change,
  });
  const read = (personId = mia, before: VisitKey | null = null, site: number | null = null, token = tokenHash) => {
    const answer = one.readVisits(token, personId, site, before);
    if (answer.state !== 'ok') throw new Error(answer.state);
    return answer;
  };
  const count = (table: string) => storage.sql.exec(`SELECT count(*) AS n FROM ${table}`).toArray()[0]!.n;
  return { one, clock, storage, tokenHash, you, mia, leo, visit, read, count, join };
}

test('what one computer sends, every computer of the family reads', () => {
  const { one, tokenHash, mia, leo, visit, read, join, you } = family();
  expect(one.sync(tokenHash, { os: 'os', version: '1', rulesVersion: 0, changed: [] })).toMatchObject({ keepsHistory: true });
  expect(one.takeVisits(tokenHash, [visit(1), visit(2, { url: null, title: null })])).toEqual({ state: 'ok' });
  const other = join([you, mia, leo]);
  const { visits, before } = read(mia, null, null, other.tokenHash);
  expect(before).toBeNull();
  expect(visits).toMatchObject([
    { visitId: 2, site: { domain: 'poki.com' }, url: null, title: null },
    { visitId: 1, activeMs: 50_000, site: { domain: 'poki.com' }, url: 'https://poki.com/1', title: 'Game 1' },
  ]);
  expect(read(leo).visits).toEqual([]);
  expect(one.readVisits(tokenHash, you, null, null)).toEqual({ state: 'gone' });
  expect(one.readVisits(randomCode(32), mia, null, null)).toEqual({ state: 'unknown' });
  expect(one.takeVisits(randomCode(32), [visit(3)])).toEqual({ state: 'unknown' });
});

test('sent again a visit grows but never shrinks, and with no news nothing is written', () => {
  const { one, clock, storage, tokenHash, visit, read, count } = family();
  one.takeVisits(tokenHash, [visit(1)]);
  const changes = () => storage.sql.exec('SELECT total_changes() AS n').toArray()[0]!.n;
  const before = changes();
  one.takeVisits(tokenHash, [visit(1)]);
  one.takeVisits(tokenHash, [visit(1, { activeMs: 10_000, unsharedMs: 0, lastMs: clock.ms - 40_000 })]);
  expect(changes()).toBe(before);
  const startedMs = clock.ms - 60_000;
  clock.ms += 60_000;
  one.takeVisits(tokenHash, [visit(1, { startedMs, activeMs: 90_000, unsharedMs: 45_000, title: 'Renamed' })]);
  expect(read().visits).toMatchObject([{ startedMs, lastMs: clock.ms, activeMs: 90_000, title: 'Renamed' }]);
  expect([count('visit'), count('page'), count('site')]).toEqual([1, 1, 1]);
});

test('a visit it will not keep is dropped, and the rest are kept', () => {
  const { one, clock, tokenHash, you, visit, read, count } = family();
  const at = (startedMs: number) => ({ startedMs, lastMs: startedMs + 60_000 });
  const answer = one.takeVisits(tokenHash, [
    visit(1, { personId: you }), visit(2, { personId: 99 }), visit(3, at(clock.ms - KEPT_MS - 1)), visit(4, at(clock.ms + 2 * DAY)), visit(5),
  ]);
  expect(answer).toEqual({ state: 'ok' });
  expect(read().visits.map((one) => one.visitId)).toEqual([5]);
  expect(count('page')).toBe(1);
});

test('pages of visits skip none that began together, and can be of one site', () => {
  const { one, tokenHash, visit, read, mia } = family();
  const all = Array.from({ length: 250 }, (_, n) => visit(n + 1, { site: n % 50 ? 'poki.com' : 'youtube.com', url: `https://x.test/${n}` }));
  one.takeVisits(tokenHash, all);
  const seen: number[] = [];
  let before: VisitKey | null = null;
  do {
    const answer = read(mia, before);
    seen.push(...answer.visits.map((one) => one.visitId));
    before = answer.before;
  } while (before);
  expect(seen).toEqual(all.map((one) => one.id).reverse());
  const tube = read().visits.find((one) => one.site.domain === 'youtube.com')!.site.id;
  expect(read(mia, null, tube).visits).toHaveLength(5);
});

test('after 13 months a visit goes, then what only it named, and the next time is known', () => {
  const { one, clock, tokenHash, visit, count } = family();
  expect(one.forgetAt()).toBeNull();
  one.takeVisits(tokenHash, [visit(1)]);
  const first = clock.ms - 60_000;
  clock.ms += DAY;
  one.takeVisits(tokenHash, [visit(2, { site: 'youtube.com' })]);
  expect(one.forgetAt()).toBe(first + KEPT_MS);
  clock.ms = first + KEPT_MS + 1;
  one.forget();
  expect([count('visit'), count('page'), count('site')]).toEqual([1, 1, 1]);
  expect(one.forgetAt()).toBe(first + DAY + KEPT_MS);
  clock.ms += 2 * DAY;
  one.forget();
  expect([count('visit'), count('page'), count('site')]).toEqual([0, 0, 0]);
  expect(one.forgetAt()).toBeNull();
});

test('a removed child takes their history with them, and not a site someone else uses', () => {
  const { one, tokenHash, mia, leo, visit, read, count } = family();
  one.takeVisits(tokenHash, [visit(1), visit(2, { site: 'youtube.com' }), visit(3, { personId: leo })]);
  expect(one.removeChild(mia)).toBe(true);
  expect([count('visit'), count('page'), count('site')]).toEqual([1, 1, 1]);
  expect(read(leo).visits).toHaveLength(1);
});

test('nothing stored says what a child saw, and only the Worker’s secret opens it', () => {
  const { one, clock, storage, tokenHash, mia, visit } = family();
  one.takeVisits(tokenHash, [visit(1, { url: 'https://poki.com/tetris', title: 'Tetris' })]);
  for (const table of ['history_key', 'site', 'page', 'visit'])
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`).toArray())
      for (const value of Object.values(row))
        expect(value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : String(value)).not.toMatch(/poki|tetris/i);
  const again = new Family(storage, () => clock.ms, SECRET);
  expect(again.readVisits(tokenHash, mia, null, null)).toMatchObject({ visits: [{ title: 'Tetris' }] });
  expect(() => new Family(storage, () => clock.ms, 'another').readVisits(tokenHash, mia, null, null)).toThrow();
  // Without a secret nothing is taken, so a computer sends it again.
  const none = family('');
  expect(() => none.one.takeVisits(none.tokenHash, [none.visit(1)])).toThrow('HISTORY_SECRET');
  expect(none.count('visit')).toBe(0);
});

test('a sealed value opens only as what it is, and a digest tells kinds and families apart', () => {
  const [key, other] = [HistoryKey.make(), HistoryKey.make()];
  const sealed = key.seal('title', 'Tetris');
  expect(key.open('title', sealed)).toBe('Tetris');
  expect(key.seal('title', 'Tetris')).not.toEqual(sealed);
  expect(() => key.open('url', sealed)).toThrow();
  expect(() => other.open('title', sealed)).toThrow();
  expect(key.digest('domain', 'poki.com')).toEqual(key.digest('domain', 'poki.com'));
  expect(key.digest('domain', 'poki.com')).not.toEqual(key.digest('sign-in pages', 'poki.com'));
  expect(key.digest('domain', 'poki.com')).not.toEqual(other.digest('domain', 'poki.com'));
});

test('a blocked page is kept once, as many times as it was, and is forgotten as a visit is', () => {
  const { one, clock, storage, tokenHash, you, mia, count } = family();
  const block = one.saveBlock({ personId: null, place: 'roblox.com', message: null }, 1) as number;
  const blocked = (id: number, change: Partial<SentBlocked> = {}): SentBlocked => ({
    id, personId: mia, blockedMs: clock.ms - 1_000, site: 'roblox.com', url: 'https://roblox.com/', activityId: null, reason: REASON.block, blockId: block, times: 2, ...change,
  });
  const rows = () => storage.sql.exec('SELECT device_blocked_id AS id, block_id AS block, activity_id AS activity, times FROM blocked ORDER BY id').toArray();
  expect(one.takeBlocked(tokenHash, [
    blocked(1), blocked(2, { activityId: 99, blockId: 99 }), blocked(3, { personId: you }), blocked(4, { blockedMs: clock.ms - KEPT_MS - 1 }),
  ])).toEqual({ state: 'ok' });
  one.takeBlocked(tokenHash, [blocked(1, { times: 1 })]);
  expect(rows()).toEqual([{ id: 1, block, activity: null, times: 2 }, { id: 2, block: null, activity: null, times: 2 }]);
  one.takeBlocked(tokenHash, [blocked(1, { times: 5 })]);
  one.removeBlock(block);
  expect(rows()[0]).toEqual({ id: 1, block: null, activity: null, times: 5 });
  expect(one.takeBlocked(randomCode(32), [blocked(3)])).toEqual({ state: 'unknown' });
  // Nothing readable is stored.
  expect(JSON.stringify(storage.sql.exec('SELECT url, title FROM page').toArray())).not.toContain('roblox');
  expect(one.forgetAt()).toBe(clock.ms - 1_000 + KEPT_MS);
  clock.ms += KEPT_MS;
  one.forget();
  expect([count('blocked'), count('page'), count('site')]).toEqual([0, 0, 0]);
  expect(one.forgetAt()).toBeNull();
});

test('a child has ten pages waiting at most, each once, for a week', () => {
  const { one, clock, storage, tokenHash, you, mia, leo, count } = family();
  const blocks = ['a.example', 'a.example/1'].map((place) => one.saveBlock({ personId: null, place, message: null }, 1) as number);
  const ask = (n: number, change: Partial<NewAsk> = {}) =>
    one.askForPage(tokenHash, { personId: mia, site: 'a.example', url: `https://a.example/${n}`, activityId: null, blockIds: blocks, ...change }).state;
  const notify = (personId: number) => { const answer = one.askForPage(tokenHash, { personId, site: 'a.example', url: 'https://a.example/new', activityId: null, blockIds: [] }); return answer.state === 'ok' && answer.notify; };
  // One email an hour for each child, and none for a page that waits already.
  expect(notify(leo)).toEqual({ child: 'Leo', computer: 'PC' });
  clock.ms += 3_600_001;
  expect(notify(leo)).toBeNull();
  for (let n = 1; n <= MOST_WAITING; n++) expect(ask(n)).toBe('ok');
  expect(ask(11)).toBe('full');
  expect([count('ask'), count('page'), count('ask_block')]).toEqual([11, 11, 20]);
  // Again: nothing new, but the blocks there are now.
  expect(ask(1, { blockIds: [blocks[0]!, 99] })).toBe('ok');
  expect([count('ask'), count('ask_block')]).toEqual([11, 19]);
  expect([ask(11, { personId: leo }), ask(12, { personId: you })]).toEqual(['ok', 'gone']);
  expect(storage.sql.exec('SELECT count(DISTINCT person_id) AS n FROM ask').toArray()).toEqual([{ n: 2 }]);
  expect(storage.sql.exec('SELECT person_id, count(*) AS n FROM ask WHERE emailed_ms IS NOT NULL GROUP BY person_id ORDER BY person_id').toArray()).toEqual([{ person_id: mia, n: 1 }, { person_id: leo, n: 2 }]);
  clock.ms += ASK_MS;
  expect(ask(11)).toBe('ok');
  expect([count('ask'), count('page')]).toEqual([1, 1]);
  // A family that never asks again keeps nothing of it either.
  expect(one.forgetAt()).toBe(clock.ms + ASK_MS);
  clock.ms += ASK_MS;
  one.forget();
  expect([count('ask'), count('page'), count('site'), one.forgetAt()]).toEqual([0, 0, 0, null]);
});
