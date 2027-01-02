// One family: its people, its computers, and what is waiting for an adult.
// It runs in the family's Durable Object, and on Node's SQLite in the local
// server and the tests, so it knows only the two calls of `FamilyStorage`.
//
// Bytes cross its boundary as base64url. Each method is one synchronous step,
// so nothing comes between its reads and its writes.
import { dateAt, type Zone } from './family-time.ts';
import { Keys } from './history-key.ts';
import { Asks, type Answer, type NewAsk, type SentAsk, type WaitingAsk } from './asks.ts';
import { History, HISTORY_SCHEMA, type BlockedKey, type BlockedPages, type Counted, type DayHours, type Favorite, type SentBlocked, type SentVisit, type Sites, type VisitKey, type VisitsPage } from './history.ts';
import { TimeAsks, TIME_ASKS_SCHEMA, type SentTimeAsk, type TimeAnswer, type WaitingTimeAsk } from './time-asks.ts';
import { LimitBook, LIMITS_SCHEMA, type Amounts, type LimitOf, type Limits, type Nights } from './limits.ts';
import { MODE, RuleBook, RULES_SCHEMA, type Mode, type NewActivity, type NewBlock, type Rules } from './rules.ts';

export type SqlValue = string | number | null | ArrayBuffer;
export interface FamilyStorage {
  sql: { exec(query: string, ...values: SqlValue[]): { toArray(): Record<string, unknown>[] } };
  transactionSync<T>(action: () => T): T;
}

const SCHEMA = `
CREATE TABLE person (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_key BLOB NOT NULL UNIQUE,
  is_child INTEGER NOT NULL CHECK (is_child IN (0, 1)),
  mode INTEGER CHECK (mode IN (1, 2)), -- a child's: 1 for Playroom, 2 for Adventure
  adult_id INTEGER UNIQUE,
  kid_safe INTEGER NOT NULL DEFAULT 1 CHECK (kid_safe IN (0, 1)),
  nickname TEXT NOT NULL,
  card_code BLOB UNIQUE,
  avatar TEXT NOT NULL, color INTEGER NOT NULL,
  last_changed_ms INTEGER NOT NULL,
  CHECK (is_child = (mode IS NOT NULL)),
  CHECK (is_child = 0 OR kid_safe = 1),
  CHECK (is_child = 1 OR card_code IS NULL),
  CHECK (is_child = (adult_id IS NULL))
);
-- Adults who were removed, by their number in Postgres, which is never used again.
CREATE TABLE removed_adult (id INTEGER PRIMARY KEY);
CREATE TABLE device (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash BLOB NOT NULL UNIQUE,
  name TEXT NOT NULL,
  os TEXT NOT NULL, app_version TEXT NOT NULL,
  seen_ms INTEGER NOT NULL,
  removed_ms INTEGER
);
CREATE TABLE person_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES device (id),
  name TEXT NOT NULL,
  email TEXT,
  asked_ms INTEGER NOT NULL,
  is_approved INTEGER NOT NULL DEFAULT 0 CHECK (is_approved IN (0, 1)),
  CHECK (is_approved = 0 OR email IS NOT NULL)
);
CREATE UNIQUE INDEX person_request_child ON person_request (name) WHERE email IS NULL;
CREATE UNIQUE INDEX person_request_adult ON person_request (email) WHERE email IS NOT NULL;
CREATE TABLE opening (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code BLOB NOT NULL UNIQUE,
  device_id INTEGER NOT NULL REFERENCES device (id),
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  is_approved INTEGER NOT NULL DEFAULT 0 CHECK (is_approved IN (0, 1)),
  expires_ms INTEGER NOT NULL
);
CREATE TABLE email_day (
  kind INTEGER PRIMARY KEY CHECK (kind IN (1, 2)),
  day INTEGER NOT NULL, sent INTEGER NOT NULL
);
-- Where the family was, from each moment until the next.
CREATE TABLE time_zone (
  from_ms INTEGER PRIMARY KEY, -- the first is 0
  name TEXT NOT NULL
);${HISTORY_SCHEMA}${RULES_SCHEMA}${LIMITS_SCHEMA}${TIME_ASKS_SCHEMA}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REQUEST_LASTS = 7 * DAY;
const OPENING_LASTS = 10 * MINUTE;
/** People in a family. */
export const MOST_PEOPLE = 100;
/** Requests waiting in a family at once. */
const MOST_REQUESTS = 5;
/** What the server emails for one family in a day: to its admins, and to people they invite. */
const EMAILS = { request: { kind: 1, most: 10 }, invitation: { kind: 2, most: 20 } };

/** For someone added without a computer to pick their look: the app's own choices. */
const AVATARS = ['🦊', '🐸', '🐙', '🦉', '🐝', '🐢', '🦄', '🐧'];
const COLORS = [0xe2552d, 0x2d7be2, 0x2da84f, 0xa24bd6, 0xe2a52d, 0xd6408c, 0x1fa8a8, 0x7a6a58];

export interface Look {
  avatar: string;
  color: number;
}
/** Someone new to the family. */
export interface NewPerson extends Look {
  playerKey: string;
  name: string;
}
export interface Adult {
  id: number;
  name: string;
}
export interface Person extends NewPerson {
  id: number;
  isChild: boolean;
  /** What a page no rule names does for a child. Null for an adult. */
  mode: Mode | null;
  /** Whose it is, in Postgres. Null for a child. */
  adultId: number | null;
  kidSafe: boolean;
  /** What a child's card holds. Null: they click their name. */
  cardCode: string | null;
  lastChangedMs: number;
}
export interface Request {
  id: number;
  name: string;
  email: string | null;
  computer: string;
}
export interface Computer {
  id: number;
  name: string;
  seenMs: number;
}
/** The server's time, and the time zone the family was in from each moment. */
export interface Time {
  nowMs: number;
  timeZones: Zone[];
}
export interface Join {
  tokenHash: string;
  name: string;
  os: string;
  version: string;
  adult: Adult;
  /** The adult, if new to the family. */
  you: NewPerson | null;
  children: NewPerson[];
  /** People the family has, as the adult made them on the way. */
  changed: (Look & { id: number; name: string })[];
  /** Everyone the adult was shown, and matched profiles to. */
  known: number[];
  /** The computer's own, for a family that starts on it. */
  timeZone: string;
}
export interface Sync {
  /** Of the rules the computer has. */
  rulesVersion: number;
  os: string;
  version: string;
  changed: (Look & { id: number; lastChangedMs: number })[];
}
/** The family's dates, both included. */
export interface Dates {
  from: string;
  to: string;
}
/** What every computer keeps of the rules, and of what its children starred and asked for. */
export interface SentRules extends Rules, Limits {
  favorites: (Favorite & { personId: number })[];
  asks: SentAsk[];
  timeAsks: SentTimeAsk[];
}
/** `unknown` is no computer of this family; `removed` is one an adult removed. */
type NotJoined = { state: 'unknown' | 'removed' };

const buffer = (text: string): ArrayBuffer => Uint8Array.from(Buffer.from(text, 'base64url')).buffer;
const text = (blob: unknown) => Buffer.from(new Uint8Array(blob as ArrayBuffer)).toString('base64url');
export const randomCode = (bytes = 16) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');

export class Family {
  private exists: boolean;
  private readonly history: History;
  private readonly book: RuleBook;
  private readonly limitBook: LimitBook;
  private readonly asks: Asks;
  private readonly timeAsks: TimeAsks;

  constructor(
    private readonly storage: FamilyStorage,
    private readonly now: () => number = Date.now,
    /** The Worker's, which locks the key to the family's history. */
    secret?: string,
  ) {
    const rows = (query: string, ...values: SqlValue[]) => this.rows(query, ...values);
    const keys = new Keys(rows, now, secret);
    this.history = new History(rows, now, keys);
    this.book = new RuleBook(rows, keys);
    this.limitBook = new LimitBook(rows, now, () => this.book.changed());
    this.asks = new Asks(rows, now, keys, this.history, this.book);
    this.timeAsks = new TimeAsks(rows, now, keys, () => this.zones(), () => this.book.changed());
    this.exists = this.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'person'").length > 0;
  }

  /**
   * Adds each adult Postgres lists, so one a lost write left out is
   * here too. The list may be older than a removal, which stands.
   */
  people(adults: Adult[]): Person[] {
    return this.write(() => {
      for (const adult of adults) this.addAdult(adult, null);
      return this.everyone();
    });
  }

  overview(adults: Adult[]): { people: Person[]; computers: Computer[]; requests: Request[]; asks: WaitingAsk[]; timeAsks: WaitingTimeAsk[]; extra: Limits['extra'] } & Time {
    const people = this.people(adults);
    this.sweep();
    return {
      people,
      asks: this.write(() => this.asks.waiting()),
      timeAsks: this.write(() => this.timeAsks.waiting()),
      extra: this.write(() => this.limitBook.all().extra),
      computers: this.rows('SELECT id, name, seen_ms FROM device WHERE removed_ms IS NULL ORDER BY id').map((row) => ({
        id: row.id as number,
        name: row.name as string,
        seenMs: row.seen_ms as number,
      })),
      requests: this.rows(
        'SELECT r.id, r.name, r.email, d.name AS computer FROM person_request r JOIN device d ON d.id = r.device_id ORDER BY r.id',
      ) as unknown as Request[],
      ...this.time(),
    };
  }

  /**
   * Adds a computer and whoever is new. The same computer again adds nothing
   * and gets the same answer, so one that lost it can ask. `changed` means the
   * family is not the one the adult matched against.
   */
  join(join: Join): ({ state: 'joined'; deviceId: number; you: number; people: Person[] } & Time) | { state: 'changed' | 'full' | 'removed' } {
    return this.write(() => {
      const known = this.device(join.tokenHash);
      if (known?.removed) return { state: 'removed' };
      let deviceId = known?.id;
      if (deviceId === undefined) {
        if (this.isRemoved(join.adult.id)) return { state: 'changed' };
        // Someone gone can be given no profile, and someone new may be a child this would add twice.
        const here = this.everyone().map((person) => person.id);
        const known = new Set(join.known);
        if (known.size !== here.length || here.some((id) => !known.has(id))) return { state: 'changed' };
        const isHere = this.rows('SELECT 1 FROM person WHERE adult_id = ?', join.adult.id).length > 0;
        if (!this.hasRoom(join.children.length + (isHere ? 0 : 1))) return { state: 'full' };
        this.addAdult(join.adult, join.you);
        this.rows('INSERT INTO time_zone (from_ms, name) SELECT 0, ? WHERE NOT EXISTS (SELECT 1 FROM time_zone)', join.timeZone);
        for (const child of join.children) this.addPerson(child, null);
        for (const { id, name, avatar, color } of join.changed)
          this.rows('UPDATE person SET nickname = ?, avatar = ?, color = ?, last_changed_ms = ? WHERE id = ?', name, avatar, color, this.now(), id);
        // The rules say who wrote a message, by name.
        if (join.changed.length) this.book.changed();
        deviceId = this.rows(
          'INSERT INTO device (token_hash, name, os, app_version, seen_ms) VALUES (?, ?, ?, ?, ?) RETURNING id',
          buffer(join.tokenHash), join.name, join.os, join.version, this.hour(),
        )[0]!.id as number;
      }
      const people = this.everyone();
      const you = people.find((person) => person.adultId === join.adult.id);
      return you ? { state: 'joined', deviceId, you: you.id, people, ...this.time() } : { state: 'changed' };
    });
  }

  /**
   * `rules`: every one, when the computer's are not these. `counted`: what the
   * family's other computers counted for each child, on the day it is at `nowMs`.
   */
  sync(tokenHash: string, sync: Sync): ({ state: 'ok'; name: string; people: Person[]; keepsHistory: boolean; rules: SentRules | null; counted: Counted[] } & Time) | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      this.rows(
        `UPDATE device SET os = ?1, app_version = ?2, seen_ms = ?3
         WHERE id = ?4 AND (os <> ?1 OR app_version <> ?2 OR seen_ms <> ?3)`,
        sync.os, sync.version, this.hour(), device.id,
      );
      for (const change of sync.changed)
        this.rows(
          'UPDATE person SET avatar = ?1, color = ?2, last_changed_ms = ?3 WHERE id = ?4 AND last_changed_ms < ?3',
          change.avatar, change.color, Math.min(change.lastChangedMs, this.now()), change.id,
        );
      const children = this.everyone().filter((person) => person.isChild);
      const rules = this.book.version() === sync.rulesVersion ? null : {
        ...this.book.all(),
        ...this.limitBook.all(),
        favorites: children.flatMap(({ id }) => this.history.favorites(id).map((favorite) => ({ personId: id, ...favorite }))),
        asks: this.asks.all(),
        timeAsks: this.timeAsks.last(),
      };
      const time = this.time();
      const counted = this.history.counted(time.timeZones, dateAt(time.timeZones, time.nowMs), device.id);
      return { state: 'ok', name: device.name, people: this.everyone(), keepsHistory: this.keepsHistory(), rules, counted, ...time };
    });
  }

  /** Whether the server keeps this family's history. */
  private keepsHistory(): boolean {
    return true;
  }

  /** Takes what a computer recorded. Safe to repeat: no visit is ever lowered. */
  takeVisits(tokenHash: string, visits: SentVisit[]): { state: 'ok' } | { state: 'notKept' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      if (!this.keepsHistory()) return { state: 'notKept' };
      this.history.take(device.id, visits);
      return { state: 'ok' };
    });
  }

  /** Takes the pages a computer kept children from. Safe to repeat too. */
  takeBlocked(tokenHash: string, blocked: SentBlocked[]): { state: 'ok' } | { state: 'notKept' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      if (!this.keepsHistory()) return { state: 'notKept' };
      this.history.takeBlocked(device.id, blocked);
      return { state: 'ok' };
    });
  }

  /** A child on this computer asks for a page. */
  askForPage(tokenHash: string, ask: NewAsk): { state: 'ok'; notify: { child: string; computer: string } | null } | { state: 'full' } | { state: 'gone' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      const child = this.everyone().find((person) => person.id === ask.personId && person.isChild);
      if (!child) return { state: 'gone' };
      const added = this.asks.add(ask);
      return added.state === 'ok' ? { state: 'ok', notify: added.notify ? { child: child.name, computer: device.name } : null } : added;
    });
  }

  /** A child on this computer asks for more time. */
  askForTime(tokenHash: string, personId: number): { state: 'ok'; notify: { child: string; computer: string } | null } | { state: 'gone' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      const child = this.everyone().find((person) => person.id === personId && person.isChild);
      if (!child) return { state: 'gone' };
      return { state: 'ok', notify: this.timeAsks.add(personId).notify ? { child: child.name, computer: device.name } : null };
    });
  }

  /** A child on this computer stars a page, or takes its star away. */
  star(tokenHash: string, page: Favorite & { personId: number }, isStarred: boolean): { state: 'ok' | 'full' | 'gone' } | NotJoined {
    return this.asDevice(tokenHash, () => {
      if (!this.isChild(page.personId)) return { state: 'gone' };
      const state = this.history.star(page, isStarred);
      if (state === 'ok') this.book.changed();
      return { state };
    });
  }

  /** What a child was kept from, for that child, on a computer they are signed in to. */
  readBlocked(tokenHash: string, personId: number, before: BlockedKey | null): ({ state: 'ok' } & BlockedPages) | { state: 'gone' } | NotJoined {
    return this.asDevice(tokenHash, () => (this.isChild(personId) ? { state: 'ok', ...this.history.blocked(personId, before) } : { state: 'gone' }));
  }

  /**
   * A child's history, for that child, on a computer they are signed in to.
   * `dates` asks for their time on each site too.
   */
  readVisits(
    tokenHash: string, personId: number, siteId: number | null, before: VisitKey | null, dates: Dates | null = null,
  ): ({ state: 'ok'; time: Sites | null } & VisitsPage) | { state: 'gone' } | NotJoined {
    return this.asDevice(tokenHash, () => {
      if (!this.isChild(personId)) return { state: 'gone' };
      return { state: 'ok', time: dates && this.sitesOf(personId, dates), ...this.history.visits(personId, siteId, before) };
    });
  }

  // An adult's phone reads these. Null: no such child.
  childSites(personId: number, dates: Dates): Sites | null {
    return this.ofChild(personId, () => this.sitesOf(personId, dates));
  }
  childHours(personId: number, { from, to }: Dates): DayHours[] | null {
    return this.ofChild(personId, () => this.history.hours(personId, this.zones(), from, to));
  }
  childVisits(personId: number, siteId: number | null, before: VisitKey | null): VisitsPage | null {
    return this.ofChild(personId, () => this.history.visits(personId, siteId, before));
  }
  childBlocked(personId: number, before: BlockedKey | null): BlockedPages | null {
    return this.ofChild(personId, () => this.history.blocked(personId, before));
  }
  childFavorites(personId: number): Favorite[] | null {
    return this.ofChild(personId, () => this.history.favorites(personId));
  }
  private ofChild<T>(personId: number, read: () => T): T | null {
    return this.exists && this.isChild(personId) ? read() : null;
  }
  private sitesOf(personId: number, { from, to }: Dates) {
    return this.history.sites(personId, this.zones(), from, to);
  }

  // --- What the children may open, which an adult's phone decides ---

  rules(): Rules {
    return this.write(() => this.book.all());
  }
  saveActivity(id: number | null, activity: NewActivity): number | 'gone' | 'full' {
    return this.write(() => this.book.saveActivity(id, activity));
  }
  removeActivity(id: number): boolean {
    return this.write(() => this.book.removeActivity(id));
  }
  /** `adultId`: who blocks it, by their number in Postgres. */
  saveBlock(block: NewBlock, adultId: number): number | 'gone' | 'full' {
    return this.write(() => this.book.saveBlock(block, this.personOf(adultId)));
  }
  removeBlock(id: number): boolean {
    return this.write(() => this.book.removeBlock(id));
  }

  // --- How long they may play ---

  /** With what each child has used today, as far as their computers have said. */
  limits(): Limits & { used: Counted[] } {
    return this.write(() => {
      const { timeZones, nowMs } = this.time();
      return { ...this.limitBook.all(), used: this.history.counted(timeZones, dateAt(timeZones, nowMs), null) };
    });
  }
  saveLimit(limit: LimitOf, amounts: Amounts | null): 'ok' | 'gone' {
    return this.write(() => this.limitBook.save(limit, amounts));
  }
  saveBedtime(personId: number | null, nights: Nights | null): 'ok' | 'gone' {
    return this.write(() => this.limitBook.saveBedtime(personId, nights));
  }
  setWeekend(days: number): void {
    this.write(() => this.limitBook.setWeekend(days));
  }
  /** Time given unasked answers a child who waits, too. */
  giveTime(personId: number, minutes: number, adultId: number): { untilMs: number } | 'gone' {
    return this.write(() => {
      const given = this.limitBook.give(personId, minutes);
      if (given !== 'gone') this.timeAsks.allow(personId, this.personOf(adultId));
      return given;
    });
  }
  /** The first answer stands, so that two adults don't give twice. */
  answerTimeAsk(id: number, answer: TimeAnswer, adultId: number): { untilMs: number | null } | 'gone' {
    return this.write(() => {
      if (!answer.yes) return this.timeAsks.refuse(id, answer.message, this.personOf(adultId)) === 'ok' ? { untilMs: null } : 'gone';
      const child = this.timeAsks.whose(id);
      return child === null ? 'gone' : this.giveTime(child, answer.minutes, adultId);
    });
  }

  answerAsk(id: number, answer: Answer, adultId: number): 'ok' | 'gone' | 'full' | 'crowded' {
    return this.write(() => this.asks.answer(id, answer, this.personOf(adultId)));
  }
  /** Moves a child to Playroom, with the activities an adult kept for them: all of it or none. */
  startPlayroom(childId: number, activities: NewActivity[]): 'ok' | 'gone' | 'full' {
    return this.write(() => {
      if (!this.isChild(childId)) return 'gone';
      if (!this.book.hasRoom(activities.length)) return 'full';
      for (const activity of activities) this.book.saveActivity(null, { ...activity, children: [childId] });
      this.rows('UPDATE person SET mode = ? WHERE id = ?', MODE.playroom, childId);
      return 'ok';
    });
  }

  /** Puts the family in another time zone, for what is past too. */
  setTimeZone(name: string): void {
    this.write(() => this.rows('UPDATE time_zone SET name = ? WHERE from_ms = (SELECT max(from_ms) FROM time_zone)', name));
  }

  /** Deletes what has been kept for as long as it may be: visits, blocked pages and asks. */
  forget(): void {
    if (this.exists)
      this.write(() => {
        this.history.forget();
        this.asks.end();
        this.timeAsks.end();
      });
  }

  /** When `forget` next has something to do. Null: never, as it stands. */
  forgetAt(): number | null {
    if (!this.exists) return null;
    const due = [this.history.forgetAt(), this.asks.endsAt(), this.timeAsks.endsAt()].filter((at) => at !== null);
    return due.length ? Math.min(...due) : null;
  }

  /** `notify` says to email the admins: for a request that is new, and within the day's emails. */
  request(tokenHash: string, name: string, email: string | null): { state: 'ok'; notify: boolean; computer: string } | { state: 'full' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      this.sweep();
      const again = this.rows('SELECT 1 FROM person_request WHERE email IS ?1 AND (email IS NOT NULL OR name = ?2)', email, name);
      if (again.length) return { state: 'ok', notify: false, computer: device.name };
      if ((this.rows('SELECT count(*) AS n FROM person_request')[0]!.n as number) >= MOST_REQUESTS) return { state: 'full' };
      this.rows('INSERT INTO person_request (device_id, name, email, asked_ms) VALUES (?, ?, ?, ?)', device.id, name, email, this.now());
      return { state: 'ok', notify: this.mayEmail('request'), computer: device.name };
    });
  }

  /**
   * The first answer stands. Yes to a child adds them. Yes to an adult
   * keeps the request, approved, until `invited` says the invitation is sent,
   * so that a failure in between can be tried again but not turned into a no.
   */
  answer(id: number, yes: boolean): { state: 'done' } | { state: 'invite'; name: string; email: string } | { state: 'gone' | 'full' } {
    return this.write(() => {
      this.sweep();
      const [request] = this.rows('SELECT name, email, is_approved FROM person_request WHERE id = ?', id);
      if (!request || (request.is_approved && !yes)) return { state: 'gone' };
      // The request stays as it was, for when there is room, and can still be refused.
      if (yes && !this.hasRoom()) return { state: 'full' };
      if (yes && request.email !== null) {
        this.rows('UPDATE person_request SET is_approved = 1 WHERE id = ?', id);
        return { state: 'invite', name: request.name as string, email: request.email as string };
      }
      if (yes) this.addChild(request.name as string);
      this.rows('DELETE FROM person_request WHERE id = ?', id);
      return { state: 'done' };
    });
  }

  invited(requestId: number): void {
    this.write(() => this.rows('DELETE FROM person_request WHERE id = ? AND is_approved = 1', requestId));
  }

  /** Counts one email of a kind, unless the day's are used up. */
  mayEmail(what: keyof typeof EMAILS): boolean {
    const { kind, most } = EMAILS[what];
    return this.write(() => {
      const day = Math.floor(this.now() / DAY);
      return (
        this.rows(
          `INSERT INTO email_day (kind, day, sent) VALUES (?1, ?2, 1)
           ON CONFLICT (kind) DO UPDATE SET sent = iif(day = ?2, sent + 1, 1), day = ?2 WHERE day <> ?2 OR sent < ?3
           RETURNING sent`,
          kind, day, most,
        ).length > 0
      );
    });
  }

  /** Whether this many more people fit. */
  hasRoom(more = 1): boolean {
    return this.everyone().length + more <= MOST_PEOPLE;
  }

  /** Their number, or null in a full family. */
  addChild(name: string, mode: Mode = MODE.adventure): number | null {
    return this.write(() => {
      if (!this.hasRoom()) return null;
      const taken = this.everyone();
      const free = <T>(all: T[], used: T[]) => all.find((one) => !used.includes(one)) ?? all[taken.length % all.length]!;
      return this.addPerson(
        {
          playerKey: randomCode(),
          name,
          avatar: free(AVATARS, taken.map((p) => p.avatar)),
          color: free(COLORS, taken.map((p) => p.color)),
        },
        null,
        mode,
      );
    });
  }

  /** False when there is no such person, a child would leave kid safe, or an adult would get a mode. */
  edit(id: number, change: { name?: string; kidSafe?: boolean; mode?: Mode }): boolean {
    return this.write(() => {
      const person = this.everyone().find((one) => one.id === id);
      if (!person || (person.isChild ? change.kidSafe === false : change.mode !== undefined)) return false;
      this.rows(
        'UPDATE person SET nickname = ?, kid_safe = ?, mode = ? WHERE id = ?',
        change.name ?? person.name, Number(change.kidSafe ?? person.kidSafe), change.mode ?? person.mode, id,
      );
      // The rules say who wrote a message, by name.
      if (!person.isChild) this.book.changed();
      return true;
    });
  }

  /** Gives a child a new card, which stops the old one, or takes it away. */
  setCard(id: number, wanted: boolean): boolean {
    return this.write(
      () =>
        this.rows(
          'UPDATE person SET card_code = ? WHERE id = ? AND is_child = 1 RETURNING id',
          wanted ? buffer(randomCode()) : null, id,
        ).length > 0,
    );
  }

  removeChild(id: number): boolean {
    return this.write(() => {
      if (!this.rows('DELETE FROM person WHERE id = ? AND is_child = 1 RETURNING id', id).length) return false;
      this.history.sweep();
      return true;
    });
  }

  /** After Postgres has let them go, or their next page would make it again. */
  removeAdult(adultId: number): boolean {
    return this.write(() => {
      this.rows('INSERT INTO removed_adult (id) VALUES (?) ON CONFLICT DO NOTHING', adultId);
      if (!this.rows('DELETE FROM person WHERE adult_id = ? RETURNING id', adultId).length) return false;
      this.book.changed();
      return true;
    });
  }

  /** Its row stays, so that the computer can be told to erase itself however late it asks. */
  removeComputer(id: number): boolean {
    return this.write(() => {
      this.rows('DELETE FROM person_request WHERE device_id = ?', id);
      this.rows('DELETE FROM opening WHERE device_id = ?', id);
      return this.rows('UPDATE device SET removed_ms = ? WHERE id = ? AND removed_ms IS NULL RETURNING id', this.now(), id).length > 0;
    });
  }

  /** Asks for an adult's profile. The code goes in the QR code on the computer. */
  askToOpen(tokenHash: string, personId: number): { state: 'ok'; code: string } | { state: 'gone' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      this.sweep();
      if (!this.rows('SELECT 1 FROM person WHERE id = ? AND is_child = 0', personId).length) return { state: 'gone' };
      const code = randomCode();
      this.rows(
        'INSERT INTO opening (code, device_id, person_id, expires_ms) VALUES (?, ?, ?, ?)',
        buffer(code), device.id, personId, this.now() + OPENING_LASTS,
      );
      return { state: 'ok', code };
    });
  }

  /** What the computer hears. `open` is said once. */
  checkOpening(tokenHash: string, code: string): { state: 'waiting' } | { state: 'open'; personId: number } | { state: 'gone' } | NotJoined {
    return this.asDevice(tokenHash, (device) => {
      this.sweep();
      const [opening] = this.rows('SELECT id, person_id, is_approved FROM opening WHERE code = ? AND device_id = ?', buffer(code), device.id);
      if (!opening) return { state: 'gone' };
      if (!opening.is_approved) return { state: 'waiting' };
      this.rows('DELETE FROM opening WHERE id = ?', opening.id as number);
      return { state: 'open', personId: opening.person_id as number };
    });
  }

  /** The phone's side: the computer that asks, if it asks for this adult's own profile. */
  opening(adultId: number, code: string, approve: boolean): { computer: string } | null {
    return this.write(() => {
      this.sweep();
      const [opening] = this.rows(
        `SELECT o.id, d.name FROM opening o JOIN device d ON d.id = o.device_id JOIN person p ON p.id = o.person_id
         WHERE o.code = ? AND p.adult_id = ?`,
        buffer(code), adultId,
      );
      if (!opening) return null;
      if (approve) this.rows('UPDATE opening SET is_approved = 1 WHERE id = ?', opening.id as number);
      return { computer: opening.name as string };
    });
  }

  private rows(query: string, ...values: SqlValue[]) {
    return this.storage.sql.exec(query, ...values).toArray();
  }

  /** One transaction. The tables are made at the first, so asking about a family that isn't there stores nothing. */
  private write<T>(action: () => T): T {
    const existed = this.exists;
    try {
      return this.storage.transactionSync(() => {
        if (!this.exists) this.storage.sql.exec(SCHEMA);
        this.exists = true;
        return action();
      });
    } catch (error) {
      this.exists = existed;
      throw error;
    }
  }

  private device(tokenHash: string) {
    if (!this.exists) return undefined;
    const [row] = this.rows('SELECT id, name, removed_ms FROM device WHERE token_hash = ?', buffer(tokenHash));
    return row && { id: row.id as number, name: row.name as string, removed: row.removed_ms !== null };
  }

  private asDevice<T>(tokenHash: string, action: (device: { id: number; name: string }) => T): T | NotJoined {
    const device = this.device(tokenHash);
    if (!device) return { state: 'unknown' };
    if (device.removed) return { state: 'removed' };
    return this.write(() => action(device));
  }

  private time(): Time {
    return { nowMs: this.now(), timeZones: this.zones() };
  }

  private zones(): Zone[] {
    return this.rows('SELECT from_ms, name FROM time_zone ORDER BY from_ms').map((row) => ({ fromMs: row.from_ms as number, name: row.name as string }));
  }

  private everyone(): Person[] {
    return this.rows('SELECT * FROM person ORDER BY id').map((row) => ({
      id: row.id as number,
      playerKey: text(row.player_key),
      isChild: row.is_child === 1,
      mode: row.mode as Mode | null,
      adultId: row.adult_id as number | null,
      kidSafe: row.kid_safe === 1,
      name: row.nickname as string,
      cardCode: row.card_code === null ? null : text(row.card_code),
      avatar: row.avatar as string,
      color: row.color as number,
      lastChangedMs: row.last_changed_ms as number,
    }));
  }

  /** A child starts in Adventure: a Playroom with no activities opens nothing. */
  private addPerson(person: NewPerson, adultId: number | null, mode: Mode = MODE.adventure): number {
    return this.rows(
      'INSERT INTO person (player_key, is_child, mode, adult_id, nickname, avatar, color, last_changed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      buffer(person.playerKey), adultId === null ? 1 : 0, adultId === null ? mode : null, adultId, person.name, person.avatar, person.color, this.now(),
    )[0]!.id as number;
  }

  private isChild(id: number) {
    return this.rows('SELECT 1 FROM person WHERE id = ? AND is_child = 1', id).length > 0;
  }

  private personOf(adultId: number): number | null {
    return (this.rows('SELECT id FROM person WHERE adult_id = ?', adultId)[0]?.id as number | undefined) ?? null;
  }
  private isRemoved(adultId: number) {
    return this.rows('SELECT 1 FROM removed_adult WHERE id = ?', adultId).length > 0;
  }

  private addAdult(adult: Adult, you: NewPerson | null) {
    if (this.isRemoved(adult.id) || this.rows('SELECT 1 FROM person WHERE adult_id = ?', adult.id).length) return;
    const taken = this.everyone().length;
    this.addPerson(
      you ?? {
        playerKey: randomCode(),
        name: adult.name,
        avatar: AVATARS[taken % AVATARS.length]!,
        color: COLORS[taken % COLORS.length]!,
      },
      adult.id,
    );
  }

  private hour() {
    return Math.floor(this.now() / HOUR) * HOUR;
  }

  private sweep() {
    this.rows('DELETE FROM person_request WHERE asked_ms < ?', this.now() - REQUEST_LASTS);
    this.rows('DELETE FROM opening WHERE expires_ms < ?', this.now());
  }
}
