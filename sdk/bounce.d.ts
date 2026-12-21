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

export interface Bounce {
  readonly version: 1;
  readonly player: { readonly id: string; readonly color: string; readonly avatar: string };
  /** This player's data for this app. */
  readonly storage: BounceArea;
  /** The household's data for this app. */
  readonly shared: BounceArea;
}

declare global {
  interface Window {
    readonly bounce?: Bounce;
  }
}
