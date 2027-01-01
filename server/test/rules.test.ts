// What a family's children may open, on Node's SQLite.
import { expect, test } from 'vitest';
import { Family, randomCode } from '../worker/family.ts';
import { nodeStorage } from '../worker/local-families.ts';
import { placeOf } from '../worker/place.ts';
import { MODE, MOST_ACTIVITIES, type NewActivity } from '../worker/rules.ts';

function family() {
  const storage = nodeStorage();
  const one = new Family(storage, () => 1_000_000_000_000, 'a-test-secret');
  const tokenHash = randomCode(32);
  const kid = { playerKey: randomCode(), name: 'Mia', avatar: '🦄', color: 1 };
  const joined = one.join({
    tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [kid], changed: [], known: [], timeZone: 'UTC',
  });
  if (joined.state !== 'joined') throw new Error(joined.state);
  const mia = joined.people.find((person) => person.isChild)!.id;
  const leo = one.addChild('Leo')!;
  const sync = (rulesVersion: number) => {
    const answer = one.sync(tokenHash, { os: 'os', version: '1', changed: [], rulesVersion });
    if (answer.state !== 'ok') throw new Error(answer.state);
    return answer;
  };
  return { one, storage, sync, dana: joined.you, mia, leo };
}
const poki: NewActivity = { name: 'Poki', startUrl: 'https://poki.com/en', places: ['poki.com'], children: null };

test('a child starts in Adventure, and only a child has a mode', () => {
  const { one, sync, dana, mia, leo } = family();
  const modes = () => Object.fromEntries(sync(0).people.map(({ id, mode }) => [id, mode]));
  expect(modes()).toEqual({ [dana]: null, [mia]: MODE.adventure, [leo]: MODE.adventure });
  expect(one.edit(mia, { mode: MODE.playroom })).toBe(true);
  expect(one.edit(dana, { mode: MODE.playroom })).toBe(false);
  const sam = one.addChild('Sam', MODE.playroom)!;
  expect(modes()).toEqual({ [dana]: null, [mia]: MODE.playroom, [leo]: MODE.adventure, [sam]: MODE.playroom });
  // A new name leaves the mode as it was.
  one.edit(mia, { name: 'Mimi' });
  expect(modes()[mia]).toBe(MODE.playroom);
});

test('a computer gets every rule when its version is another, and none when it is not', () => {
  const { one, sync, mia, leo } = family();
  expect(sync(0).rules).toBeNull();
  const id = one.saveActivity(null, { ...poki, places: ['poki.com', 'games.example', 'poki.com'], children: [mia] }) as number;
  const block = one.saveBlock({ personId: null, place: 'roblox.com', message: 'Ask me first.' }) as number;
  const { rules } = sync(0);
  expect(rules).toEqual({
    version: 2,
    activities: [{ id, name: 'Poki', startUrl: 'https://poki.com/en', places: ['games.example', 'poki.com'], children: [mia] }],
    blocks: [{ id: block, personId: null, place: 'roblox.com', message: 'Ask me first.' }],
  });
  expect(sync(2).rules).toBeNull();
  // Whichever way they differ, as on a computer that was in another family.
  expect(sync(7).rules).toEqual(rules);
  one.saveActivity(id, { ...poki, name: 'Games', children: null });
  expect(sync(2).rules).toMatchObject({ version: 3, activities: [{ id, name: 'Games', places: ['poki.com'], children: null }] });
  one.saveActivity(id, { ...poki, children: [leo, mia] });
  expect(sync(3).rules).toMatchObject({ activities: [{ children: [mia, leo] }] });
  expect([one.removeActivity(id), one.removeActivity(id)]).toEqual([true, false]);
  expect([one.removeBlock(block), one.removeBlock(block)]).toEqual([true, false]);
  expect(sync(4).rules).toEqual({ version: 6, activities: [], blocks: [] });
});

test('a place is blocked once for a child and once for every child', () => {
  const { one, mia, leo } = family();
  const block = { place: 'roblox.com', message: null };
  const first = one.saveBlock({ ...block, personId: mia });
  expect(one.saveBlock({ ...block, personId: mia, message: 'No.' })).toBe(first);
  const ids = [first, one.saveBlock({ ...block, personId: null }), one.saveBlock({ ...block, personId: leo })];
  expect(one.saveBlock({ ...block, personId: null, message: 'Not yet.' })).toBe(ids[1]);
  expect(new Set(ids).size).toBe(3);
  expect(one.rules().blocks.map(({ id, message }) => [id, message])).toEqual([[ids[0], 'No.'], [ids[1], 'Not yet.'], [ids[2], null]]);
});

test('a rule is only for children the family has, and an activity outlives its last one', () => {
  const { one, dana, mia, leo } = family();
  for (const child of [dana, 99]) {
    expect(one.saveActivity(null, { ...poki, children: [mia, child] })).toBe('gone');
    expect(one.saveBlock({ personId: child, place: 'poki.com', message: null })).toBe('gone');
  }
  expect(one.saveActivity(99, poki)).toBe('gone');
  expect(one.rules()).toEqual({ version: 0, activities: [], blocks: [] });
  one.saveActivity(null, { ...poki, children: [mia] });
  one.saveBlock({ personId: mia, place: 'roblox.com', message: null });
  one.saveBlock({ personId: leo, place: 'roblox.com', message: null });
  one.removeChild(mia);
  expect(one.rules()).toMatchObject({ activities: [{ children: [] }], blocks: [{ personId: leo }] });
});

test('a family can only have so many activities', () => {
  const { one } = family();
  const ids = Array.from({ length: MOST_ACTIVITIES }, () => one.saveActivity(null, poki));
  expect(one.saveActivity(null, poki)).toBe('full');
  expect(one.saveActivity(ids[0] as number, poki)).toBe(ids[0]);
});

test('nothing stored says what a child may open', () => {
  const { one, storage } = family();
  one.saveActivity(null, { ...poki, name: 'Poki games' });
  one.saveBlock({ personId: null, place: 'poki.com/en', message: 'Not poki today' });
  for (const table of ['activity', 'activity_place', 'activity_for', 'block', 'rules'])
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`).toArray())
      for (const value of Object.values(row))
        expect(value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : String(value)).not.toMatch(/poki/i);
});

test('one place is written one way', () => {
  for (const [typed, place] of [
    ['poki.com', 'poki.com'], [' HTTPS://www.Poki.com/#top ', 'poki.com'], ['http://poki.com.:80/en//g/', 'poki.com/en/g'],
    ['www.youtube.com/watch?v=abc#t', 'youtube.com/watch?v=abc'], ['a.example?x=1', 'a.example/?x=1'], ['a.example/go?to=http://b.example', 'a.example/go?to=http://b.example'],
    ['localhost:3000/x', 'localhost:3000/x'], ['https://a.example:443', 'a.example'], ['a.example:8443', 'a.example:8443'], ['http://[::1]:5/', '[::1]:5'],
    ['bücher.example', 'xn--bcher-kva.example'],
  ] as const) expect(placeOf(typed), typed).toBe(place);
  for (const typed of ['', 'minecraft', 'two words.example', 'ftp://a.example', 'javascript:alert(1)', 'https://', 'mailto:a@b.example']) expect(placeOf(typed), typed).toBeNull();
});
