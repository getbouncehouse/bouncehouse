// In-game saves (SRAM), one per game per player, in `bounce.storage`: inside
// Bounce House they sit in the household's store, which a parent can restore
// from; anywhere else the fallback keeps them in localStorage. Save states
// and game files are never written here: docs/specs/retro.md -> "Games and saves".
import type { BounceArea } from '../../sdk/bounce';

/** The `bounce` value limit: a save bigger than this cannot be kept. */
export const MAX_SAVE_BYTES = 1 << 20;

export const saveKey = (gameId: string) => `sram/${gameId}`;

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** One game's in-game save for this player, written only when it changed. */
export class Saves {
  private last: Uint8Array | undefined;

  constructor(
    private readonly area: BounceArea,
    private readonly gameId: string,
  ) {}

  async load(): Promise<Uint8Array | undefined> {
    const value = await this.area.get(saveKey(this.gameId));
    this.last = value instanceof Uint8Array ? value : undefined;
    return this.last;
  }

  /** Writes `bytes` if they differ from what is stored. True if it wrote. */
  async store(bytes: Uint8Array): Promise<boolean> {
    if (bytes.length === 0 || bytes.length > MAX_SAVE_BYTES) return false;
    if (this.last && same(this.last, bytes)) return false;
    await this.area.set(saveKey(this.gameId), bytes);
    this.last = bytes;
    return true;
  }
}
