// The shelf's tiles: one per game, then "Add a game". Kept apart from the
// page's wiring so the tiles can be drawn with no games stored, as in Storybook.
import type { BounceTitle } from '../../sdk/bounce';
import type { Game } from './library';
import { statusText, tileState } from './status';

export interface ShelfActions {
  play: (game: Game) => void;
  forget: (game: Game) => void;
  add: () => void;
}

/** Draws the tiles into `shelf`, keeping focus on the tile that had it. */
export function renderShelf(shelf: HTMLUListElement, games: Game[], statuses: ReadonlyMap<string, BounceTitle>, actions: ShelfActions) {
  const doc = shelf.ownerDocument;
  const focused = doc.activeElement instanceof HTMLElement ? doc.activeElement.dataset.id : undefined;
  shelf.replaceChildren(
    ...games.map((game) => {
      const status = statuses.get(game.id);
      const item = doc.createElement('li');
      const tile = doc.createElement('button');
      tile.type = 'button';
      tile.className = `tile ${tileState(status)}`;
      tile.dataset.id = game.id;
      const name = doc.createElement('span');
      name.className = 'name';
      name.textContent = game.name;
      const kind = doc.createElement('span');
      kind.className = 'kind';
      kind.textContent = `.${game.fileName.split('.').pop()?.toLowerCase()}`;
      const state = doc.createElement('span');
      state.className = 'state';
      state.textContent = statusText(status);
      tile.append(name, kind, state);
      tile.addEventListener('click', () => actions.play(game));
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'remove';
      remove.title = `Remove “${game.name}” from this shelf`;
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        if (remove.dataset.armed) actions.forget(game);
        else {
          remove.dataset.armed = '1';
          remove.textContent = 'Remove?';
        }
      });
      item.append(tile, remove);
      return item;
    }),
    (() => {
      const item = doc.createElement('li');
      const add = doc.createElement('button');
      add.type = 'button';
      add.className = 'tile add';
      add.dataset.id = 'add';
      add.textContent = '+ Add a game';
      add.addEventListener('click', actions.add);
      item.append(add);
      return item;
    })(),
  );
  const again = focused && shelf.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"]`);
  (again || shelf.querySelector<HTMLElement>('.tile'))?.focus({ preventScroll: true });
}
