// How a game's tile reads, from its title status.
import type { BounceTitle } from '../../sdk/bounce';

export type TileState = 'waiting' | 'ready' | 'done';

export function tileState(status: BounceTitle | undefined): TileState {
  if (!status?.approved) return 'waiting';
  return status.remainingMs === 0 ? 'done' : 'ready';
}

export function statusText(status: BounceTitle | undefined): string {
  switch (tileState(status)) {
    case 'waiting':
      return 'Ask a parent';
    case 'done':
      return 'Done for today';
    case 'ready': {
      const ms = status!.remainingMs;
      if (ms === null) return 'Ready';
      return ms < 60_000 ? 'Under a minute today' : `${Math.ceil(ms / 60_000)} min today`;
    }
  }
}
