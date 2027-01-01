// A child's own history, in their pane's player panel: the pages and times an
// adult sees on their phone (server/src/History.tsx), and that they do.
import { useEffect, useState } from 'react';
import { dateAt, duration, recentDay, zoneAt } from '../../server/worker/family-time';
import { readHistory, type HistoryPage, type HistoryVisit, type PaneName } from './api';

export function History({ pane }: { pane: PaneName }) {
  const [first, setFirst] = useState<HistoryPage | null>(null);
  const [visits, setVisits] = useState<HistoryVisit[]>([]);
  const [before, setBefore] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const more = async () => {
    setBusy(true);
    setError(null);
    try {
      const page = await readHistory(pane, before);
      if (!first) setFirst(page);
      setVisits((shown) => [...shown, ...page.visits]);
      setBefore(page.before);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void more(), []);
  const zones = first?.timeZones ?? [];
  const today = dateAt(zones, Date.now());
  const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { timeZone: zoneAt(zones, ms), hour: 'numeric', minute: '2-digit' });
  return (
    <div className="history" role="region" aria-label="Your history">
      <p>The adults in your family can see this too.{first?.here && ' Without the internet, only what you did on this computer shows.'}</p>
      {first?.time && first.time.sites.length > 0 && (
        <>
          <h3>Last 7 days: {duration(first.time.totalMs)}</h3>
          <ul>
            {first.time.sites.map(({ id, domain, activeMs }) => (
              <li key={id}><span>{domain}</span><span>{duration(activeMs)}</span></li>
            ))}
          </ul>
        </>
      )}
      {visits.map(({ startedMs, deviceId, visitId, activeMs, site, url, title }, n) => {
        const date = dateAt(zones, startedMs);
        return (
          <div key={`${startedMs}.${deviceId}.${visitId}`}>
            {(n === 0 || dateAt(zones, visits[n - 1].startedMs) !== date) && <h3>{recentDay(date, today)}</h3>}
            <div className="visit">
              <span title={url ?? undefined}>{url ? title || url : 'Sign-in page'}</span>
              <span>{site.domain} · {time(startedMs)} · {duration(activeMs)}</span>
            </div>
          </div>
        );
      })}
      {first && visits.length === 0 && <p>Nothing yet.</p>}
      {!first && !error && <p role="status">Loading…</p>}
      {error && <p className="prompt-error" role="alert">{error}</p>}
      {(error !== null || (first !== null && before !== null)) && (
        <button type="button" disabled={busy} onClick={() => void more()}>{error === null ? 'Show more' : 'Try again'}</button>
      )}
    </div>
  );
}
