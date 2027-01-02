// What a family's children may open, on Node's SQLite.
import { expect, test } from 'vitest';
import { Family, randomCode } from '../worker/family.ts';
import { nodeStorage } from '../worker/local-families.ts';
import { MOST_FAVORITES, REASON } from '../worker/history.ts';
import { placeOf, placesFor, typedPlaceOf } from '../worker/place.ts';
import { MODE, MOST_ACTIVITIES, MOST_PLACES, type NewActivity } from '../worker/rules.ts';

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
  return { one, storage, sync, tokenHash, dana: joined.you, mia, leo };
}
const poki: NewActivity = { name: 'Poki', startUrl: 'https://poki.com/en', places: ['poki.com'], isCandy: true, children: null };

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
  const block = one.saveBlock({ personId: null, place: 'roblox.com', message: 'Ask me first.' }, 1) as number;
  const { rules } = sync(0);
  expect(rules).toEqual({
    version: 2,
    activities: [{ id, name: 'Poki', startUrl: 'https://poki.com/en', places: ['games.example', 'poki.com'], isCandy: true, children: [mia] }],
    blocks: [{ id: block, personId: null, place: 'roblox.com', message: 'Ask me first.', saidBy: 'Dana' }],
    favorites: [],
    asks: [],
    timeAsks: [],
    limits: [],
    bedtimes: [],
    weekend: 65,
    extra: [],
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
  expect(sync(4).rules).toMatchObject({ version: 6, activities: [], blocks: [] });
});

test('a place is blocked once for a child and once for every child', () => {
  const { one, mia, leo } = family();
  const block = { place: 'roblox.com', message: null };
  const first = one.saveBlock({ ...block, personId: mia }, 1);
  expect(one.saveBlock({ ...block, personId: mia, message: 'No.' }, 1)).toBe(first);
  const ids = [first, one.saveBlock({ ...block, personId: null }, 1), one.saveBlock({ ...block, personId: leo }, 1)];
  expect(one.saveBlock({ ...block, personId: null, message: 'Not yet.' }, 1)).toBe(ids[1]);
  expect(new Set(ids).size).toBe(3);
  expect(one.rules().blocks.map(({ id, message }) => [id, message])).toEqual([[ids[0], 'No.'], [ids[1], 'Not yet.'], [ids[2], null]]);
});

test('a rule is only for children the family has, and an activity outlives its last one', () => {
  const { one, dana, mia, leo } = family();
  for (const child of [dana, 99]) {
    expect(one.saveActivity(null, { ...poki, children: [mia, child] })).toBe('gone');
    expect(one.saveBlock({ personId: child, place: 'poki.com', message: null }, 1)).toBe('gone');
  }
  expect(one.saveActivity(99, poki)).toBe('gone');
  expect(one.rules()).toEqual({ version: 0, activities: [], blocks: [] });
  one.saveActivity(null, { ...poki, children: [mia] });
  one.saveBlock({ personId: mia, place: 'roblox.com', message: null }, 1);
  one.saveBlock({ personId: leo, place: 'roblox.com', message: null }, 1);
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
  one.saveBlock({ personId: null, place: 'poki.com/en', message: 'Not poki today' }, 1);
  for (const table of ['activity', 'activity_place', 'activity_for', 'block', 'rules'])
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`).toArray())
      for (const value of Object.values(row))
        expect(value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : String(value)).not.toMatch(/poki/i);
});

test('one place is written one way', () => {
  for (const [typed, place] of [
    ['poki.com', 'poki.com'], [' HTTPS://www.Poki.com/#top ', 'poki.com'], ['http://poki.com.:80/en//g/', 'poki.com/en/g'],
    ['www.youtube.com/watch?v=abc#t', 'youtube.com/watch?v=abc'], ['a.example?x=1', 'a.example/?x=1'], ['a.example/go?to=http://b.example', 'a.example/go?to=http%3A%2F%2Fb.example'], ['a.example/p?y=2&x=1&y=2', 'a.example/p?x=1&y=2'], ['a.example/caf%c3%a9/%70', 'a.example/caf%C3%A9/p'], ['a.example/%E9', 'a.example/%E9'],
    ['localhost:3000/x', 'localhost:3000/x'], ['https://a.example:443', 'a.example'], ['a.example:8443', 'a.example:8443'], ['http://[::1]:5/', '[::1]:5'],
    ['bücher.example', 'xn--bcher-kva.example'],
  ] as const) expect(placeOf(typed), typed).toBe(place);
  for (const typed of ['', 'two words.example', 'ftp://a.example', 'javascript:alert(1)', 'https://', 'http://./', 'mailto:a@b.example', 'https://a@b.example']) expect(placeOf(typed), typed).toBeNull();
  // A page a computer reported may be on a host of one word; an adult who types one meant a search.
  for (const [typed, place] of [['http://router/admin', 'router/admin'], ['minecraft', 'minecraft']] as const) {
    expect(placeOf(typed), typed).toBe(place);
    expect(typedPlaceOf(typed), typed).toBeNull();
  }
  for (const typed of ['localhost:3000/x', 'poki.com']) expect(typedPlaceOf(typed), typed).toBe(placeOf(typed));
});

test('an adult picks from a page’s places, each once', () => {
  const of = (url: string, site: string) => placesFor(url, site).map(({ what, place }) => `${what} ${place}`);
  expect(of('https://scratch.mit.edu/projects/1/editor?x=1', 'scratch.mit.edu')).toEqual(['page scratch.mit.edu/projects/1/editor?x=1', 'path scratch.mit.edu/projects/1/editor', 'site scratch.mit.edu']);
  expect(of('https://scratch.mit.edu/projects/1', 'scratch.mit.edu')).toEqual(['page scratch.mit.edu/projects/1', 'path scratch.mit.edu/projects', 'site scratch.mit.edu']);
  expect(of('https://www.youtube.com/watch?list=z&v=abc', 'youtube.com')).toEqual(['page youtube.com/watch?v=abc', 'site youtube.com']);
  expect(of('https://accounts.google.com/', 'google.com')).toEqual(['host accounts.google.com', 'site google.com']);
  expect(of('https://poki.com/en', 'poki.com')).toEqual(['page poki.com/en', 'site poki.com']);
});

/** A family where Mia asked for a page, from an activity everyone has or none. */
function asked(mode: 1 | 2, from: 'activity' | 'nowhere', blocks: [place: string, isOwn: boolean][]) {
  const { one, sync, mia, leo, storage } = family();
  const tokenHash = (storage.sql.exec('SELECT token_hash FROM device').toArray()[0]!.token_hash as Uint8Array);
  const token = Buffer.from(tokenHash).toString('base64url');
  one.edit(mia, { mode });
  const activityId = from === 'activity' ? (one.saveActivity(null, poki) as number) : null;
  const blockIds = blocks.map(([place, isOwn]) => one.saveBlock({ personId: isOwn ? mia : null, place, message: null }, 1) as number);
  const ask = (url: string) => one.askForPage(token, { personId: mia, site: 'a.example', url, activityId, blockIds });
  expect(ask('https://a.example/x/y?b=2&a=1').state).toBe('ok');
  const asks = () => one.overview([]).asks;
  const rules = () => {
    const { activities, blocks } = one.rules();
    return { activities: activities.map(({ name, places, children }) => ({ name, places, children })), blocks: blocks.map(({ place }) => place) };
  };
  return { one, token, sync, mia, leo, ask, asks, rules };
}
const yes = { yes: true as const, alone: false, place: null, also: [], everyone: false, join: false };

test('a yes with no blocks adds the place to an activity named after the site, or to the one the child was in if the adult says so', () => {
  const shared = asked(MODE.playroom, 'activity', []);
  expect(shared.asks()).toMatchObject([{ childId: shared.mia, url: 'https://a.example/x/y?b=2&a=1', activity: { name: 'Poki', isOwn: false }, blocks: [], lately: [] }]);
  expect(shared.one.answerAsk(1, { ...yes, place: 'a.example', also: ['login.example'], join: true }, 1)).toBe('ok');
  expect(shared.rules().activities).toEqual([{ name: 'Poki', places: ['a.example', 'login.example', 'poki.com'], children: null }]);
  expect(shared.asks()).toEqual([]);
  expect(shared.one.answerAsk(1, { yes: false, message: null }, 1)).toBe('gone');
  for (const everyone of [false, true]) {
    for (const from of ['nowhere', 'activity'] as const) {
      const apart = asked(MODE.playroom, from, []);
      apart.one.answerAsk(1, { ...yes, everyone }, 1);
      const made = { name: 'a.example', places: ['a.example/x/y?a=1&b=2'], children: everyone ? null : [apart.mia] };
      const poki = { name: 'Poki', places: ['poki.com'], children: null };
      expect(apart.rules().activities).toEqual(from === 'activity' ? [poki, made] : [made]);
      // Another page of the site shares its tile.
      apart.ask('https://a.example/z');
      apart.one.answerAsk(2, { ...yes, everyone }, 1);
      expect(apart.rules().activities.at(-1)).toEqual({ ...made, places: [...made.places, 'a.example/z'] });
      // For other children it doesn't, or they would get pages the adult allowed only to some.
      apart.ask('https://a.example/w');
      apart.one.answerAsk(3, { ...yes, everyone: !everyone }, 1);
      expect(apart.rules().activities.at(-1)).toEqual({ name: 'a.example', places: ['a.example/w'], children: everyone ? [apart.mia] : null });
    }
  }
});

// That the page opens after each is tested where it is decided: crates/bounce-rules/src/lib.rs.
test('a yes to this page alone gives the child an activity with it, and only their own block on it goes', () => {
  for (const mode of [MODE.playroom, MODE.adventure]) {
    const { one, ask, rules, mia } = asked(mode, 'activity', [['a.example', false], ['a.example/x/y?a=1&b=2', true], ['a.example/x/y?a=1&b=2', false], ['a.example/x', true]]);
    expect(one.answerAsk(1, { ...yes, alone: true }, 1)).toBe('ok');
    const own = { name: 'a.example', places: ['a.example/x/y?a=1&b=2'], children: [mia] };
    // The activity everyone has is as it was.
    expect(rules()).toEqual({ activities: [{ name: 'Poki', places: ['poki.com'], children: null }, own], blocks: ['a.example', 'a.example/x/y?a=1&b=2', 'a.example/x'] });
    // Another page of the site shares its tile.
    ask('https://a.example/z');
    one.answerAsk(2, { ...yes, alone: true }, 1);
    expect(rules().activities[1]).toEqual({ ...own, places: ['a.example/x/y?a=1&b=2', 'a.example/z'] });
  }
});

test('a yes never fills an activity past what its form can save', () => {
  const places = Array.from({ length: MOST_PLACES - 1 }, (_, n) => `a.example/${n + 10}`);
  const { one, asks, ask, rules, mia } = asked(MODE.playroom, 'activity', []);
  const site = { name: 'a.example', startUrl: 'https://a.example/', places, isCandy: true, children: [mia] };
  one.saveActivity(null, site);
  one.answerAsk(1, yes, 1);
  // The last that fits, then another tile.
  expect(rules().activities.map((one) => one.places.length)).toEqual([1, MOST_PLACES]);
  ask('https://a.example/z');
  one.answerAsk(2, yes, 1);
  expect(rules().activities.map((one) => one.places.length)).toEqual([1, MOST_PLACES, 1]);
  // Where the child was is the adult's own pick, so it says so, and the ask waits.
  one.saveActivity(1, { ...poki, places: [...places, 'poki.com'] });
  ask('https://a.example/w');
  expect(one.answerAsk(3, { ...yes, join: true }, 1)).toBe('crowded');
  expect(asks()).toHaveLength(1);
  expect(one.answerAsk(3, yes, 1)).toBe('ok');
});

test('a yes to this page names it past a block the ask never heard of', () => {
  const { one, asks, rules, mia } = asked(MODE.adventure, 'nowhere', [['a.example', false]]);
  one.removeBlock(one.rules().blocks[0]!.id);
  one.saveBlock({ personId: null, place: 'a.example/x', message: null }, 1);
  expect(asks()[0]!.blocks).toEqual([]);
  expect(one.answerAsk(1, { ...yes, alone: true }, 1)).toBe('ok');
  expect(rules()).toEqual({ activities: [{ name: 'a.example', places: ['a.example/x/y?a=1&b=2'], children: [mia] }], blocks: ['a.example/x'] });
});

test('a page on a host of one word, such as a router’s, is a place an adult can say yes to', () => {
  for (const alone of [true, false]) {
    const { one, token, mia, rules } = asked(MODE.playroom, 'nowhere', [['a.example', false]]);
    expect(one.askForPage(token, { personId: mia, site: 'router', url: 'http://router/admin', activityId: null, blockIds: [] }).state).toBe('ok');
    const [ask] = one.overview([]).asks.filter((one) => one.site === 'router');
    expect(placesFor(ask!.url, ask!.site).map(({ place }) => place)).toEqual(['router/admin', 'router']);
    expect(one.answerAsk(ask!.id, { ...yes, alone }, 1)).toBe('ok');
    expect(rules().activities).toEqual([{ name: 'router', places: ['router/admin'], children: [mia] }]);
  }
});

test('a yes that removes the blocks removes them all, and in Playroom an activity names the place', () => {
  const blocks: [string, boolean][] = [['a.example', false], ['a.example/x', true], ['a.example/x', false]];
  const adventure = asked(MODE.adventure, 'nowhere', blocks);
  expect(adventure.one.answerAsk(1, yes, 1)).toBe('ok');
  expect(adventure.rules()).toEqual({ activities: [], blocks: [] });
  const playroom = asked(MODE.playroom, 'nowhere', blocks);
  expect(playroom.one.answerAsk(1, { ...yes, place: 'a.example/x' }, 1)).toBe('ok');
  expect(playroom.rules()).toEqual({ activities: [{ name: 'a.example', places: ['a.example/x'], children: [playroom.mia] }], blocks: [] });
});

test('a no changes no rule, and an ask comes with what else no activity has', () => {
  const { one, token, sync, mia, asks, rules } = asked(MODE.playroom, 'nowhere', []);
  const now = 1_000_000_000_000;
  const blocked = (id: number, url: string, reason: 1 | 2 | 3, blockedMs = now) => ({ id, personId: mia, blockedMs, site: 'x.example', url, activityId: null, reason, blockId: null, times: 1 });
  one.takeBlocked(token, [
    blocked(1, 'https://accounts.google.com/', REASON.unnamed), blocked(2, 'https://accounts.google.com/', REASON.unnamed), blocked(3, 'https://b.example/1', REASON.kidSafe),
    blocked(4, 'https://c.example/1', REASON.unnamed, now - 2 * 3_600_000), blocked(5, 'https://a.example/x/y?b=2&a=1', REASON.unnamed),
  ]);
  expect(asks()[0]!.lately).toEqual(['accounts.google.com']);

  expect(one.answerAsk(1, { yes: false, message: 'Not today.' }, 1)).toBe('ok');
  expect(sync(0).rules).toMatchObject({ asks: [{ personId: mia, url: 'https://a.example/x/y?b=2&a=1', isAllowed: false, message: 'Not today.' }] });
  expect(rules().activities).toEqual([]);
  // Newest first, with what it was.
  expect(one.childBlocked(mia, null)!.blocked).toHaveLength(5);
  expect(one.childBlocked(mia, null)!.blocked.at(-1)).toMatchObject({ blockedMs: now - 2 * 3_600_000, url: 'https://c.example/1', activity: null });
  expect(one.childBlocked(mia, { blockedMs: now, deviceId: 1, blockedId: 2 })!.blocked.map((row) => row.blockedId)).toEqual([1, 4]);
});

test("what was blocked around an ask leaves out the asked page's own host", () => {
  const { one, token, mia, asks } = asked(MODE.playroom, 'nowhere', []);
  const now = 1_000_000_000_000;
  const blocked = (id: number, url: string) => ({ id, personId: mia, blockedMs: now, site: 'a.example', url, activityId: null, reason: REASON.unnamed, blockId: null, times: 1 });
  one.takeBlocked(token, [blocked(1, 'https://a.example/other'), blocked(2, 'https://www.a.example/'), blocked(3, 'https://b.example/')]);
  expect(asks()[0]!.lately).toEqual(['b.example']);
});

test('a child moves to Playroom with the activities an adult kept, or stays as they were', () => {
  const { one, sync, mia, dana } = family();
  expect(one.startPlayroom(dana, [poki])).toBe('gone');
  expect(one.startPlayroom(mia, Array(MOST_ACTIVITIES + 1).fill(poki))).toBe('full');
  expect(sync(0).people.find(({ id }) => id === mia)!.mode).toBe(MODE.adventure);
  expect(one.startPlayroom(mia, [poki, { ...poki, name: 'Two' }])).toBe('ok');
  expect(sync(0)).toMatchObject({ rules: { activities: [{ name: 'Poki', children: [mia] }, { name: 'Two', children: [mia] }] } });
  expect(sync(0).people.find(({ id }) => id === mia)!.mode).toBe(MODE.playroom);
});

test('a child stars pages, and every computer takes them as it does a rule', () => {
  const { one, sync, tokenHash, dana, mia } = family();
  const star = (n: number, isStarred = true, personId = mia) =>
    one.star(tokenHash, { personId, site: 'a.example', url: `https://a.example/${n}`, title: `Page ${n}` }, isStarred).state;
  expect([star(1), star(1), star(2), star(3, true, dana)]).toEqual(['ok', 'ok', 'ok', 'gone']);
  const { version, favorites } = sync(0).rules!;
  expect(favorites).toEqual([1, 2].map((n) => ({ personId: mia, site: 'a.example', url: `https://a.example/${n}`, title: `Page ${n}` })));
  expect(sync(version).rules).toBeNull();
  expect(star(1, false)).toBe('ok');
  expect(sync(version).rules!.favorites).toHaveLength(1);
  for (let n = 3; n <= MOST_FAVORITES + 1; n++) star(n);
  expect([star(500), star(2)]).toEqual(['full', 'ok']);
  // An adult sees them as the child moves to Playroom.
  expect(one.childFavorites(mia)).toHaveLength(MOST_FAVORITES);
});

test('a child’s computer hears who wrote each message, by what they are called now', () => {
  const { one, sync, tokenHash, dana, mia } = family();
  one.people([{ id: 1, name: 'Dana' }, { id: 2, name: 'Alex' }]);
  const block = { personId: null, place: 'roblox.com', message: 'Not on school nights.' };
  one.saveBlock(block, 1);
  one.askForPage(tokenHash, { personId: mia, site: 'roblox.com', url: 'https://roblox.com/', activityId: null, blockIds: [] });
  const said = () => {
    const { blocks, asks } = sync(-1).rules!;
    return [blocks[0]!.saidBy, asks[0]!.saidBy];
  };
  expect(said()).toEqual(['Dana', null]);
  one.answerAsk(sync(-1).rules!.asks[0]!.id, { yes: false, message: 'After homework.' }, 2);
  // Saving the same words doesn't make them another adult's. New words do.
  one.saveBlock(block, 2);
  expect(said()).toEqual(['Dana', 'Alex']);
  const { version } = sync(-1).rules!;
  one.edit(dana, { name: 'Mommy' });
  expect(sync(version).rules!.blocks[0]!.saidBy).toBe('Mommy');
  one.saveBlock({ ...block, message: 'Ask me on Saturday.' }, 2);
  expect(said()).toEqual(['Alex', 'Alex']);
  const before = sync(-1).rules!.version;
  one.removeAdult(2);
  expect(sync(before).rules!.version).toBeGreaterThan(before);
  expect(said()).toEqual([null, null]);
});
