// What a family's children may open: the activities and blocks an adult's
// phone writes, which each computer takes whole when they change. Nothing here
// decides whether a page opens: only a computer does.
// Contract: docs/specs/family-data.md -> "Playroom and Adventure".
import type { SqlValue } from './family.ts';
import type { Keys } from './history-key.ts';

export const RULES_SCHEMA = `
-- Counts each change of an activity, a block or a limit.
CREATE TABLE rules (
  id INTEGER PRIMARY KEY CHECK (id = 1), -- one row, from the first change
  version INTEGER NOT NULL
);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  name BLOB NOT NULL, start_url BLOB NOT NULL, -- sealed
  is_candy INTEGER NOT NULL CHECK (is_candy IN (0, 1))
);
CREATE TABLE activity_place (
  activity_id INTEGER NOT NULL REFERENCES activity (id) ON DELETE CASCADE,
  digest BLOB NOT NULL, -- of the place
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  place BLOB NOT NULL, -- sealed
  PRIMARY KEY (activity_id, digest)
) WITHOUT ROWID;
CREATE TABLE activity_for (
  activity_id INTEGER NOT NULL REFERENCES activity (id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE -- NULL: every child
);
CREATE UNIQUE INDEX activity_for_once ON activity_for (activity_id, ifnull(person_id, 0));
CREATE INDEX activity_for_person ON activity_for (person_id);
CREATE TABLE block (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE, -- NULL: every child
  digest BLOB NOT NULL, -- of the place
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  place BLOB NOT NULL, message BLOB, -- sealed
  said_by INTEGER REFERENCES person (id) ON DELETE SET NULL -- the adult whose message it is, or who blocked it
);
CREATE UNIQUE INDEX block_once ON block (digest, ifnull(person_id, 0));
CREATE INDEX block_person ON block (person_id);
CREATE TABLE favorite (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  PRIMARY KEY (person_id, page_id)
) WITHOUT ROWID;
CREATE INDEX favorite_page ON favorite (page_id);
CREATE TABLE blocked (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  blocked_ms INTEGER NOT NULL, -- the first time
  device_id INTEGER NOT NULL REFERENCES device (id),
  device_blocked_id INTEGER NOT NULL, -- that computer's own number for it
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL, -- NULL: in none
  reason INTEGER NOT NULL CHECK (reason IN (1, 2, 3)), -- no rule names it, a block, kid safe
  block_id INTEGER REFERENCES block (id) ON DELETE SET NULL, -- the one that won
  times INTEGER NOT NULL CHECK (times > 0),
  PRIMARY KEY (person_id, blocked_ms, device_id, device_blocked_id)
) WITHOUT ROWID;
CREATE INDEX blocked_page ON blocked (page_id);
CREATE INDEX blocked_activity ON blocked (activity_id);
CREATE INDEX blocked_block ON blocked (block_id);
CREATE TABLE ask (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,
  asked_ms INTEGER NOT NULL,
  is_allowed INTEGER CHECK (is_allowed IN (0, 1)), -- NULL: waiting
  emailed_ms INTEGER, -- NULL: no email was sent for it
  key_id INTEGER REFERENCES history_key (id), message BLOB, -- sealed
  said_by INTEGER REFERENCES person (id) ON DELETE SET NULL, -- the adult who answered
  CHECK ((message IS NULL) = (key_id IS NULL))
);
CREATE UNIQUE INDEX ask_waiting ON ask (person_id, page_id) WHERE is_allowed IS NULL;
CREATE INDEX ask_page ON ask (page_id);
CREATE INDEX ask_activity ON ask (activity_id);
CREATE TABLE ask_block ( -- every block that covered the page
  ask_id INTEGER NOT NULL REFERENCES ask (id) ON DELETE CASCADE,
  block_id INTEGER NOT NULL REFERENCES block (id) ON DELETE CASCADE,
  PRIMARY KEY (ask_id, block_id)
) WITHOUT ROWID;
CREATE INDEX ask_block_block ON ask_block (block_id);
`;

/** What happens to a page no rule names: in Playroom it is blocked, in Adventure it opens. */
export const MODE = { playroom: 1, adventure: 2 } as const;
export type Mode = (typeof MODE)[keyof typeof MODE];

/** In one family. */
export const MOST_ACTIVITIES = 200;
export const MOST_BLOCKS = 500;
/** In one activity. */
export const MOST_PLACES = 100;

export interface NewActivity {
  name: string;
  startUrl: string;
  /** Each as `placeOf` spells it. */
  places: string[];
  /** What time on it counts as: candy, or veggies. */
  isCandy: boolean;
  /** The children who have it, or none of them. Null: every child. */
  children: number[] | null;
}
export interface Activity extends NewActivity {
  id: number;
}
export interface NewBlock {
  /** Null: every child. */
  personId: number | null;
  place: string;
  message: string | null;
}
export interface Block extends NewBlock {
  id: number;
  /** What the adult who wrote it is called now. Null: they left. */
  saidBy: string | null;
}
export interface Rules {
  version: number;
  activities: Activity[];
  blocks: Block[];
}

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];
const blob = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;

/** Each call is made inside the family's own transaction. */
export class RuleBook {
  constructor(
    private readonly rows: Rows,
    private readonly keys: Keys,
  ) {}

  /** 0 for a family that never had a rule, as on a computer that has just joined. */
  version(): number {
    return (this.rows('SELECT version FROM rules')[0]?.version as number | undefined) ?? 0;
  }

  all(): Rules {
    this.keys.clear();
    const places = new Map<number, string[]>();
    for (const row of this.rows('SELECT activity_id, key_id, place FROM activity_place')) {
      const id = row.activity_id as number;
      places.set(id, [...(places.get(id) ?? []), this.keys.opened('place', row.key_id, row.place)!]);
    }
    const children = new Map<number, number[] | null>();
    for (const row of this.rows('SELECT activity_id, person_id FROM activity_for ORDER BY person_id')) {
      const id = row.activity_id as number;
      children.set(id, row.person_id === null ? null : [...(children.get(id) ?? []), row.person_id as number]);
    }
    return {
      version: this.version(),
      activities: this.rows('SELECT * FROM activity ORDER BY id').map((row) => {
        const id = row.id as number;
        return {
          id,
          name: this.keys.opened('activity', row.key_id, row.name)!,
          startUrl: this.keys.opened('url', row.key_id, row.start_url)!,
          places: (places.get(id) ?? []).sort(),
          isCandy: row.is_candy === 1,
          // Kept when its last child is gone, so that it can be given again.
          children: children.has(id) ? children.get(id)! : [],
        };
      }),
      blocks: this.rows('SELECT b.*, n.nickname AS said_by FROM block b LEFT JOIN person n ON n.id = b.said_by ORDER BY b.id').map((row) => ({
        id: row.id as number,
        personId: row.person_id as number | null,
        place: this.keys.opened('place', row.key_id, row.place)!,
        message: this.keys.opened('message', row.key_id, row.message),
        saidBy: row.said_by as string | null,
      })),
    };
  }

  hasRoom(activities: number): boolean {
    return this.count('activity') + activities <= MOST_ACTIVITIES;
  }

  /** Makes an activity, or changes the one with this number. Its number, or why not. */
  saveActivity(id: number | null, activity: NewActivity): number | 'gone' | 'full' {
    this.keys.clear();
    if (activity.children?.some((child) => !this.isChild(child))) return 'gone';
    const { id: keyId, key } = this.keys.newest();
    const values = [keyId, blob(key.seal('activity', activity.name)), blob(key.seal('url', activity.startUrl)), Number(activity.isCandy)] as const;
    if (id === null) {
      if (!this.hasRoom(1)) return 'full';
      id = this.rows('INSERT INTO activity (key_id, name, start_url, is_candy) VALUES (?, ?, ?, ?) RETURNING id', ...values)[0]!.id as number;
    } else if (!this.rows('UPDATE activity SET key_id = ?, name = ?, start_url = ?, is_candy = ? WHERE id = ? RETURNING id', ...values, id).length) return 'gone';
    this.rows('DELETE FROM activity_place WHERE activity_id = ?', id);
    for (const place of new Set(activity.places))
      this.rows(
        'INSERT INTO activity_place (activity_id, digest, key_id, place) VALUES (?, ?, ?, ?)',
        id, blob(key.digest('place', place)), keyId, blob(key.seal('place', place)),
      );
    this.rows('DELETE FROM activity_for WHERE activity_id = ?', id);
    for (const child of activity.children === null ? [null] : new Set(activity.children))
      this.rows('INSERT INTO activity_for (activity_id, person_id) VALUES (?, ?)', id, child);
    this.changed();
    return id;
  }

  /** Adds places to an activity, for everyone who has it. Whoever calls it sees that they fit. */
  addPlaces(id: number, places: string[]): void {
    this.keys.clear();
    const { id: keyId, key } = this.keys.newest();
    for (const place of new Set(places))
      this.rows(
        'INSERT INTO activity_place (activity_id, digest, key_id, place) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
        id, blob(key.digest('place', place)), keyId, blob(key.seal('place', place)),
      );
    this.changed();
  }

  /** Removes the block a child has of their own on exactly this place. */
  removeOwnBlock(personId: number, place: string): void {
    this.keys.clear();
    // One sealed with an older key has that key's digest.
    for (const { id, key_id } of this.rows('SELECT id, key_id FROM block WHERE person_id = ?', personId))
      if (this.removed(this.rows('DELETE FROM block WHERE id = ? AND digest = ? RETURNING id', id as number, blob(this.keys.of(key_id as number).digest('place', place))))) return;
  }

  /** False when there is none. */
  removeActivity(id: number): boolean {
    return this.removed(this.rows('DELETE FROM activity WHERE id = ? RETURNING id', id));
  }

  /**
   * Blocks a place, or changes the message of the block it has for that child
   * already. `by`: the adult, whose the words are unless they were there.
   */
  saveBlock({ personId, place, message }: NewBlock, by: number | null): number | 'gone' | 'full' {
    this.keys.clear();
    if (personId !== null && !this.isChild(personId)) return 'gone';
    const { id: keyId, key } = this.keys.newest();
    const digest = blob(key.digest('place', place));
    const sealed = [keyId, blob(key.seal('place', place)), message === null ? null : blob(key.seal('message', message))] as const;
    const [known] = this.rows('SELECT id, key_id, message, said_by FROM block WHERE digest = ? AND person_id IS ?', digest, personId);
    if (!known && this.count('block') >= MOST_BLOCKS) return 'full';
    const saidBy = known && this.keys.opened('message', known.key_id, known.message) === message ? (known.said_by as number | null) : by;
    const row = known
      ? this.rows('UPDATE block SET key_id = ?, place = ?, message = ?, said_by = ? WHERE id = ? RETURNING id', ...sealed, saidBy, known.id as number)[0]!
      : this.rows('INSERT INTO block (key_id, place, message, said_by, digest, person_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id', ...sealed, saidBy, digest, personId)[0]!;
    this.changed();
    return row.id as number;
  }

  /** False when there is none. */
  removeBlock(id: number): boolean {
    return this.removed(this.rows('DELETE FROM block WHERE id = ? RETURNING id', id));
  }

  private removed(rows: unknown[]): boolean {
    if (rows.length) this.changed();
    return rows.length > 0;
  }
  /** Makes every computer take the rules again, with the favorites and the asks. */
  changed() {
    this.rows('INSERT INTO rules (id, version) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET version = version + 1');
  }
  private count(table: 'activity' | 'block') {
    return this.rows(`SELECT count(*) AS n FROM ${table}`)[0]!.n as number;
  }
  private isChild(id: number) {
    return this.rows('SELECT 1 FROM person WHERE id = ? AND is_child = 1', id).length > 0;
  }
}
