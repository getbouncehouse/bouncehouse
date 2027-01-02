// A family's history, in its Durable Object: what its computers send of each
// child's visits, and reading it back. Contract: docs/specs/family-data.md ->
// "Keeping history on the server".
import type { SqlValue } from './family.ts';
import { dateAt, spans, spread, type Zone } from './family-time.ts';
import type { Keys, Kind } from './history-key.ts';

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
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL, -- NULL: none covered it
  last_ms INTEGER NOT NULL,
  active_ms INTEGER NOT NULL,
  unshared_ms INTEGER NOT NULL,
  candy_ms INTEGER NOT NULL, -- 0 for veggies
  activity_ms INTEGER NOT NULL, -- 0 in no activity
  PRIMARY KEY (person_id, started_ms, device_id, device_visit_id),
  CHECK (unshared_ms BETWEEN 0 AND active_ms),
  CHECK (candy_ms BETWEEN 0 AND active_ms),
  CHECK (activity_ms BETWEEN 0 AND active_ms),
  CHECK (active_ms <= last_ms - started_ms)
) WITHOUT ROWID;
CREATE INDEX visit_page ON visit (page_id);
CREATE INDEX visit_activity ON visit (activity_id);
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
  /** The activity that covered the page. Null: none. */
  activityId: number | null;
  /** What of it counted toward candy, and toward the activity. */
  candyMs: number;
  activityMs: number;
  site: string;
  /** Null: the site's sign-in pages. */
  url: string | null;
  title: string | null;
}
/** Why a page was blocked: no rule names it, a block, or kid safe. */
export const REASON = { unnamed: 1, block: 2, kidSafe: 3 } as const;
export type Reason = (typeof REASON)[keyof typeof REASON];

/** A page a child was kept from, as the computer it happened on sends it. */
export interface SentBlocked {
  /** That computer's own number for it. */
  id: number;
  personId: number;
  /** The first time. */
  blockedMs: number;
  site: string;
  url: string;
  activityId: number | null;
  reason: Reason;
  blockId: number | null;
  times: number;
}
export interface ReadBlocked extends BlockedKey {
  site: string;
  url: string | null;
  reason: Reason;
  times: number;
  /** The activity the child was in, if it is still there. */
  activity: string | null;
}
/** The whole key of one child's blocked page. */
export interface BlockedKey {
  blockedMs: number;
  deviceId: number;
  blockedId: number;
}
export interface BlockedPages {
  blocked: ReadBlocked[];
  before: BlockedKey | null;
}
/** Pages one child may star. */
export const MOST_FAVORITES = 100;
/** A page a child starred. */
export interface Favorite {
  site: string;
  url: string;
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
/** What some visits of one child count toward each of their limits. */
export interface Counted {
  personId: number;
  dayMs: number;
  candyMs: number;
  activities: { id: number; ms: number }[];
}
/** A day with any time, and the time in each of its hours, 0 to 23. */
export interface DayHours {
  date: string;
  ms: number[];
}

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];
const blob = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;

/** Each call is made inside the family's own transaction. */
export class History {
  constructor(
    private readonly rows: Rows,
    private readonly now: () => number,
    private readonly keys: Keys,
  ) {}

  /** Keeps each visit as far as it has counted, and drops those it will not keep. */
  take(deviceId: number, visits: SentVisit[]): void {
    this.keys.clear();
    const keeps = this.keeps();
    for (const visit of visits) {
      if (!keeps(visit.personId, visit.startedMs)) continue;
      const page = this.page(visit);
      // The activity may have gone while the computer was away.
      this.rows(
        `INSERT INTO visit (person_id, started_ms, device_id, device_visit_id, page_id, activity_id, last_ms, active_ms, unshared_ms, candy_ms, activity_ms)
         VALUES (?, ?, ?, ?, ?, (SELECT id FROM activity WHERE id = ?), ?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET last_ms = max(last_ms, excluded.last_ms), active_ms = excluded.active_ms, unshared_ms = max(unshared_ms, excluded.unshared_ms),
           candy_ms = max(candy_ms, excluded.candy_ms), activity_ms = max(activity_ms, excluded.activity_ms)
         WHERE excluded.active_ms > active_ms`,
        visit.personId, visit.startedMs, deviceId, visit.id, page, visit.activityId, visit.lastMs, visit.activeMs, visit.unsharedMs, visit.candyMs, visit.activityMs,
      );
    }
  }

  /** Keeps each blocked page, as many times as it was, and drops those it will not keep. */
  takeBlocked(deviceId: number, blocked: SentBlocked[]): void {
    this.keys.clear();
    const keeps = this.keeps();
    for (const one of blocked) {
      if (!keeps(one.personId, one.blockedMs)) continue;
      // A rule may have gone while the computer was away.
      this.rows(
        `INSERT INTO blocked (person_id, blocked_ms, device_id, device_blocked_id, page_id, activity_id, reason, block_id, times)
         VALUES (?, ?, ?, ?, ?, (SELECT id FROM activity WHERE id = ?), ?, (SELECT id FROM block WHERE id = ?), ?)
         ON CONFLICT DO UPDATE SET times = excluded.times WHERE excluded.times > times`,
        one.personId, one.blockedMs, deviceId, one.id, this.page({ ...one, title: null }), one.activityId, one.reason, one.blockId, one.times,
      );
    }
  }

  /** Whether what happened to someone at a moment is kept. */
  private keeps() {
    const children = new Set(this.rows('SELECT id FROM person WHERE is_child = 1').map((row) => row.id as number));
    // One far ahead is a clock that was wrong, and would never grow old.
    const [oldest, newest] = [this.now() - KEPT_MS, this.now() + DAY];
    return (personId: number, ms: number) => children.has(personId) && ms >= oldest && ms <= newest;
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
      site: { id: row.site_id as number, domain: this.keys.opened('domain', row.site_key, row.domain)! },
      url: this.keys.opened('url', row.page_key, row.url),
      title: this.keys.opened('title', row.page_key, row.title),
    }));
    const last = visits.at(-1);
    return { visits, before: found.length > PAGE && last ? { startedMs: last.startedMs, deviceId: last.deviceId, visitId: last.visitId } : null };
  }

  /** One child's blocked pages, newest first. */
  blocked(personId: number, before: BlockedKey | null): BlockedPages {
    this.keys.clear();
    const found = this.rows(
      `SELECT b.blocked_ms, b.device_id, b.device_blocked_id, b.reason, b.times, p.key_id AS page_key, p.url, s.key_id AS site_key, s.domain, a.key_id AS activity_key, a.name
       FROM blocked b JOIN page p ON p.id = b.page_id JOIN site s ON s.id = p.site_id LEFT JOIN activity a ON a.id = b.activity_id
       WHERE b.person_id = ?1 AND (b.blocked_ms, b.device_id, b.device_blocked_id) < (?2, ?3, ?4)
       ORDER BY b.blocked_ms DESC, b.device_id DESC, b.device_blocked_id DESC LIMIT ?5`,
      personId, before?.blockedMs ?? Number.MAX_SAFE_INTEGER, before?.deviceId ?? 0, before?.blockedId ?? 0, PAGE + 1,
    );
    const blocked = found.slice(0, PAGE).map((row): ReadBlocked => ({
      blockedMs: row.blocked_ms as number,
      deviceId: row.device_id as number,
      blockedId: row.device_blocked_id as number,
      site: this.keys.opened('domain', row.site_key, row.domain)!,
      url: this.keys.opened('url', row.page_key, row.url),
      reason: row.reason as Reason,
      times: row.times as number,
      activity: row.name === null ? null : this.keys.opened('activity', row.activity_key, row.name),
    }));
    const last = blocked.at(-1);
    return { blocked, before: found.length > PAGE && last ? { blockedMs: last.blockedMs, deviceId: last.deviceId, blockedId: last.blockedId } : null };
  }

  /** The pages one child starred. */
  favorites(personId: number): Favorite[] {
    this.keys.clear();
    return this.rows(
      `SELECT p.key_id AS page_key, p.url, p.title, s.key_id AS site_key, s.domain FROM favorite f JOIN page p ON p.id = f.page_id JOIN site s ON s.id = p.site_id
       WHERE f.person_id = ? AND p.url IS NOT NULL ORDER BY p.id`, personId,
    ).map((row) => ({
      site: this.keys.opened('domain', row.site_key, row.domain)!,
      url: this.keys.opened('url', row.page_key, row.url)!,
      title: this.keys.opened('title', row.page_key, row.title),
    }));
  }

  /** Stars a page for a child, or takes its star away. */
  star(page: Favorite & { personId: number }, isStarred: boolean): 'ok' | 'full' {
    this.keys.clear();
    const id = this.page(page);
    if (isStarred) {
      const starred = this.rows('SELECT page_id FROM favorite WHERE person_id = ?', page.personId);
      if (starred.length >= MOST_FAVORITES && !starred.some((one) => one.page_id === id)) {
        this.sweep();
        return 'full';
      }
      this.rows('INSERT INTO favorite (person_id, page_id) VALUES (?, ?) ON CONFLICT DO NOTHING', page.personId, id);
    } else {
      this.rows('DELETE FROM favorite WHERE person_id = ? AND page_id = ?', page.personId, id);
      this.sweep();
    }
    return 'ok';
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
        const site = found.get(id) ?? { id, domain: this.keys.opened('domain', row.key_id, row.domain)!, activeMs: 0, visits: 0 };
        site.activeMs += row.active as number;
        site.visits += row.visits as number;
        totalMs += row.unshared as number;
        found.set(id, site);
      }
    return { totalMs, sites: [...found.values()].sort((a, b) => b.activeMs - a.activeMs || a.id - b.id) };
  }

  /**
   * What each child has counted on one of the family's dates, on every
   * computer but `deviceId`, which adds its own. A child with none is left out.
   */
  counted(zones: Zone[], date: string, deviceId: number | null): Counted[] {
    const days = spans(zones, date, date);
    return this.rows('SELECT id FROM person WHERE is_child = 1 ORDER BY id').flatMap(({ id }) => {
      const personId = id as number;
      const all: Counted = { personId, dayMs: 0, candyMs: 0, activities: [] };
      for (const [start, end] of days)
        for (const row of this.rows(
          `SELECT activity_id, sum(unshared_ms) AS day, sum(candy_ms) AS candy, sum(activity_ms) AS activity FROM visit
           WHERE person_id = ? AND started_ms >= ? AND started_ms < ? AND device_id IS NOT ? GROUP BY activity_id`,
          personId, start, end, deviceId,
        )) {
          all.dayMs += row.day as number;
          all.candyMs += row.candy as number;
          const [activityId, ms] = [row.activity_id as number | null, row.activity as number];
          const known = all.activities.find((one) => one.id === activityId);
          if (known) known.ms += ms;
          else if (activityId !== null && ms) all.activities.push({ id: activityId, ms });
        }
      return all.dayMs || all.candyMs || all.activities.length ? [all] : [];
    });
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
    for (const { id } of this.rows('SELECT id FROM person WHERE is_child = 1')) {
      this.rows('DELETE FROM visit WHERE person_id = ? AND started_ms < ?', id as number, this.now() - KEPT_MS);
      this.rows('DELETE FROM blocked WHERE person_id = ? AND blocked_ms < ?', id as number, this.now() - KEPT_MS);
    }
    this.sweep();
  }

  /** When the oldest visit or blocked page is past 13 months. Null: there is none. */
  forgetAt(): number | null {
    const oldest = this.rows(
      `SELECT min(started_ms) AS ms FROM person JOIN visit ON person_id = person.id WHERE is_child = 1
       UNION ALL SELECT min(blocked_ms) FROM person JOIN blocked ON person_id = person.id WHERE is_child = 1`,
    ).flatMap(({ ms }) => (ms === null ? [] : [ms as number]));
    return oldest.length ? Math.min(...oldest) + KEPT_MS : null;
  }

  /** Deletes each page that nothing names, and each site with no page. */
  sweep(): void {
    const unnamed = ['visit', 'favorite', 'blocked', 'ask'].map((table) => `NOT EXISTS (SELECT 1 FROM ${table} WHERE page_id = page.id)`);
    this.rows(`DELETE FROM page WHERE ${unnamed.join(' AND ')}`);
    this.rows('DELETE FROM site WHERE NOT EXISTS (SELECT 1 FROM page WHERE site_id = site.id)');
  }

  /** The number of a child's page, made if it is new, with its latest title. */
  page({ personId, site, url, title }: Pick<SentVisit, 'personId' | 'site' | 'url' | 'title'>): number {
    const { id: keyId, key } = this.keys.newest();
    const digest = blob(url === null ? key.digest('sign-in pages', site) : key.digest('url', url));
    const [known] = this.rows('SELECT id, key_id, title FROM page WHERE person_id = ? AND digest = ?', personId, digest);
    if (known) {
      if (title !== null && title !== this.keys.opened('title', known.key_id, known.title))
        this.rows('UPDATE page SET title = ? WHERE id = ?', blob(this.keys.of(known.key_id as number).seal('title', title)), known.id as number);
      return known.id as number;
    }
    const sealed = (kind: Kind, value: string | null) => (value === null ? null : blob(key.seal(kind, value)));
    return this.rows(
      'INSERT INTO page (person_id, site_id, digest, key_id, url, title) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      personId, this.site(site), digest, keyId, sealed('url', url), sealed('title', title),
    )[0]!.id as number;
  }

  private site(domain: string): number {
    const { id: keyId, key } = this.keys.newest();
    const digest = blob(key.digest('domain', domain));
    const [known] = this.rows('SELECT id FROM site WHERE digest = ?', digest);
    const row = known ?? this.rows('INSERT INTO site (digest, key_id, domain) VALUES (?, ?, ?) RETURNING id', digest, keyId, blob(key.seal('domain', domain)))[0]!;
    return row.id as number;
  }
}
