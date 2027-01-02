// What a pane's start page shows a child above the controller check: their
// activities, and in Adventure their favorites, and what an adult answered.
// Each is a button or a link, so a pad that is the pane's mouse works them.

import { icon, type IconName } from './icons';

/** As app/src-tauri/src/start.rs tells it. */
export interface Start {
  isPlayroom: boolean;
  activities: { id: number; name: string }[];
  favorites: { url: string; name: string; site: string }[];
  answers: { url: string; site: string; isAllowed: boolean; message: string | null; saidBy: string | null }[];
}

export interface StartBackend {
  /** Null for anyone but a child of the family. */
  read(): Promise<Start | null>;
  open(activity: number): Promise<void>;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>, ...children: (Node | string)[]) {
  const made = Object.assign(document.createElement(tag), props);
  made.append(...children);
  return made;
}

/** An icon, as an element. */
function picture(name: IconName) {
  const made = document.createElement('template');
  made.innerHTML = icon(name);
  return made.content.firstElementChild!;
}

/** White text reads on each. */
const COLORS = ['#2f7d4f', '#a85a14', '#4b5fc4', '#8a4bb0', '#1f7485', '#b83a5e'];

/** A tile's first letter, in a color that is always the same for its name. */
function letter(name: string) {
  const made = el('i', { textContent: [...name.trim()][0]?.toUpperCase() ?? '' });
  made.setAttribute('aria-hidden', 'true');
  made.style.background = COLORS[[...name].reduce((sum, one) => (sum * 31 + one.codePointAt(0)!) % 9973, 7) % COLORS.length]!;
  return made;
}

function group(name: string, shows: IconName, tiles: HTMLElement[]) {
  const section = el('section', {}, el('h2', {}, picture(shows), name), el('div', { className: 'tiles' }, ...tiles));
  section.setAttribute('aria-label', name);
  return section;
}

/** Fills `root`, and answers with what fills it again if anything has changed. */
export function showStart(root: HTMLElement, backend: StartBackend): () => Promise<void> {
  let shown = '';
  const refresh = async () => {
    // Without an answer the page stays as it is.
    const start = await backend.read().catch(() => undefined);
    const now = JSON.stringify(start);
    if (start === undefined || now === shown) return;
    shown = now;
    root.replaceChildren();
    if (!start) return;
    const error = el('p', { className: 'start-error' });
    error.setAttribute('role', 'alert');
    const answers = start.answers.map(({ url, site, isAllowed, message, saidBy }) =>
      isAllowed
        ? el('p', {}, picture('yes'), el('span', {}, 'You can open ', el('a', { href: url, title: url, textContent: site }), ' now.'))
        : el('div', { className: 'answer', title: url }, picture('no'), el('div', {}, `${saidBy ?? 'A grown-up'} said no to ${site}${message ? '' : '.'}`, ...(message ? [el('blockquote', { className: 'bubble', textContent: message })] : []))));
    if (answers.length) root.append(el('div', { className: 'answers' }, ...answers));
    const open = (id: number) => void backend.open(id).catch((e: unknown) => (error.textContent = String(e)));
    if (start.activities.length)
      root.append(group('Activities', 'activities', start.activities.map(({ id, name }) => el('button', { type: 'button', onclick: () => open(id) }, letter(name), el('span', { textContent: name })))));
    else if (start.isPlayroom) root.append(el('p', { className: 'none' }, 'A grown-up in your family can give you activities from their phone.'));
    if (start.favorites.length)
      root.append(group('Favorites', 'star', start.favorites.map(({ url, name, site }) => el('a', { href: url, title: url }, letter(name), el('span', { textContent: name }), ...(name === site ? [] : [el('small', { textContent: site })])))));
    root.append(error);
  };
  void refresh();
  return refresh;
}
