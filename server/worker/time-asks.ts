// A child's asks for more time. One waits at a time, and each ends with the
// family's day. Contract: docs/specs/family-data.md -> "Asking for more time".
import type { SqlValue } from './family.ts';
import { dateAt, DAY_MS, type Zone } from './family-time.ts';
import type { Keys } from './history-key.ts';

/** How many of a child's asks in a day are emailed. Later ones still wait on the adults' page. */
export const MOST_EMAILED = 3;

export const TIME_ASKS_SCHEMA = `
CREATE TABLE time_ask (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  asked_ms INTEGER NOT NULL,
  is_allowed INTEGER CHECK (is_allowed IN (0, 1)),           -- NULL: waiting
  key_id INTEGER REFERENCES history_key (id), message BLOB,  -- sealed
  said_by INTEGER REFERENCES person (id) ON DELETE SET NULL, -- the adult who answered
  CHECK ((message IS NULL) = (key_id IS NULL))
);
CREATE UNIQUE INDEX time_ask_waiting ON time_ask (person_id) WHERE is_allowed IS NULL;
CREATE INDEX time_ask_person ON time_ask (person_id);
`;

/** A child who waits to hear whether they get more time. */
export interface WaitingTimeAsk {
  id: number;
  childId: number;
  askedMs: number;
}

/** What a child's computers hear of their last ask of the day. */
export interface SentTimeAsk {
  personId: number;
  askedMs: number;
  /** Null: no adult has answered. */
  isAllowed: boolean | null;
  message: string | null;
  /** What the adult who answered is called now. Null: none has, or they left. */
  saidBy: string | null;
}

/** An adult's answer. */
export type TimeAnswer = { yes: true; minutes: number } | { yes: false; message: string | null };

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];

/** Each call is made inside the family's own transaction. */
export class TimeAsks {
  constructor(
    private readonly rows: Rows,
    private readonly now: () => number,
    private readonly keys: Keys,
    private readonly zones: () => Zone[],
    /** Makes every computer take the rules again. */
    private readonly changed: () => void,
  ) {}

  /** Asking while one waits adds nothing. `notify`: email the adults. */
  add(personId: number): { notify: boolean } {
    this.end();
    if (this.rows('SELECT 1 FROM time_ask WHERE person_id = ? AND is_allowed IS NULL', personId).length) return { notify: false };
    this.rows('INSERT INTO time_ask (person_id, asked_ms) VALUES (?, ?)', personId, this.now());
    this.changed();
    return { notify: (this.rows('SELECT count(*) AS n FROM time_ask WHERE person_id = ?', personId)[0]!.n as number) <= MOST_EMAILED };
  }

  /** Every ask no adult has answered, oldest first. */
  waiting(): WaitingTimeAsk[] {
    this.end();
    return this.rows('SELECT id, person_id, asked_ms FROM time_ask WHERE is_allowed IS NULL ORDER BY id').map((row) => ({
      id: row.id as number, childId: row.person_id as number, askedMs: row.asked_ms as number,
    }));
  }

  /** Each child's last ask of today, answered or not. */
  last(): SentTimeAsk[] {
    this.keys.clear();
    this.end();
    return this.rows(
      `SELECT a.person_id, a.asked_ms, a.is_allowed, a.key_id, a.message, n.nickname AS said_by FROM time_ask a LEFT JOIN person n ON n.id = a.said_by
       WHERE a.id IN (SELECT max(id) FROM time_ask GROUP BY person_id) ORDER BY a.person_id`,
    ).map((row) => ({
      personId: row.person_id as number,
      askedMs: row.asked_ms as number,
      isAllowed: row.is_allowed === null ? null : row.is_allowed === 1,
      message: this.keys.opened('message', row.key_id, row.message),
      saidBy: row.said_by as string | null,
    }));
  }

  /** The child whose ask waits. Null: it was answered, or it ended. */
  whose(id: number): number | null {
    this.end();
    return (this.rows('SELECT person_id FROM time_ask WHERE id = ? AND is_allowed IS NULL', id)[0]?.person_id as number | undefined) ?? null;
  }

  /** An adult gave a child time: that is a yes to what they asked, if they did. */
  allow(personId: number, by: number | null): void {
    this.end();
    this.rows('UPDATE time_ask SET is_allowed = 1, said_by = ? WHERE person_id = ? AND is_allowed IS NULL', by, personId);
    this.changed();
  }

  /** The first adult's answer stands. `by`: that adult. */
  refuse(id: number, message: string | null, by: number | null): 'ok' | 'gone' {
    if (this.whose(id) === null) return 'gone';
    this.keys.clear();
    const { id: keyId, key } = this.keys.newest();
    const [sealedBy, sealed] = message === null ? [null, null] : [keyId, Uint8Array.from(key.seal('message', message)).buffer];
    this.rows('UPDATE time_ask SET is_allowed = 0, key_id = ?, message = ?, said_by = ? WHERE id = ?', sealedBy, sealed, by, id);
    this.changed();
    return 'ok';
  }

  /** Deletes what was asked on another day. */
  end(): void {
    const today = dateAt(this.zones(), this.now());
    for (const ask of this.rows('SELECT id, asked_ms FROM time_ask'))
      if (dateAt(this.zones(), ask.asked_ms as number) !== today) this.rows('DELETE FROM time_ask WHERE id = ?', ask.id as number);
  }

  /** When `end` next has something to do, at the latest. Null: no child asked. */
  endsAt(): number | null {
    const first = this.rows('SELECT min(asked_ms) AS ms FROM time_ask')[0]!.ms as number | null;
    return first === null ? null : first + DAY_MS;
  }
}
