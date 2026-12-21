// The retro player: a shelf of the player's own game files, each allowed by
// a parent before it plays, with its own daily time. Contract: docs/specs/retro.md.
import '../../sdk/bounce.js';
import type { Bounce, BounceTitle, BounceTitles } from '../../sdk/bounce';
import { Library, type Game } from './library';
import { watchPads, type PadAction } from './pad';
import { Saves } from './saves';
import { Session } from './session';
import { ACCEPT } from './systems';
import { statusText, tileState } from './status';
import './style.css';

const bounce = window.bounce as Bounce;

/** `bounce.titles`, or, in a Bounce House too old to have it, every title allowed. */
const titles: BounceTitles =
  'titles' in bounce
    ? bounce.titles
    : {
        get: async (id) => ({ id, approved: true, remainingMs: null }),
        request: async ({ id }) => ({ id, approved: true, remainingMs: null }),
        play: async (id) => (id === null ? undefined : { id, approved: true, remainingMs: null }),
        onChange: () => () => {},
      };

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const shelf = $<HTMLUListElement>('.shelf');
const picker = $<HTMLInputElement>('#picker');
const toast = $<HTMLDivElement>('.toast');
const library = $<HTMLElement>('.library');
const stage = $<HTMLElement>('.stage');
const canvas = $<HTMLCanvasElement>('#screen');
const clock = $<HTMLSpanElement>('.time');

const me = $<HTMLSpanElement>('.me');
me.textContent = bounce.player.avatar;
me.style.setProperty('--player', bounce.player.color);

let games: Game[] = [];
const statuses = new Map<string, BounceTitle>();
let session: Session | null = null;
let releaseLock: (() => void) | null = null;
/** What the clock counts down from: ms left, as of when. */
let left: { ms: number | null; at: number } = { ms: null, at: 0 };

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function say(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), 6000);
}

function render() {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.id : undefined;
  shelf.replaceChildren(
    ...games.map((game) => {
      const status = statuses.get(game.id);
      const item = document.createElement('li');
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = `tile ${tileState(status)}`;
      tile.dataset.id = game.id;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = game.name;
      const kind = document.createElement('span');
      kind.className = 'kind';
      kind.textContent = `.${game.fileName.split('.').pop()?.toLowerCase()}`;
      const state = document.createElement('span');
      state.className = 'state';
      state.textContent = statusText(status);
      tile.append(name, kind, state);
      tile.addEventListener('click', () => void play(game));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove';
      remove.title = `Remove “${game.name}” from this shelf`;
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        if (remove.dataset.armed) void forget(game);
        else {
          remove.dataset.armed = '1';
          remove.textContent = 'Remove?';
        }
      });
      item.append(tile, remove);
      return item;
    }),
    (() => {
      const item = document.createElement('li');
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'tile add';
      add.dataset.id = 'add';
      add.textContent = '+ Add a game';
      add.addEventListener('click', () => picker.click());
      item.append(add);
      return item;
    })(),
  );
  const again = focused && shelf.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"]`);
  (again || shelf.querySelector<HTMLElement>('.tile'))?.focus({ preventScroll: true });
}

async function refresh(id: string) {
  try {
    statuses.set(id, await titles.get(id));
  } catch {}
}

async function forget(game: Game) {
  const lib = await libraryReady;
  await lib.remove(game.id);
  games = games.filter((g) => g.id !== game.id);
  statuses.delete(game.id);
  render();
}

async function add(files: File[]) {
  const lib = await libraryReady;
  for (const file of files) {
    try {
      const game = await lib.add(file.name, await file.arrayBuffer());
      if (!games.some((g) => g.id === game.id)) games.push(game);
      const status = await titles.request({ id: game.id, name: game.name });
      statuses.set(game.id, status);
      if (!status.approved) say(`A parent needs to allow “${game.name}” in the toolbar before it can be played.`);
    } catch (error) {
      say(error instanceof Error ? error.message : String(error));
    }
  }
  render();
}

/** One game's save, if no other page of this player has it open: a Web Lock per save. */
async function lockSave(id: string): Promise<boolean> {
  if (!navigator.locks) return true;
  return new Promise((resolve) => {
    void navigator.locks.request(`retro-save:${id}`, { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(false);
        return undefined;
      }
      resolve(true);
      return new Promise<void>((release) => (releaseLock = release));
    });
  });
}

function showClock() {
  if (left.ms === null) {
    clock.hidden = true;
    return;
  }
  const ms = Math.max(0, left.ms - (Date.now() - left.at));
  clock.hidden = false;
  clock.textContent = ms < 60_000 ? 'Less than a minute left' : `${Math.ceil(ms / 60_000)} min left`;
}
setInterval(() => session && showClock(), 1000);

async function play(game: Game) {
  if (session) return;
  let status = statuses.get(game.id);
  if (!status?.approved) {
    status = await titles.request({ id: game.id, name: game.name });
    statuses.set(game.id, status);
    render();
    if (!status.approved) {
      say(`“${game.name}” is waiting for a parent. Ask them to look at the toolbar.`);
      return;
    }
  }
  let started: BounceTitle | undefined;
  try {
    started = await titles.play(game.id);
  } catch (error) {
    await refresh(game.id);
    render();
    say(statuses.get(game.id)?.remainingMs === 0 ? `That’s all for “${game.name}” today.` : error instanceof Error ? error.message : String(error));
    return;
  }
  const lib = await libraryReady;
  const bytes = await lib.bytes(game.id);
  if (!bytes) return;
  const saving = await lockSave(game.id);
  if (!saving) say(`“${game.name}” is open somewhere else for this player, so this game won’t save.`);
  library.hidden = true;
  stage.hidden = false;
  left = { ms: started?.remainingMs ?? null, at: Date.now() };
  showClock();
  try {
    session = await Session.start({
      canvas,
      game,
      bytes,
      saves: saving ? new Saves(bounce.storage, game.id) : null,
      onSaveError: (error) => say(`Couldn’t save: ${error instanceof Error ? error.message : String(error)}`),
    });
  } catch (error) {
    await finish();
    say(`“${game.name}” didn’t start: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Stops the running game, if any, saving it, and goes back to the shelf. */
async function finish(message?: string) {
  const ending = session;
  session = null;
  if (ending) await ending.stop();
  releaseLock?.();
  releaseLock = null;
  await titles.play(null).catch(() => {});
  stage.hidden = true;
  library.hidden = false;
  if (ending) await refresh(ending.game.id);
  render();
  if (message) say(message);
}

titles.onChange((title) => {
  statuses.set(title.id, title);
  if (session && session.game.id === title.id) {
    const name = session.game.name;
    if (!title.approved) void finish(`A parent stopped “${name}”.`);
    else if (title.remainingMs === 0) void finish(`Time’s up for “${name}” today.`);
    else {
      left = { ms: title.remainingMs, at: Date.now() };
      showClock();
    }
  }
  if (!session) render();
});

/** Moves focus between tiles the way the d-pad points. */
function move(action: PadAction) {
  const tiles = Array.from(shelf.querySelectorAll<HTMLElement>('.tile'));
  const at = Math.max(0, tiles.indexOf(document.activeElement as HTMLElement));
  const top = tiles[0]?.offsetTop ?? 0;
  const columns = Math.max(1, tiles.filter((t) => t.offsetTop === top).length);
  const step = { left: -1, right: 1, up: -columns, down: columns }[action as 'left' | 'right' | 'up' | 'down'];
  tiles[Math.min(tiles.length - 1, Math.max(0, at + step))]?.focus();
}

watchPads({
  onAction: (action) => {
    if (session || library.hidden) return;
    if (action === 'pick') (document.activeElement as HTMLElement | null)?.click();
    else if (action !== 'back') move(action);
  },
  onQuit: () => session && void finish(),
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && session) void finish();
});
window.addEventListener('pagehide', () => void session?.save());
picker.accept = ACCEPT;
picker.addEventListener('change', () => {
  // Copied first: clearing the picker empties its list.
  void add(Array.from(picker.files ?? []));
  picker.value = '';
});

const libraryReady = Library.open();
void (async () => {
  const lib = await libraryReady;
  games = await lib.list();
  await Promise.all(games.map((game) => refresh(game.id)));
  render();
})();
