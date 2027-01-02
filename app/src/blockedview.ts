// The page a pane shows in place of a site that kid safe or a rule of the family blocked.

import { escape } from './escape';
import { HOME, HOME_ICON, icon, type IconName } from './icons';

/** The site a blocked page is about, or null when it names none a pane could open. */
export function blockedSite(search: string): URL | null {
  try {
    const site = new URL(new URLSearchParams(search).get('to') ?? '');
    return /^https?:$/.test(site.protocol) ? site : null;
  } catch {
    return null;
  }
}

/** Kid safe's reasons, by the names crates/bounce-kidsafe gives them, and then the family's rules', by app/src-tauri/src/blocked.rs. */
const WHY: Record<string, (site: string) => [icon: IconName, title: string, body: string]> = {
  search: (site) => ['blocked', `${site} is blocked`, 'This search engine has no safe search that stays on. Google, Bing and DuckDuckGo work.'],
  proxy: (site) => ['blocked', `${site} is blocked`, 'It can open any other site, even blocked ones.'],
  filter: (site) => ['blocked', `${site} is blocked`, 'It’s on a list of sites that aren’t for kids or aren’t safe.'],
  unnamed: (site) => ['ask', `Want to open ${site}?`, ''],
  block: (site) => ['blocked', `${site} is blocked`, 'A grown-up in your family blocked it.'],
  unchecked: (site) => ['unsure', `Couldn’t check ${site}`, 'Each site is checked before it opens, and the check isn’t answering. This computer may be offline, or its network may block the check.'],
};

/** The site's name, and what the page says before anyone has asked. */
function first(search: string) {
  const site = blockedSite(search);
  const why = new URLSearchParams(search).get('why') ?? '';
  const name = site?.hostname.replace(/^www\./, '') ?? 'This site';
  const [picture, title, body] = (Object.hasOwn(WHY, why) ? WHY[why] : WHY.filter)(name);
  return { site, why, name, picture, title, body };
}

export function blockedHtml(search: string): string {
  const { site, why, picture, title, body } = first(search);
  const canAsk = site && (why === 'unnamed' || why === 'block');
  const ask = canAsk ? `<button type="button" class="ask">${icon('ask')}<span>Ask a grown-up</span></button>` : '';
  const home = canAsk ? `<a class="home" href="padtest.html">${HOME_ICON}${HOME}</a>` : '';
  const again = why === 'unchecked' && site ? `<a class="again" href="${escape(site.href)}">${icon('again')}Try again</a>` : '';
  return `<div class="picture ${picture}">${icon(picture)}</div><div class="says" role="status"><h1>${escape(title)}</h1><p class="body">${escape(body)}</p><div class="said answer" hidden><blockquote class="bubble"></blockquote></div><div class="said block" hidden><p></p><blockquote class="bubble"></blockquote></div></div><p class="actions">${ask}${again}${home}<button type="button" class="back">${icon('back')}Go back</button></p><p class="wrong" role="alert"></p>`;
}

/** What the app tells of the page that was blocked. */
export interface Told {
  /** What an adult wrote with the block. */
  message: string | null;
  /** What the adult who wrote it is called. Null: they left the family. */
  saidBy: string | null;
  /** Whether the child asked for it this week. A null `isAllowed`: no adult has answered. */
  asked: { isAllowed: boolean | null; message: string | null; saidBy: string | null } | null;
}

/** What the page asks the app, which reads the pane's address itself. */
export interface BlockedBackend {
  read(): Promise<Told | null>;
  ask(): Promise<void>;
}

/** Fills `root` with the page, and works its buttons. Answers with what reads again what an adult said. */
export function showBlocked(root: HTMLElement, search: string, backend: BlockedBackend): () => Promise<void> {
  root.innerHTML = blockedHtml(search);
  root.querySelector('.back')!.addEventListener('click', () => history.back());
  const ask = root.querySelector<HTMLButtonElement>('button.ask');
  if (!ask) return async () => {};
  const { name, ...before } = first(search);
  const [picture, title, body, answer, block, wrong] = ['.picture', 'h1', '.body', '.answer', '.block', '.wrong'].map((one) => root.querySelector<HTMLElement>(one)!);
  /** What an adult wrote with the block, and who: the page keeps saying it after an ask. */
  let written: Pick<Told, 'message' | 'saidBy'> = { message: null, saidBy: null };
  const bubble = (said: HTMLElement, message: string | null) => {
    said.querySelector('.bubble')!.textContent = message;
    said.hidden = !message;
  };
  const say = (shows: IconName, heading: string, text: string, message: string | null) => {
    picture.className = `picture ${shows}`;
    picture.innerHTML = icon(shows);
    title.textContent = heading;
    body.textContent = text;
    bubble(answer, message);
    bubble(block, written.message);
    block.querySelector('p')!.textContent = `${written.saidBy ?? 'A grown-up'} ${shows === before.picture ? 'said' : 'blocked it and said'}`;
    wrong.textContent = '';
  };
  const waiting = () => {
    say('waiting', `You asked for ${name}`, 'It opens here when a grown-up says yes.', null);
    ask.hidden = true;
  };
  let shown = '';
  const refresh = async () => {
    // Without an answer the page still says what it can.
    const told = await backend.read().catch(() => null);
    if (!told || JSON.stringify(told) === shown) return;
    shown = JSON.stringify(told);
    const { message, asked } = told;
    written = told;
    if (asked?.isAllowed === null) return waiting();
    if (asked?.isAllowed === false) say('no', `${asked.saidBy ?? 'A grown-up'} said no to ${name}`, '', asked.message);
    // What they wrote with the block says more than that they blocked it.
    else say(before.picture, before.title, message ? '' : before.body, null);
    ask.hidden = false;
    ask.disabled = false;
    ask.querySelector('span')!.textContent = asked ? 'Ask again' : 'Ask a grown-up';
    ask.classList.toggle('plain', !!asked);
  };
  ask.addEventListener('click', async () => {
    ask.disabled = true;
    wrong.textContent = '';
    try {
      await backend.ask();
      waiting();
    } catch (e) {
      ask.disabled = false;
      wrong.textContent = String(e);
    }
  });
  void refresh();
  return refresh;
}
