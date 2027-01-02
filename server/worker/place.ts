/**
 * How a place is written: an address without what a place ignores, so that one
 * place is one text. `null` for what no browser could open. Which pages a place
 * covers is decided on the computer alone, by `crates/bounce-rules`, which
 * reads any spelling. A host of one word, such as a router's, is a place: a
 * computer reports pages on it.
 */
export function placeOf(text: string): string | null {
  const url = urlOf(text);
  return url && placeAt(url);
}

/** A place as an adult types it, which a word alone is not. */
export function typedPlaceOf(text: string): string | null {
  const url = addressOf(text);
  return url && placeAt(url);
}

/** An address as an adult types it, with or without its `https://`. */
export function addressOf(text: string): URL | null {
  const url = urlOf(text);
  // A word alone is a search somebody meant, or a slip.
  return url && (/[.:]/.test(hostOf(url)) || hostOf(url) === 'localhost') ? url : null;
}

function urlOf(text: string): URL | null {
  const typed = text.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z\d]+:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    return null;
  }
  // With a name before the host, it is an email address.
  return /^https?:$/.test(url.protocol) && !url.username && hostOf(url) ? url : null;
}

function hostOf(url: URL) {
  const port = ['', '80', '443'].includes(url.port) ? '' : `:${url.port}`;
  return url.hostname.replace(/\.+$/, '').replace(/^www\./, '') + port;
}
function placeAt(url: URL, parts = partsOf(url), params = paramsOf(url)) {
  const path = parts.map((part) => `/${part}`).join('');
  return hostOf(url) + (params ? `${path || '/'}?${params}` : path);
}
const partsOf = (url: URL) => url.pathname.split('/').filter(Boolean).map(spelled);
/** Each once, and in one order, since a place has none. */
const paramsOf = (url: URL) =>
  [...new Set([...url.searchParams].map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`))].sort().join('&');
function spelled(part: string) {
  try {
    return encodeURIComponent(decodeURIComponent(part));
  } catch {
    // Not text: as it came.
    return part;
  }
}

export interface PlaceChoice {
  place: string;
  what: 'page' | 'path' | 'host' | 'site';
}

/** The places an adult picks from for a page, narrowest first. `site`: its root domain, as the computer draws it. */
export function placesFor(address: string, site: string): PlaceChoice[] {
  const url = new URL(address);
  // The rest of a video's address says how someone came to it.
  const video = /(^|\.)youtube\.com$/.test(url.hostname) && url.pathname === '/watch' ? url.searchParams.get('v') : null;
  const parts = partsOf(url);
  const choices: PlaceChoice[] = [
    { what: 'page', place: placeAt(url, parts, video ? `v=${encodeURIComponent(video)}` : undefined) },
    { what: 'path', place: placeAt(url, url.search ? parts : parts.slice(0, -1), '') },
    { what: 'host', place: hostOf(url) },
    { what: 'site', place: site },
  ];
  // A site on a port of its own is that host.
  if (hostOf(url).includes(':')) choices.pop();
  // Of two that are the same, the wider name says it better.
  const kept = choices.filter(({ place }, n) => !choices.slice(n + 1).some((wider) => wider.place === place));
  return video ? kept.filter(({ what }) => what !== 'path') : kept;
}
