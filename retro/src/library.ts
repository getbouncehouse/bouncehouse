// The games a player added: kept in this origin's IndexedDB, which lives in
// the pane's webview profile, so each player has their own shelf. Game files
// never leave the device: docs/specs/retro.md -> "Games and saves".
import { systemFor, displayName, type System } from './systems';

export interface Game {
  /** The SHA-256 of the file, in hex: the title ID a parent allows. */
  id: string;
  name: string;
  fileName: string;
  system: System['id'];
  added: number;
}

interface Stored extends Game {
  bytes: ArrayBuffer;
}

const DB = 'bouncehouse-retro';
const GAMES = 'games';

function open(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(GAMES, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GAMES, mode);
    const request = work(tx.objectStore(GAMES));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class Library {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(factory?: IDBFactory): Promise<Library> {
    return new Library(await open(factory));
  }

  /** Every game, oldest first, without their bytes. */
  async list(): Promise<Game[]> {
    const all = await run<Stored[]>(this.db, 'readonly', (store) => store.getAll());
    return all.map(({ bytes: _, ...game }) => game).sort((a, b) => a.added - b.added || a.name.localeCompare(b.name));
  }

  /** Adds a game file, or returns the one already added with the same contents. */
  async add(fileName: string, bytes: ArrayBuffer): Promise<Game> {
    const system = systemFor(fileName);
    if (!system) throw new Error('This kind of file can’t be played here.');
    const id = await sha256(bytes);
    const existing = await run<Stored | undefined>(this.db, 'readonly', (store) => store.get(id));
    if (existing) {
      const { bytes: _, ...game } = existing;
      return game;
    }
    const game: Game = { id, name: displayName(fileName), fileName, system: system.id, added: Date.now() };
    await run(this.db, 'readwrite', (store) => store.put({ ...game, bytes } satisfies Stored));
    return game;
  }

  async bytes(id: string): Promise<ArrayBuffer | undefined> {
    const stored = await run<Stored | undefined>(this.db, 'readonly', (store) => store.get(id));
    return stored?.bytes;
  }

  async remove(id: string): Promise<void> {
    await run(this.db, 'readwrite', (store) => store.delete(id));
  }
}
