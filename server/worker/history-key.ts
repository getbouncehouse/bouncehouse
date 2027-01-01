// A family's key, and what it does: seals what a child's history names, so
// that the stored bytes say nothing, and makes the digests that find a value
// without reading it. Contract: docs/specs/family-data.md -> "Who can read it".
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { SqlValue } from './family.ts';

const NONCE = 12;
const TAG = 16;

/** What a sealed value or a digest is of. One kind never passes for another. */
export type Kind = 'domain' | 'url' | 'title' | 'sign-in pages' | 'activity' | 'place' | 'message';

const derive = (key: Uint8Array | string, purpose: string) => createHmac('sha256', key).update(purpose).digest();

function encrypt(key: Uint8Array, of: string, value: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(of));
  const sealed = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]);
}
/** Throws unless this key sealed it, as this. */
function decrypt(key: Uint8Array, of: string, blob: Uint8Array): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, NONCE), { authTagLength: TAG }).setAAD(Buffer.from(of));
  decipher.setAuthTag(blob.subarray(NONCE, NONCE + TAG));
  return Buffer.concat([decipher.update(blob.subarray(NONCE + TAG)), decipher.final()]);
}

export class HistoryKey {
  private readonly sealing: Buffer;
  private readonly digesting: Buffer;

  private constructor(private readonly key: Uint8Array) {
    this.sealing = derive(key, 'seal');
    this.digesting = derive(key, 'digest');
  }

  static make() {
    return new HistoryKey(randomBytes(32));
  }

  /** As it is stored: locked with the Worker's secret. */
  lock(secret: string): Buffer {
    return encrypt(derive(secret, 'history key'), 'history key', this.key);
  }
  static unlock(locked: Uint8Array, secret: string) {
    return new HistoryKey(decrypt(derive(secret, 'history key'), 'history key', locked));
  }

  seal(kind: Kind, value: string): Buffer {
    return encrypt(this.sealing, kind, Buffer.from(value));
  }
  open(kind: Kind, sealed: Uint8Array): string {
    return decrypt(this.sealing, kind, sealed).toString();
  }
  digest(kind: Kind, value: string): Buffer {
    return createHmac('sha256', this.digesting).update(`${kind}\0${value}`).digest();
  }
}

/** A family's keys, as its tables hold them. Each call is made inside the family's own transaction. */
export class Keys {
  /** For one call: a transaction undone later takes a key it made with it. */
  private readonly unlocked = new Map<number, HistoryKey>();

  constructor(
    private readonly rows: (query: string, ...values: SqlValue[]) => Record<string, unknown>[],
    private readonly now: () => number,
    /** The Worker's. */
    private readonly secret: string | undefined,
  ) {}

  /** Before each call that uses one. */
  clear(): void {
    this.unlocked.clear();
  }

  /** The key to seal with, made the first time. */
  newest(): { id: number; key: HistoryKey } {
    const [newest] = this.rows('SELECT id FROM history_key ORDER BY id DESC LIMIT 1');
    const made = () => Uint8Array.from(HistoryKey.make().lock(this.held())).buffer;
    const id = (newest ?? this.rows('INSERT INTO history_key (locked, made_ms) VALUES (?, ?) RETURNING id', made(), this.now())[0]!).id as number;
    return { id, key: this.of(id) };
  }

  of(id: number): HistoryKey {
    let key = this.unlocked.get(id);
    if (!key) {
      key = HistoryKey.unlock(new Uint8Array(this.rows('SELECT locked FROM history_key WHERE id = ?', id)[0]!.locked as ArrayBuffer), this.held());
      this.unlocked.set(id, key);
    }
    return key;
  }

  /** What a column holds, or null where it holds nothing. */
  opened(kind: Kind, keyId: unknown, sealed: unknown): string | null {
    return sealed === null ? null : this.of(keyId as number).open(kind, new Uint8Array(sealed as ArrayBuffer));
  }

  private held(): string {
    if (!this.secret) throw new Error('The Worker has no HISTORY_SECRET');
    return this.secret;
  }
}
