// A child's own history, in their pane's player panel: the pages and times an
// adult sees on their phone (server/src/History.tsx), and that they do.
import { useEffect, useState } from 'react';
import { dateAt, duration, recentDay, timeOf } from '../../server/worker/family-time';
import type { Zone } from '../../server/worker/family-time';
import { readBlocked, readHistory, type HistoryBlocked, type HistoryPage, type HistoryVisit, type PaneName } from './api';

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
      // The first page replaces: in development StrictMode asks for it twice.
      setVisits((shown) => (before === null ? page.visits : [...shown, ...page.visits]));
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
  const [blocked, setBlocked] = useState(false);
  return (
    <div className="history" role="region" aria-label="Your history">
      <p>The adults in your family can see this too.{first?.here && ' Without the internet, only what you did on this computer shows.'}</p>
      {first && <button type="button" aria-expanded={blocked} onClick={() => setBlocked(!blocked)}>What was blocked</button>}
      {blocked && <Blocked pane={pane} zones={zones} />}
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
              <span>{site.domain} · {timeOf(zones, startedMs)} · {duration(activeMs)}</span>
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

/** What was blocked for the child, as an adult sees it: kid safe's apart. */
function Blocked({ pane, zones }: { pane: PaneName; zones: Zone[] }) {
  const [all, setAll] = useState<HistoryBlocked[] | null>(null);
  const [before, setBefore] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const more = () => {
    setBusy(true);
    setError(null);
    void readBlocked(pane, before)
      .then((page) => {
        setAll((shown) => (before === null ? page.blocked : [...shown!, ...page.blocked]));
        setBefore(page.before);
      }, (e: unknown) => setError(String(e)))
      .finally(() => setBusy(false));
  };
  useEffect(more, []);
  const today = dateAt(zones, Date.now());
  const list = (name: string, those: HistoryBlocked[]) => those.length > 0 && (
    <section aria-label={name}>
      <h3>{name}</h3>
      {those.map(({ blockedMs, deviceId, blockedId, site, url, reason, times, activity }) => (
        <div key={`${blockedMs}.${deviceId}.${blockedId}`} className="visit">
          <span title={url ?? undefined}>{url ?? site}</span>
          <span>
            {recentDay(dateAt(zones, blockedMs), today)}, {timeOf(zones, blockedMs)}
            {reason === 1 && ' · not in your activities'}
            {activity && ` · from ${activity}`}
            {times > 1 && ` · ${times} times`}
          </span>
        </div>
      ))}
    </section>
  );
  return (
    <div role="region" aria-label="What was blocked">
      {list('By your family', all?.filter(({ reason }) => reason !== 3) ?? [])}
      {list('By Kid safe', all?.filter(({ reason }) => reason === 3) ?? [])}
      {all?.length === 0 && <p>Nothing was blocked.</p>}
      {!all && !error && <p role="status">Loading…</p>}
      {error && <p className="prompt-error" role="alert">{error}</p>}
      {(error !== null || (all !== null && before !== null)) && (
        <button type="button" disabled={busy} onClick={more}>{error === null ? 'Show more' : 'Try again'}</button>
      )}
    </div>
  );
}
