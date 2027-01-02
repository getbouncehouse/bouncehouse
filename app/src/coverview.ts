// The page over a pane whose child is out of time. The page beneath stays as
// it was. Every control is a button, so a pad that is the pane's mouse works them.

import { HOME, HOME_ICON, icon } from './icons';

/** What ran out. */
export type What = { kind: 'bedtime' | 'day' | 'candy' } | { kind: 'activity'; name: string };

/** As app/src-tauri/src/cover.rs tells it. */
export interface Told {
  what: What;
  /** When there is more, by the family's clock. Null: not within a week. */
  more: { atMs: number; zone: string; days: number; isMidnight: boolean } | null;
  /** The child's last ask of the day. A null `isAllowed`: no adult has answered. */
  asked: { isAllowed: boolean | null; message: string | null; saidBy: string | null } | null;
  /** Whether the start page has something that may still open. */
  elsewhere: boolean;
}

export interface CoverBackend {
  /** Null once there is time again. */
  read(): Promise<Told | null>;
  ask(): Promise<void>;
  /** Goes to the start page. */
  start(): Promise<void>;
  /** Asks who is playing. */
  leave(): Promise<void>;
}

const heading = (what: What) => {
  if (what.kind === 'bedtime') return 'It’s bedtime';
  if (what.kind === 'day') return 'That’s all the time for today';
  return `That’s all the ${what.kind === 'activity' ? what.name : 'candy'} for today`;
};

/** When there is more, or nothing when that is more than a week away. */
export function moreText({ what, more }: Pick<Told, 'what' | 'more'>, locale?: string): string {
  if (!more) return '';
  const at = new Date(more.atMs);
  const day = more.days === 0 ? '' : more.days === 1 ? ' tomorrow' : ` on ${at.toLocaleDateString(locale, { timeZone: more.zone, weekday: 'long' })}`;
  const time = more.isMidnight ? '' : ` at ${at.toLocaleTimeString(locale, { timeZone: more.zone, hour: 'numeric', minute: '2-digit' })}`;
  return `${what.kind === 'bedtime' ? 'You can play again' : 'There’s more'}${day}${time}.`;
}

const LAYOUT = `<div class="picture"></div><h1></h1><p class="more"></p>
<div class="asked" role="status"><p class="state"></p><blockquote class="bubble" hidden></blockquote></div>
<p class="actions"><button type="button" class="ask">${icon('ask')}<span></span></button><button type="button" class="home">${HOME_ICON}${HOME}</button><button type="button" class="leave">${icon('someone')}Let someone else play</button></p>
<p class="wrong" role="alert"></p>`;

/** Fills `root` with the page, and works its buttons. Answers with what reads again what there is to say. */
export function showCover(root: HTMLElement, backend: CoverBackend): () => Promise<void> {
  root.innerHTML = LAYOUT;
  const find = <T extends HTMLElement>(one: string) => root.querySelector<T>(one)!;
  const [picture, title, more, state, bubble, wrong] = ['.picture', 'h1', '.more', '.state', '.bubble', '.wrong'].map((one) => find(one)) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  const [ask, home, leave] = ['.ask', '.home', '.leave'].map((one) => find<HTMLButtonElement>(one)) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
  const say = (asked: Told['asked']) => {
    const waits = asked?.isAllowed === null;
    state.innerHTML = asked ? `${icon(waits ? 'waiting' : 'no')}<span></span>` : '';
    if (asked) state.querySelector('span')!.textContent = waits ? 'You asked for more time. A grown-up can say yes.' : `${asked.saidBy ?? 'A grown-up'} said no`;
    bubble.textContent = asked?.message ?? '';
    bubble.hidden = !asked?.message;
    ask.hidden = waits;
    ask.disabled = false;
    ask.classList.toggle('plain', !!asked);
    ask.querySelector('span')!.textContent = asked ? 'Ask again' : 'Ask for more time';
  };
  let shown = '';
  const refresh = async () => {
    const told = await backend.read().catch(() => null);
    if (!told || JSON.stringify(told) === shown) return;
    shown = JSON.stringify(told);
    picture.innerHTML = icon(told.what.kind === 'bedtime' ? 'bedtime' : 'timeUp');
    title.textContent = heading(told.what);
    more.textContent = moreText(told);
    home.hidden = !told.elsewhere;
    root.dataset.ready = '';
    say(told.asked);
  };
  /** Does what a button says, which then waits for the page to change. */
  const press = (button: HTMLButtonElement, act: () => Promise<void>) =>
    button.addEventListener('click', async () => {
      button.disabled = true;
      wrong.textContent = '';
      try {
        await act();
      } catch (e) {
        button.disabled = false;
        wrong.textContent = String(e);
      }
    });
  press(ask, async () => {
    await backend.ask();
    say({ isAllowed: null, message: null, saidBy: null });
  });
  press(home, () => backend.start());
  press(leave, () => backend.leave());
  void refresh();
  return refresh;
}
