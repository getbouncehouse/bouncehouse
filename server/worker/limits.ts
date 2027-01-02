// What limits a child's time: an amount for a day, for candy and for an
// activity, bedtimes, and the extra time an adult gave. An adult's phone writes
// them, and each computer takes them with the other rules. Only a computer
// decides when they stop a child.
// Contract: docs/specs/family-data.md -> "Limits".
import type { SqlValue } from './family.ts';

export const LIMITS_SCHEMA = `
CREATE TABLE time_limit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE, -- NULL: every child
  kind INTEGER NOT NULL CHECK (kind IN (1, 2, 3)), -- the day, candy, an activity
  activity_id INTEGER REFERENCES activity (id) ON DELETE CASCADE,
  school_ms INTEGER CHECK (school_ms >= 0), -- NULL: no limit
  weekend_ms INTEGER CHECK (weekend_ms >= 0),
  CHECK ((kind = 3) = (activity_id IS NOT NULL))
);
CREATE UNIQUE INDEX time_limit_once ON time_limit (kind, ifnull(activity_id, 0), ifnull(person_id, 0));
CREATE INDEX time_limit_person ON time_limit (person_id);
CREATE INDEX time_limit_activity ON time_limit (activity_id);
CREATE TABLE bedtime ( -- minutes after noon, until the next noon: 480 is 8 in the evening; both NULL: none
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER UNIQUE REFERENCES person (id) ON DELETE CASCADE, -- NULL: every child
  school_from INTEGER, school_until INTEGER,
  weekend_from INTEGER, weekend_until INTEGER,
  CHECK ((school_from IS NULL) = (school_until IS NULL)),
  CHECK ((weekend_from IS NULL) = (weekend_until IS NULL)),
  CHECK (school_from IS NULL OR (0 <= school_from AND school_from < school_until AND school_until <= 1440)),
  CHECK (weekend_from IS NULL OR (0 <= weekend_from AND weekend_from < weekend_until AND weekend_until <= 1440))
);
CREATE UNIQUE INDEX bedtime_shared ON bedtime (1) WHERE person_id IS NULL;
CREATE TABLE week ( -- one row, from the first change
  id INTEGER PRIMARY KEY CHECK (id = 1),
  weekend INTEGER NOT NULL CHECK (weekend BETWEEN 0 AND 127) -- 1 for Sunday, 2 for Monday, to 64
);
CREATE TABLE extra_time (
  person_id INTEGER PRIMARY KEY REFERENCES person (id) ON DELETE CASCADE,
  given_ms INTEGER NOT NULL, until_ms INTEGER NOT NULL, -- given is the last time any was
  CHECK (given_ms < until_ms)
);
`;

/** What an amount of time is for. */
export const KIND = { day: 1, candy: 2, activity: 3 } as const;
export type LimitKind = (typeof KIND)[keyof typeof KIND];
/** Saturday and Sunday. */
export const USUAL_WEEKEND = 65;
/** Minutes an adult may give. */
export const GIVEN = [15, 30, 60] as const;
export const NIGHT_MINUTES = 1440;

/** Time for a day. Null: no limit on those days. */
export interface Amounts {
  schoolMs: number | null;
  weekendMs: number | null;
}
export interface LimitOf {
  /** Null: every child. */
  personId: number | null;
  kind: LimitKind;
  /** For an activity's limit alone. */
  activityId: number | null;
}
export type TimeLimit = LimitOf & Amounts;
/** In minutes after noon, until the next noon. */
export interface Night {
  from: number;
  until: number;
}
/** By the day a night ends on. Null: no bedtime. */
export interface Nights {
  school: Night | null;
  weekend: Night | null;
}
export interface Bedtime extends Nights {
  /** Null: every child. */
  personId: number | null;
}
/** What every computer keeps of them. */
export interface Limits {
  limits: TimeLimit[];
  bedtimes: Bedtime[];
  /** The weekend days: 1 for Sunday, 2 for Monday, to 64. */
  weekend: number;
  extra: { personId: number; givenMs: number; untilMs: number }[];
}

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];

/** Each call is made inside the family's own transaction. */
export class LimitBook {
  constructor(
    private readonly rows: Rows,
    private readonly now: () => number,
    /** Makes every computer take the rules again. */
    private readonly changed: () => void,
  ) {}

  all(): Limits {
    const night = (from: unknown, until: unknown): Night | null => (from === null ? null : { from: from as number, until: until as number });
    return {
      limits: this.rows('SELECT person_id, kind, activity_id, school_ms, weekend_ms FROM time_limit ORDER BY id').map((row) => ({
        personId: row.person_id as number | null,
        kind: row.kind as LimitKind,
        activityId: row.activity_id as number | null,
        schoolMs: row.school_ms as number | null,
        weekendMs: row.weekend_ms as number | null,
      })),
      bedtimes: this.rows('SELECT * FROM bedtime ORDER BY id').map((row) => ({
        personId: row.person_id as number | null,
        school: night(row.school_from, row.school_until),
        weekend: night(row.weekend_from, row.weekend_until),
      })),
      weekend: (this.rows('SELECT weekend FROM week')[0]?.weekend as number | undefined) ?? USUAL_WEEKEND,
      extra: this.rows('SELECT person_id, given_ms, until_ms FROM extra_time ORDER BY person_id').map((row) => ({
        personId: row.person_id as number,
        givenMs: row.given_ms as number,
        untilMs: row.until_ms as number,
      })),
    };
  }

  /** Sets a limit. Null takes it away, which gives a child the one for every child again. */
  save({ personId, kind, activityId }: LimitOf, amounts: Amounts | null): 'ok' | 'gone' {
    if (!this.isFor(personId) || (activityId !== null && !this.rows('SELECT 1 FROM activity WHERE id = ?', activityId).length)) return 'gone';
    this.rows('DELETE FROM time_limit WHERE person_id IS ? AND kind = ? AND activity_id IS ?', personId, kind, activityId);
    if (amounts)
      this.rows('INSERT INTO time_limit (person_id, kind, activity_id, school_ms, weekend_ms) VALUES (?, ?, ?, ?, ?)', personId, kind, activityId, amounts.schoolMs, amounts.weekendMs);
    this.changed();
    return 'ok';
  }

  /** Sets a bedtime. Null takes it away, which gives a child the one for every child again. */
  saveBedtime(personId: number | null, nights: Nights | null): 'ok' | 'gone' {
    if (!this.isFor(personId)) return 'gone';
    this.rows('DELETE FROM bedtime WHERE person_id IS ?', personId);
    if (nights)
      this.rows(
        'INSERT INTO bedtime (person_id, school_from, school_until, weekend_from, weekend_until) VALUES (?, ?, ?, ?, ?)',
        personId, nights.school?.from ?? null, nights.school?.until ?? null, nights.weekend?.from ?? null, nights.weekend?.until ?? null,
      );
    this.changed();
    return 'ok';
  }

  setWeekend(days: number): void {
    this.rows('INSERT INTO week (id, weekend) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET weekend = ?1', days);
    this.changed();
  }

  /** Gives a child more time, from now or from the end of what they have. Until when. */
  give(personId: number, minutes: number): { untilMs: number } | 'gone' {
    if (!this.isChild(personId)) return 'gone';
    const now = this.now();
    const [row] = this.rows(
      `INSERT INTO extra_time (person_id, given_ms, until_ms) VALUES (?1, ?2, ?2 + ?3)
       ON CONFLICT (person_id) DO UPDATE SET given_ms = ?2, until_ms = max(until_ms, ?2) + ?3 RETURNING until_ms`,
      personId, now, minutes * 60_000,
    );
    this.changed();
    return { untilMs: row!.until_ms as number };
  }

  private isFor(personId: number | null) {
    return personId === null || this.isChild(personId);
  }
  private isChild(id: number) {
    return this.rows('SELECT 1 FROM person WHERE id = ? AND is_child = 1', id).length > 0;
  }
}
