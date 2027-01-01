// The page a pane shows in place of a site that kid safe or a rule of the family blocked.

import { escape } from './escape';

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
const WHY: Record<string, (site: string) => [title: string, body: string]> = {
  search: (site) => [`${site} is blocked`, 'This search engine has no safe search that stays on. Google, Bing and DuckDuckGo work.'],
  proxy: (site) => [`${site} is blocked`, 'It can open any other site, even blocked ones.'],
  filter: (site) => [`${site} is blocked`, 'It’s on a list of sites that aren’t for kids or aren’t safe.'],
  unnamed: (site) => [`${site} isn’t in your activities`, 'You can ask an adult to open it.'],
  block: (site) => [`${site} is blocked`, 'An adult in your family blocked it.'],
  unchecked: (site) => [`Couldn’t check ${site}`, 'Each site is checked before it opens, and the check isn’t answering. This computer may be offline, or its network may block the check.'],
};

export function blockedHtml(search: string): string {
  const site = blockedSite(search);
  const why = new URLSearchParams(search).get('why') ?? '';
  const words = Object.hasOwn(WHY, why) ? WHY[why] : WHY.filter;
  const [title, body] = words(site?.hostname.replace(/^www\./, '') ?? 'This site');
  const ask = site && (why === 'unnamed' || why === 'block') ? '<button type="button" class="ask">Ask</button>' : '';
  const start = ask && '<a class="start" href="padtest.html">See your activities</a>';
  const again = why === 'unchecked' && site ? `<a href="${escape(site.href)}">Try again</a>` : '';
  return `<h1>${escape(title)}</h1><p>${escape(body)}</p><blockquote hidden></blockquote><p class="actions">${ask}${again}<button type="button" class="back">Go back</button>${start}</p><p class="asked" role="status"></p>`;
}

/** What the app tells of the page that was blocked. */
export interface Told {
  /** What an adult wrote with the block. */
  message: string | null;
  /** Whether the child asked for it this week. A null `isAllowed`: no adult has answered. */
  asked: { isAllowed: boolean | null; message: string | null } | null;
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
  const ask = root.querySelector<HTMLButtonElement>('.ask');
  if (!ask) return async () => {};
  const quote = root.querySelector('blockquote')!;
  const asked = root.querySelector('.asked')!;
  const waiting = () => {
    ask.disabled = true;
    ask.textContent = 'Asked';
    asked.textContent = 'An adult in your family can answer on their phone.';
  };
  let shown = '';
  const refresh = async () => {
    // Without an answer the page still says what it can.
    const told = await backend.read().catch(() => null);
    if (!told || JSON.stringify(told) === shown) return;
    shown = JSON.stringify(told);
    quote.textContent = told.message;
    quote.hidden = !told.message;
    if (told.asked?.isAllowed === null) return waiting();
    ask.disabled = false;
    ask.textContent = told.asked ? 'Ask again' : 'Ask';
    asked.textContent = told.asked?.isAllowed === false ? `An adult said no${told.asked.message ? `: “${told.asked.message}”` : '.'}` : '';
  };
  ask.addEventListener('click', async () => {
    ask.disabled = true;
    asked.textContent = '';
    try {
      await backend.ask();
      waiting();
    } catch (e) {
      ask.disabled = false;
      asked.textContent = String(e);
    }
  });
  void refresh();
  return refresh;
}
