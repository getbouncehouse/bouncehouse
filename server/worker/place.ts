/**
 * How a place is written: an address without what a place ignores, so that one
 * place is one text. `null` for what no browser could open. Which pages a place
 * covers is decided on the computer alone, by `crates/bounce-rules`, which
 * reads any spelling.
 */
export function placeOf(text: string): string | null {
  const typed = text.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z\d]+:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    return null;
  }
  // With a name before the host, it is an email address.
  if (!/^https?:$/.test(url.protocol) || url.username) return null;
  const host = url.hostname.replace(/\.+$/, '').replace(/^www\./, '');
  // A word alone is a search somebody meant, or a slip.
  if (!/[.:]/.test(host) && host !== 'localhost') return null;
  const port = ['', '80', '443'].includes(url.port) ? '' : `:${url.port}`;
  const path = url.pathname.split('/').filter(Boolean).map((part) => `/${part}`).join('');
  return host + port + (url.search ? (path || '/') + url.search : path);
}
