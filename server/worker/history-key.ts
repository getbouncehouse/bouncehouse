// A family's key, and what it does: seals what a child's history names, so
// that the stored bytes say nothing, and makes the digests that find a value
// without reading it. Contract: docs/specs/family-data.md -> "Who can read it".
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const NONCE = 12;
const TAG = 16;

/** What a sealed value or a digest is of. One kind never passes for another. */
export type Kind = 'domain' | 'url' | 'title' | 'sign-in pages';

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
