// Types for `window.bounce`: reference this file from a TypeScript project.

/** Anything `JSON.stringify` writes and `JSON.parse` reads back. */
export type BounceJson = null | boolean | number | string | BounceJson[] | { [key: string]: BounceJson };
export type BounceValue = BounceJson | Uint8Array;

export interface BounceArea {
  /** The value, or `undefined` when the key has none. */
  get(key: string): Promise<BounceValue | undefined>;
  /** Resolves once the value is saved. Rejects with a `QuotaExceededError` or a `TypeError`, writing nothing. */
  set(key: string, value: BounceValue): Promise<void>;
  /** Resolves whether or not the key had a value. */
  delete(key: string): Promise<void>;
  /** The keys that have a value, sorted by code point, optionally only those starting with `prefix`. */
  keys(prefix?: string): Promise<string[]>;
  /** Hears each write another document makes; `value` is `undefined` for a delete. Returns a function that stops it. */
  onChange(listener: (key: string, value: BounceValue | undefined) => void): () => void;
}

/** A title's status: whether a parent allowed it, and how long this player has left with it today. */
export interface BounceTitle {
  readonly id: string;
  readonly approved: boolean;
  /** Milliseconds left today, or `null` when there is no limit (or it is not allowed). */
  readonly remainingMs: number | null;
}

/** Things inside this app, such as game files, that a parent allows one by one, each with its own daily time. */
export interface BounceTitles {
  /** Its status, without asking anyone. */
  get(id: string): Promise<BounceTitle>;
  /** Its status; if it is not allowed, a parent is asked in the toolbar, and `onChange` reports the answer. */
  request(title: { id: string; name: string }): Promise<BounceTitle>;
  /** Starts counting this player's time with an allowed title; rejects if it is not allowed or has no time left today. `play(null)` stops counting. */
  play(id: string | null): Promise<BounceTitle | undefined>;
  /** Hears a title change: allowed, disallowed, a new limit, or time up (`remainingMs` 0). Stop playing within 20 seconds. */
  onChange(listener: (title: BounceTitle) => void): () => void;
}

export interface Bounce {
  readonly version: 1;
  readonly player: { readonly id: string; readonly color: string; readonly avatar: string };
  /** This player's data for this app. */
  readonly storage: BounceArea;
  /** The household's data for this app. */
  readonly shared: BounceArea;
  /** Titles a parent allows one by one. Check `'titles' in bounce` before using it. */
  readonly titles: BounceTitles;
}

declare global {
  interface Window {
    readonly bounce?: Bounce;
  }
}
