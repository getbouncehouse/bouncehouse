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
  const again = why === 'unchecked' && site ? `<a href="${escape(site.href)}">Try again</a>` : '';
  return `<h1>${escape(title)}</h1><p>${escape(body)}</p><blockquote hidden></blockquote><p class="actions">${ask}${again}<button type="button" class="back">Go back</button></p><p class="asked" role="status"></p>`;
}

/** What the page asks the app, which reads the pane's address itself. */
export interface BlockedBackend {
  message(): Promise<string | null>;
  ask(): Promise<void>;
}

/** Fills `root` with the page, and works its buttons. */
export function showBlocked(root: HTMLElement, search: string, backend: BlockedBackend) {
  root.innerHTML = blockedHtml(search);
  root.querySelector('.back')!.addEventListener('click', () => history.back());
  const ask = root.querySelector<HTMLButtonElement>('.ask');
  if (!ask) return;
  const quote = root.querySelector('blockquote')!;
  // Without it the page still says what it can.
  void backend.message().catch(() => null).then((message) => {
    quote.textContent = message;
    quote.hidden = !message;
  });
  const asked = root.querySelector('.asked')!;
  ask.addEventListener('click', async () => {
    ask.disabled = true;
    asked.textContent = '';
    try {
      await backend.ask();
      ask.textContent = 'Asked';
      asked.textContent = 'An adult in your family can answer on their phone.';
    } catch (e) {
      ask.disabled = false;
      asked.textContent = String(e);
    }
  });
}
