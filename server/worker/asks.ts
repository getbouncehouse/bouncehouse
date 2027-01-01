// What a family's children ask to open. Contract: docs/specs/family-data.md -> "Asking".
import type { SqlValue } from './family.ts';
import type { Keys } from './history-key.ts';
import type { History } from './history.ts';

const DAY = 24 * 60 * 60_000;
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

type Rows = (query: string, ...values: SqlValue[]) => Record<string, unknown>[];

/** Each call is made inside the family's own transaction. */
export class Asks {
  constructor(
    private readonly rows: Rows,
    private readonly now: () => number,
    private readonly keys: Keys,
    private readonly history: History,
  ) {}

  /** Asking for the same page again adds nothing, but names the blocks there are now. */
  add({ personId, site, url, activityId, blockIds }: NewAsk): 'ok' | 'full' {
    this.keys.clear();
    this.end();
    const page = this.history.page({ personId, site, url, title: null });
    const waiting = this.rows('SELECT id, page_id FROM ask WHERE person_id = ? AND is_allowed IS NULL', personId);
    let id = waiting.find((ask) => ask.page_id === page)?.id as number | undefined;
    if (id === undefined) {
      if (waiting.length >= MOST_WAITING) {
        this.history.sweep();
        return 'full';
      }
      id = this.rows(
        'INSERT INTO ask (person_id, page_id, activity_id, asked_ms) VALUES (?, ?, (SELECT id FROM activity WHERE id = ?), ?) RETURNING id',
        personId, page, activityId, this.now(),
      )[0]!.id as number;
    }
    this.rows('DELETE FROM ask_block WHERE ask_id = ?', id);
    // One may have gone since the computer last heard.
    for (const block of new Set(blockIds)) this.rows('INSERT INTO ask_block (ask_id, block_id) SELECT ?, id FROM block WHERE id = ?', id, block);
    return 'ok';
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
