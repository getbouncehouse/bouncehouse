import { blockedSite } from './blockedview';

/** Which of the app's own pages a pane URL is, if one. */
function ownPage(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const own = parsed.protocol === 'tauri:' || parsed.hostname === 'tauri.localhost' || (parsed.hostname === 'localhost' && parsed.port === '5173');
  return own ? parsed : null;
}

/** Whether a pane URL is the app's own controller-check page, which the address bar shows as empty. */
export function isStartPage(url: string): boolean {
  return ownPage(url)?.pathname === '/padtest.html';
}

/** What the address bar shows for a pane URL: for a blocked site's page, the site. */
export function displayAddress(url: string): string {
  const own = ownPage(url);
  if (own?.pathname === '/blocked.html') return blockedSite(own.search)?.href ?? '';
  return url === '' || isStartPage(url) ? '' : url;
}
