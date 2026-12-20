/** Whether a pane URL is the app's own controller-check page, which the address bar shows as empty. */
export function isStartPage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.pathname !== '/padtest.html') return false;
  return (
    parsed.protocol === 'tauri:' ||
    parsed.hostname === 'tauri.localhost' ||
    (parsed.hostname === 'localhost' && parsed.port === '5173')
  );
}

/** What the address bar shows for a pane URL. */
export function displayAddress(url: string): string {
  return url === '' || isStartPage(url) ? '' : url;
}
