// What a family's children ask to open. Contract: docs/specs/family-data.md -> "Asks".
import type { SqlValue } from './family.ts';
import type { Keys } from './history-key.ts';
import { REASON, type History } from './history.ts';
import { placeOf } from './place.ts';
import { MODE, MOST_PLACES, type NewActivity, type RuleBook } from './rules.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** An ask is deleted after this, whatever its answer. */
export const ASK_MS = 7 * DAY;
/** Pages one child may have waiting. */
export const MOST_WAITING = 10;

/** A page a child asks for, as the computer they are on sends it. */
export interface NewAsk {
  personId: number;
  site: string;
  url: string;
  /** The activity the child was in. */
  activityId: number | null;
  /** Every block that covers the page. */
  blockIds: number[];
}

/** A page a child waits to hear about. */
export interface WaitingAsk {
  id: number;
  childId: number;
  askedMs: number;
  site: string;
  url: string;
  /** The activity the child was in. `isOwn`: nobody else has it. */
  activity: { name: string; isOwn: boolean } | null;
  /** Every block that covers the page. A null `personId`: for every child. */
  blocks: { place: string; personId: number | null }[];
  /** Hosts other than the page's own, with no activity, that were blocked in the same activity a little before or since. */
  lately: string[];
}

/** What a child's computers hear of an ask. */
export interface SentAsk {
  id: number;
  personId: number;
  site: string;
  url: string;
  askedMs: number;
  /** Null: no adult has answered. */
  isAllowed: boolean | null;
  message: string | null;
  /** What the adult who answered is called now. Null: none has, or they left. */
  saidBy: string | null;
}

/** An adult's answer. */
export type Answer =
  | { yes: false; message: string | null }
  | {
      yes: true;
      /** Only this page, and the blocks stay. Otherwise the blocks go. */
      alone: boolean;
      /** In Playroom, what an activity gains, unless it is this page alone. */
      place: string | null;
      /** More hosts the activity gains. */
      also: string[];
      /** Whether an activity this makes is for every child. */
      everyone: boolean;
      /** Put the place in the activity the child was in, for everyone who has that. Otherwise, and for this page alone, in one of its own, named after the site. */
      join: boolean;
    };

/** An activity past the most could no longer be saved. */
const fits = (has: string[], more: string[]) => new Set([...has, ...more]).size <= MOST_PLACES;

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];

/** Each call is made inside the family's own transaction. */
export class Asks {
  constructor(
    private readonly rows: Rows,
    private readonly now: () => number,
    private readonly keys: Keys,
    private readonly history: History,
    private readonly book: RuleBook,
  ) {}

  /** Asking for the same page again adds nothing, but names the blocks there are now. */
  add({ personId, site, url, activityId, blockIds }: NewAsk): { state: 'ok'; notify: boolean } | { state: 'full' } {
    this.keys.clear();
    this.end();
    const page = this.history.page({ personId, site, url, title: null });
    const waiting = this.rows('SELECT id, page_id FROM ask WHERE person_id = ? AND is_allowed IS NULL', personId);
    let notify = false;
    let id = waiting.find((ask) => ask.page_id === page)?.id as number | undefined;
    if (id === undefined) {
      if (waiting.length >= MOST_WAITING) {
        this.history.sweep();
        return { state: 'full' };
      }
      id = this.rows(
        'INSERT INTO ask (person_id, page_id, activity_id, asked_ms) VALUES (?, ?, (SELECT id FROM activity WHERE id = ?), ?) RETURNING id',
        personId, page, activityId, this.now(),
      )[0]!.id as number;
      notify = !this.rows('SELECT 1 FROM ask WHERE person_id = ? AND emailed_ms > ?', personId, this.now() - HOUR).length;
      if (notify) this.rows('UPDATE ask SET emailed_ms = ? WHERE id = ?', this.now(), id);
    }
    this.book.changed();
    this.rows('DELETE FROM ask_block WHERE ask_id = ?', id);
    // One may have gone since the computer last heard.
    for (const block of new Set(blockIds)) this.rows('INSERT INTO ask_block (ask_id, block_id) SELECT ?, id FROM block WHERE id = ?', id, block);
    return { state: 'ok', notify };
  }

  /** Every ask no adult has answered, oldest first. */
  waiting(): WaitingAsk[] {
    this.keys.clear();
    this.end();
    const asks = this.rows(
      `SELECT a.id, a.person_id, a.page_id, a.activity_id, a.asked_ms, p.key_id AS page_key, p.url, s.key_id AS site_key, s.domain, v.key_id AS activity_key, v.name
       FROM ask a JOIN page p ON p.id = a.page_id JOIN site s ON s.id = p.site_id LEFT JOIN activity v ON v.id = a.activity_id
       WHERE a.is_allowed IS NULL ORDER BY a.id`,
    );
    return asks.map((row) => ({
      id: row.id as number,
      childId: row.person_id as number,
      askedMs: row.asked_ms as number,
      site: this.keys.opened('domain', row.site_key, row.domain)!,
      url: this.keys.opened('url', row.page_key, row.url)!,
      activity: row.activity_id === null ? null : {
        name: this.keys.opened('activity', row.activity_key, row.name)!,
        isOwn: this.isOwn(row.activity_id as number, row.person_id as number),
      },
      blocks: this.rows('SELECT key_id, place, person_id FROM ask_block JOIN block ON block.id = block_id WHERE ask_id = ? ORDER BY block_id', row.id as number).map((block) => ({
        place: this.keys.opened('place', block.key_id, block.place)!,
        personId: block.person_id as number | null,
      })),
      lately: this.lately(row, this.keys.opened('url', row.page_key, row.url)!),
    }));
  }

  /** Every ask of the last week, answered or not, oldest first. */
  all(): SentAsk[] {
    this.keys.clear();
    this.end();
    return this.rows(
      `SELECT a.id, a.person_id, a.asked_ms, a.is_allowed, a.key_id, a.message, n.nickname AS said_by, p.key_id AS page_key, p.url, s.key_id AS site_key, s.domain
       FROM ask a JOIN page p ON p.id = a.page_id JOIN site s ON s.id = p.site_id LEFT JOIN person n ON n.id = a.said_by ORDER BY a.id`,
    ).map((row) => ({
      id: row.id as number,
      personId: row.person_id as number,
      site: this.keys.opened('domain', row.site_key, row.domain)!,
      url: this.keys.opened('url', row.page_key, row.url)!,
      askedMs: row.asked_ms as number,
      isAllowed: row.is_allowed === null ? null : row.is_allowed === 1,
      message: row.message === null ? null : this.keys.opened('message', row.key_id, row.message),
      saidBy: row.said_by as string | null,
    }));
  }

  private lately(ask: Record<string, unknown>, url: string): string[] {
    const near = this.rows(
      `SELECT DISTINCT p.key_id, p.url FROM blocked b JOIN page p ON p.id = b.page_id
       WHERE b.person_id = ? AND b.activity_id IS ? AND b.reason = ? AND b.page_id <> ? AND b.blocked_ms > ? ORDER BY b.blocked_ms DESC LIMIT 20`,
      ask.person_id as number, ask.activity_id as number | null, REASON.unnamed, ask.page_id as number, (ask.asked_ms as number) - HOUR,
    );
    const hosts = near.flatMap((page) => placeOf(new URL(this.keys.opened('url', page.key_id, page.url)!).host) ?? []);
    const own = placeOf(new URL(url).host);
    return [...new Set(hosts)].filter((host) => host !== own).slice(0, 5);
  }

  /** The first adult's answer stands. `by`: that adult. `crowded`: the activity to join has no room for more places. */
  answer(id: number, answer: Answer, by: number | null): 'ok' | 'gone' | 'full' | 'crowded' {
    this.keys.clear();
    this.end();
    const [ask] = this.rows(
      `SELECT a.person_id, a.activity_id, n.mode, p.key_id, p.url, s.key_id AS site_key, s.domain
       FROM ask a JOIN person n ON n.id = a.person_id JOIN page p ON p.id = a.page_id JOIN site s ON s.id = p.site_id WHERE a.id = ? AND a.is_allowed IS NULL`, id,
    );
    if (!ask) return 'gone';
    if (!answer.yes) {
      const { id: keyId, key } = this.keys.newest();
      const [sealedBy, message] = answer.message === null ? [null, null] : [keyId, Uint8Array.from(key.seal('message', answer.message)).buffer];
      this.rows('UPDATE ask SET is_allowed = 0, key_id = ?, message = ?, said_by = ? WHERE id = ?', sealedBy, message, by, id);
      this.book.changed();
      return 'ok';
    }
    const [child, activity] = [ask.person_id as number, ask.activity_id as number | null];
    const [url, site] = [this.keys.opened('url', ask.key_id, ask.url)!, this.keys.opened('domain', ask.site_key, ask.domain)!];
    const page = placeOf(url)!;
    const made = { name: site, startUrl: url, isCandy: true };
    if (answer.alone) {
      const places = [page, ...answer.also];
      const added = this.gain(this.named(site, child, places), { ...made, places, children: [child] });
      if (added !== 'ok') return added;
      this.book.removeOwnBlock(child, page);
    } else {
      // Elsewhere no rule needs to name it.
      if (ask.mode === MODE.playroom) {
        const places = [answer.place ?? page, ...answer.also];
        const joins = answer.join && activity !== null;
        if (joins && !this.book.all().activities.some((one) => one.id === activity && fits(one.places, places))) return 'crowded';
        const into = joins ? activity : this.named(site, answer.everyone ? null : child, places);
        const added = this.gain(into, { ...made, places, children: answer.everyone ? null : [child] });
        if (added !== 'ok') return added;
      }
      for (const { block_id } of this.rows('SELECT block_id FROM ask_block WHERE ask_id = ?', id)) this.book.removeBlock(block_id as number);
    }
    this.rows('UPDATE ask SET is_allowed = 1, said_by = ? WHERE id = ?', by, id);
    this.book.changed();
    return 'ok';
  }

  /** Adds places to an activity, or makes it. */
  private gain(activity: number | null, made: NewActivity): 'ok' | 'gone' | 'full' {
    if (activity !== null) {
      this.book.addPlaces(activity, made.places);
      return 'ok';
    }
    const saved = this.book.saveActivity(null, made);
    return typeof saved === 'number' ? 'ok' : saved;
  }

  /** Whether an activity is for this child and nobody else. */
  private isOwn(activity: number, child: number): boolean {
    const whose = this.rows('SELECT person_id FROM activity_for WHERE activity_id = ?', activity);
    return whose.length === 1 && whose[0]!.person_id === child;
  }

  /**
   * The activity of a name that is only this child's, or with null every
   * child's, so that two pages of a site share a tile. None when these places
   * don't fit in it: they start another.
   */
  private named(name: string, child: number | null, places: string[]): number | null {
    const isTheirs = (children: number[] | null) => (child === null ? children === null : children?.length === 1 && children[0] === child);
    const found = this.book.all().activities.find((one) => one.name === name && isTheirs(one.children) && fits(one.places, places));
    return found?.id ?? null;
  }

  /** Deletes each ask whose time is up, and the page only it named. */
  end(): void {
    if (this.rows('DELETE FROM ask WHERE asked_ms <= ? RETURNING id', this.now() - ASK_MS).length) this.history.sweep();
  }

  /** When `end` next has something to do. Null: no child asked. */
  endsAt(): number | null {
    const first = this.rows('SELECT min(asked_ms) AS ms FROM ask')[0]!.ms as number | null;
    return first === null ? null : first + ASK_MS;
  }
}
