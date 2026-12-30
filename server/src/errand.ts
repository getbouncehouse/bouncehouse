// What a link or a QR code brought someone here to do. It waits through
// signing in, which may leave for a provider's site and come back to `/`, so
// it is kept for this tab, and only as long as a QR code lasts.
//
// The code follows `#`, which a browser sends to nobody.
const KINDS = ['join', 'invitation', 'open'] as const;
export interface Errand {
  kind: (typeof KINDS)[number];
  code: string;
}

const KEY = 'errand';
const LASTS_MS = 10 * 60_000;

/** Reads it once, at load, and takes it out of the address bar. */
export function takeErrand(): Errand | null {
  const kind = KINDS.find((one) => location.pathname === `/${one}`);
  const code = location.hash.slice(1);
  if (kind && /^[\w-]+$/.test(code)) {
    sessionStorage.setItem(KEY, JSON.stringify({ kind, code, until: Date.now() + LASTS_MS }));
    history.replaceState(null, '', '/');
  }
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as (Errand & { until: number }) | null;
    if (kept && kept.until > Date.now()) return { kind: kept.kind, code: kept.code };
  } catch {
    // Not ours.
  }
  endErrand();
  return null;
}
export const endErrand = () => sessionStorage.removeItem(KEY);
