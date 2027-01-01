// A family's history, in its Durable Object: what its computers send of each
// child's visits, and reading it back. Contract: docs/specs/family-data.md ->
// "Keeping history on the server".
import type { SqlValue } from './family.ts';
import { dateAt, spans, spread, type Zone } from './family-time.ts';
import { HistoryKey, type Kind } from './history-key.ts';

export const HISTORY_SCHEMA = `
CREATE TABLE history_key (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  locked BLOB NOT NULL, -- the family's key, locked with the Worker's secret
  made_ms INTEGER NOT NULL
);
CREATE TABLE site (
  id INTEGER PRIMARY KEY,
  digest BLOB NOT NULL UNIQUE,
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  domain BLOB NOT NULL -- sealed
);
CREATE TABLE page (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES site (id),
  digest BLOB NOT NULL, -- of the URL, or of the site alone
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  url BLOB, title BLOB, -- sealed; a NULL url is the site's sign-in pages
  UNIQUE (person_id, digest)
);
CREATE INDEX page_site ON page (site_id, person_id);
CREATE TABLE visit (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  started_ms INTEGER NOT NULL,
  device_id INTEGER NOT NULL REFERENCES device (id),
  device_visit_id INTEGER NOT NULL, -- that computer's own number for it
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  last_ms INTEGER NOT NULL,
  active_ms INTEGER NOT NULL,
  unshared_ms INTEGER NOT NULL,
  PRIMARY KEY (person_id, started_ms, device_id, device_visit_id),
  CHECK (unshared_ms BETWEEN 0 AND active_ms),
  CHECK (active_ms <= last_ms - started_ms)
) WITHOUT ROWID;
CREATE INDEX visit_page ON visit (page_id);
`;

const DAY = 24 * 60 * 60_000;
/** 13 months. */
export const KEPT_MS = 396 * DAY;
/** Visits in one answer. */
const PAGE = 100;

/** A visit as the computer it happened on sends it. */
export interface SentVisit {
  /** That computer's own number for it. */
  id: number;
  personId: number;
  startedMs: number;
  lastMs: number;
  activeMs: number;
  unsharedMs: number;
  site: string;
  /** Null: the site's sign-in pages. */
  url: string | null;
  title: string | null;
}
/** The whole key of one child's visit. */
export interface VisitKey {
  startedMs: number;
  deviceId: number;
  visitId: number;
}
export interface ReadVisit extends VisitKey {
  lastMs: number;
  activeMs: number;
  site: { id: number; domain: string };
  url: string | null;
  title: string | null;
}
export interface VisitsPage {
  visits: ReadVisit[];
  /** Where the next page starts. Null: that was all. */
  before: VisitKey | null;
}

/** A child's time on one site over some dates. */
export interface SiteTime {
  id: number;
  domain: string;
  activeMs: number;
  visits: number;
}
export interface Sites {
  /** The child's own time: what two panes counted at once is here once. */
  totalMs: number;
  sites: SiteTime[];
}
/** A day with any time, and the time in each of its hours, 0 to 23. */
export interface DayHours {
  date: string;
  ms: number[];
}

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];
const blob = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;
const bytes = (value: unknown) => new Uint8Array(value as ArrayBuffer);

/** Each call is made inside the family's own transaction. */
export class History {
  /** For one call: a transaction undone later takes a key it made with it. */
  private readonly keys = new Map<number, HistoryKey>();

  constructor(
    private readonly rows: Rows,
    private readonly now: () => number,
    private readonly secret: string | undefined,
  ) {}

  /** Keeps each visit as far as it has counted, and drops those it will not keep. */
  take(deviceId: number, visits: SentVisit[]): void {
    this.keys.clear();
    const children = new Set(this.rows('SELECT id FROM person WHERE is_child = 1').map((row) => row.id as number));
    const [oldest, newest] = [this.now() - KEPT_MS, this.now() + DAY];
    for (const visit of visits) {
      // One far ahead is a clock that was wrong, and would never grow old.
      if (!children.has(visit.personId) || visit.startedMs < oldest || visit.startedMs > newest) continue;
      const page = this.page(visit);
      this.rows(
        `INSERT INTO visit (person_id, started_ms, device_id, device_visit_id, page_id, last_ms, active_ms, unshared_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET last_ms = max(last_ms, excluded.last_ms), active_ms = excluded.active_ms, unshared_ms = max(unshared_ms, excluded.unshared_ms)
         WHERE excluded.active_ms > active_ms`,
        visit.personId, visit.startedMs, deviceId, visit.id, page, visit.lastMs, visit.activeMs, visit.unsharedMs,
      );
    }
  }

  /** One child's visits, newest first, of one site or all. */
  visits(personId: number, siteId: number | null, before: VisitKey | null): VisitsPage {
    this.keys.clear();
    const found = this.rows(
      `SELECT v.started_ms, v.device_id, v.device_visit_id, v.last_ms, v.active_ms, p.key_id AS page_key, p.url, p.title, s.id AS site_id, s.key_id AS site_key, s.domain
       FROM visit v JOIN page p ON p.id = v.page_id JOIN site s ON s.id = p.site_id
       WHERE v.person_id = ?1 AND (?2 IS NULL OR p.site_id = ?2) AND (v.started_ms, v.device_id, v.device_visit_id) < (?3, ?4, ?5)
       ORDER BY v.started_ms DESC, v.device_id DESC, v.device_visit_id DESC LIMIT ?6`,
      personId, siteId, before?.startedMs ?? Number.MAX_SAFE_INTEGER, before?.deviceId ?? 0, before?.visitId ?? 0, PAGE + 1,
    );
    const visits = found.slice(0, PAGE).map((row): ReadVisit => ({
      startedMs: row.started_ms as number,
      deviceId: row.device_id as number,
      visitId: row.device_visit_id as number,
      lastMs: row.last_ms as number,
      activeMs: row.active_ms as number,
      site: { id: row.site_id as number, domain: this.opened('domain', row.site_key, row.domain)! },
      url: this.opened('url', row.page_key, row.url),
      title: this.opened('title', row.page_key, row.title),
    }));
    const last = visits.at(-1);
    return { visits, before: found.length > PAGE && last ? { startedMs: last.startedMs, deviceId: last.deviceId, visitId: last.visitId } : null };
  }

  /** Time on each site over the family's dates, both included, most first. */
  sites(personId: number, zones: Zone[], from: string, to: string): Sites {
    this.keys.clear();
    const found = new Map<number, SiteTime>();
    let totalMs = 0;
    for (const [start, end] of spans(zones, from, to))
      for (const row of this.rows(
        `SELECT s.id, s.key_id, s.domain, sum(v.active_ms) AS active, sum(v.unshared_ms) AS unshared, count(*) AS visits
         FROM visit v JOIN page p ON p.id = v.page_id JOIN site s ON s.id = p.site_id
         WHERE v.person_id = ? AND v.started_ms >= ? AND v.started_ms < ? GROUP BY s.id`,
        personId, start, end,
      )) {
        const id = row.id as number;
        const site = found.get(id) ?? { id, domain: this.opened('domain', row.key_id, row.domain)!, activeMs: 0, visits: 0 };
        site.activeMs += row.active as number;
        site.visits += row.visits as number;
        totalMs += row.unshared as number;
        found.set(id, site);
      }
    return { totalMs, sites: [...found.values()].sort((a, b) => b.activeMs - a.activeMs || a.id - b.id) };
  }

  /** Time in each hour of each of the family's dates that has any, both included, oldest first. */
  hours(personId: number, zones: Zone[], from: string, to: string): DayHours[] {
    const days = new Map<string, number[]>();
    for (const [start, end] of spans(zones, from, to))
      for (const row of this.rows('SELECT started_ms, last_ms, unshared_ms FROM visit WHERE person_id = ? AND started_ms >= ? AND started_ms < ?', personId, start, end)) {
        const began = row.started_ms as number;
        // All of it is on the day it started in.
        const date = dateAt(zones, began);
        const ms = days.get(date) ?? Array<number>(24).fill(0);
        days.set(date, ms);
        spread(zones, began, row.last_ms as number, row.unshared_ms as number, (hour, part) => (ms[hour]! += part));
      }
    return [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, ms]) => ({ date, ms: ms.map(Math.round) }));
  }

  /** Deletes what is past 13 months: by person, since a visit's key starts with one. */
  forget(): void {
    for (const { id } of this.rows('SELECT id FROM person WHERE is_child = 1'))
      this.rows('DELETE FROM visit WHERE person_id = ? AND started_ms < ?', id as number, this.now() - KEPT_MS);
    this.sweep();
  }

  /** When the oldest visit is past 13 months. Null: there is none. */
  forgetAt(): number | null {
    const oldest = this.rows('SELECT (SELECT min(started_ms) FROM visit WHERE person_id = person.id) AS ms FROM person WHERE is_child = 1')
      .flatMap(({ ms }) => (ms === null ? [] : [ms as number]));
    return oldest.length ? Math.min(...oldest) + KEPT_MS : null;
  }

  /** Deletes each page with no visit, and each site with no page. */
  sweep(): void {
    this.rows('DELETE FROM page WHERE NOT EXISTS (SELECT 1 FROM visit WHERE page_id = page.id)');
    this.rows('DELETE FROM site WHERE NOT EXISTS (SELECT 1 FROM page WHERE site_id = site.id)');
  }

  private page({ personId, site, url, title }: SentVisit): number {
    const { id: keyId, key } = this.key();
    const digest = blob(url === null ? key.digest('sign-in pages', site) : key.digest('url', url));
    const [known] = this.rows('SELECT id, key_id, title FROM page WHERE person_id = ? AND digest = ?', personId, digest);
    if (known) {
      if (title !== null && title !== this.opened('title', known.key_id, known.title))
        this.rows('UPDATE page SET title = ? WHERE id = ?', blob(this.keyOf(known.key_id as number).seal('title', title)), known.id as number);
      return known.id as number;
    }
    const sealed = (kind: Kind, value: string | null) => (value === null ? null : blob(key.seal(kind, value)));
    return this.rows(
      'INSERT INTO page (person_id, site_id, digest, key_id, url, title) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      personId, this.site(site), digest, keyId, sealed('url', url), sealed('title', title),
    )[0]!.id as number;
  }

  private site(domain: string): number {
    const { id: keyId, key } = this.key();
    const digest = blob(key.digest('domain', domain));
    const [known] = this.rows('SELECT id FROM site WHERE digest = ?', digest);
    const row = known ?? this.rows('INSERT INTO site (digest, key_id, domain) VALUES (?, ?, ?) RETURNING id', digest, keyId, blob(key.seal('domain', domain)))[0]!;
    return row.id as number;
  }

  /** The key to seal with, made the first time. */
  private key(): { id: number; key: HistoryKey } {
    const [newest] = this.rows('SELECT id FROM history_key ORDER BY id DESC LIMIT 1');
    const id = (newest ?? this.rows('INSERT INTO history_key (locked, made_ms) VALUES (?, ?) RETURNING id', blob(HistoryKey.make().lock(this.held())), this.now())[0]!).id as number;
    return { id, key: this.keyOf(id) };
  }

  private keyOf(id: number): HistoryKey {
    let key = this.keys.get(id);
    if (!key) {
      key = HistoryKey.unlock(bytes(this.rows('SELECT locked FROM history_key WHERE id = ?', id)[0]!.locked), this.held());
      this.keys.set(id, key);
    }
    return key;
  }

  private held(): string {
    if (!this.secret) throw new Error('The Worker has no HISTORY_SECRET');
    return this.secret;
  }

  private opened(kind: Kind, keyId: unknown, sealed: unknown): string | null {
    return sealed === null ? null : this.keyOf(keyId as number).open(kind, bytes(sealed));
  }
}
