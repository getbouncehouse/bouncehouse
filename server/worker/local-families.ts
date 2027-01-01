import { mkdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { Family, type FamilyStorage } from './family.ts';
import type { RemoteFamily } from './family-object.ts';

/** A Durable Object's storage on Node's SQLite. */
export function nodeStorage(path = ':memory:'): FamilyStorage {
  const db = new DatabaseSync(path);
  let depth = 0;
  return {
    sql: {
      exec(query, ...values) {
        if (!values.length && /;\s*\S/.test(query)) {
          db.exec(query);
          return { toArray: () => [] };
        }
        const rows = db.prepare(query).all(...values.map((value): SQLInputValue => (value instanceof ArrayBuffer ? new Uint8Array(value) : value)));
        return { toArray: () => rows };
      },
    },
    transactionSync(action) {
      if (depth) return action();
      depth++;
      db.exec('BEGIN');
      try {
        const result = action();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      } finally {
        depth--;
      }
    },
  };
}

/** The local server's families, one file each in `directory`. */
export function localFamilies(directory: string, secret: string): (id: number) => RemoteFamily {
  mkdirSync(directory, { recursive: true });
  const open = new Map<number, RemoteFamily>();
  return (id) => {
    let family = open.get(id);
    if (!family) {
      const here = new Family(nodeStorage(`${directory}/${id}.sqlite`), Date.now, secret);
      // In production, an alarm's work.
      here.forgetVisits();
      family = new Proxy({} as RemoteFamily, {
        get: (_, method: keyof RemoteFamily) => async (...args: unknown[]) =>
          (here[method] as (...args: unknown[]) => unknown).apply(here, args),
      });
      open.set(id, family);
    }
    return family;
  };
}
