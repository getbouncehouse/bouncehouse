// An adult's phone: what a child did, by site, by hour and page by page.
import { useEffect, useState } from 'react';
import { addDays, dateAt, duration, recentDay, zoneAt, type Zone } from '../worker/family-time.ts';
import { getHours, getSites, getVisits, ShownError, type DayHours, type Sites, type VisitKey, type Visit } from './api.ts';

const hourName = (hour: number) => new Date(hour * 3_600_000).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric' });
/** At the family's time, wherever the phone is. */
const timeOf = (zones: Zone[], ms: number) => new Date(ms).toLocaleTimeString(undefined, { timeZone: zoneAt(zones, ms), hour: 'numeric', minute: '2-digit' });

const RANGES = [{ days: 1, says: 'Today' }, { days: 7, says: '7 days' }, { days: 30, says: '30 days' }];

interface Props {
  child: { id: number; name: string };
  zones: Zone[];
  back: () => void;
}

export function ChildHistory({ child, zones, back }: Props) {
  const [days, setDays] = useState(7);
  const [site, setSite] = useState<{ id: number; domain: string } | null>(null);
  const [report, setReport] = useState<{ time: Sites; hours: DayHours[] }>();
  const [failed, setFailed] = useState('');
  const [tries, setTries] = useState(0);
  const today = dateAt(zones, Date.now());
  useEffect(() => {
    let isOver = false;
    const range = { from: addDays(today, 1 - days), to: today };
    setFailed('');
    Promise.all([getSites(child.id, range), getHours(child.id, range)]).then(
      ([time, hours]) => !isOver && setReport({ time, hours }),
      (error: unknown) => !isOver && setFailed(messageOf(error)),
    );
    return () => void (isOver = true);
  }, [child.id, days, today, tries]);

  if (site) return <Visits key={site.id} child={child} zones={zones} site={site} today={today} back={() => setSite(null)} />;
  return (
    <>
      <h1>{child.name}’s history</h1>
      <p>{child.name} can see this too.</p>
      <div className="ranges" role="group" aria-label="Show">
        {RANGES.map((range) => (
          <button key={range.days} className="secondary" aria-pressed={range.days === days} onClick={() => setDays(range.days)}>{range.says}</button>
        ))}
      </div>
      {failed ? (
        <>
          <p className="error" role="alert">{failed}</p>
          <div className="actions"><button className="secondary" onClick={() => setTries(tries + 1)}>Try again</button></div>
        </>
      ) : !report ? (
        <p role="status">Loading…</p>
      ) : report.time.sites.length === 0 ? (
        <p className="nothing">Nothing in these days.</p>
      ) : (
        <>
          <Hours hours={report.hours} today={today} total={report.time.totalMs} />
          <section className="group" aria-label="Sites">
            <h2>Sites</h2>
            <ul className="rows">
              {report.time.sites.map(({ id, domain, activeMs, visits }) => (
                <li key={id}>
                  <button className="row" onClick={() => setSite({ id, domain })}>
                    <span>{domain}<small>{duration(activeMs)} · {visits === 1 ? '1 page' : `${visits} pages`} opened</small></span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      <Visits child={child} zones={zones} site={null} today={today} />
      <div className="actions"><button className="secondary" onClick={back}>Back</button></div>
    </>
  );
}

const messageOf = (error: unknown) => (error instanceof ShownError ? error.message : 'That did not work. Try again.');

/** Each day's 24 hours, as bars that are full for a whole hour. */
function Hours({ hours, today, total }: { hours: DayHours[]; today: string; total: number }) {
  return (
    <section className="group" aria-label="Time by hour">
      <h2>{duration(total)}</h2>
      <div className="hours" aria-hidden="true">
        <span /><span className="axis">{[0, 6, 12, 18].map((hour) => <span key={hour}>{hourName(hour)}</span>)}</span><span />
      </div>
      <ul className="rows">
        {[...hours].reverse().map(({ date, ms }) => (
          <li key={date} className="hours">
            <span>{recentDay(date, today)}</span>
            <span className="strip" role="img" aria-label={ms.flatMap((part, hour) => (part ? [`${hourName(hour)}: ${duration(part)}`] : [])).join(', ')}>
              {ms.map((part, hour) => (
                <span key={hour} title={part ? `${hourName(hour)}: ${duration(part)}` : undefined}>
                  <span style={{ height: part && `max(2px, ${Math.min(100, part / 36_000)}%)` }} />
                </span>
              ))}
            </span>
            <span>{duration(ms.reduce((sum, part) => sum + part, 0))}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Pages, newest first, of one site or all. */
function Visits({ child, zones, site, today, back }: Omit<Props, 'back'> & { site: { id: number; domain: string } | null; today: string; back?: () => void }) {
  const [visits, setVisits] = useState<Visit[]>([]);
  /** Where the next ones start. Undefined: nothing has loaded. */
  const [next, setNext] = useState<VisitKey | null>();
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const more = async () => {
    setBusy(true);
    setFailed('');
    try {
      const answer = await getVisits(child.id, site?.id ?? null, next ?? null);
      setVisits((before) => (next ? [...before, ...answer.visits] : answer.visits));
      setNext(answer.before);
    } catch (error) {
      setFailed(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void more(), []);
  const days = new Map<string, Visit[]>();
  for (const visit of visits) {
    const date = dateAt(zones, visit.startedMs);
    days.set(date, [...(days.get(date) ?? []), visit]);
  }
  return (
    <>
      {site && <h1>{site.domain}</h1>}
      <section className="group" aria-label="Pages">
        <h2>{site ? `${child.name}’s pages` : 'Every page'}</h2>
        {[...days].map(([date, those]) => (
          <section key={date} aria-label={recentDay(date, today)}>
            <h3>{recentDay(date, today)}</h3>
            <ul className="rows">
              {those.map(({ startedMs, deviceId, visitId, activeMs, url, title, site: of }) => (
                <li key={`${startedMs}.${deviceId}.${visitId}`}>
                  <span className="row">
                    <span>
                      {url ? <a href={url} target="_blank" rel="noreferrer noopener">{title || url}</a> : 'Sign-in page'}
                      <small>{timeOf(zones, startedMs)} · {duration(activeMs)}{!site && ` · ${of.domain}`}</small>
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {next === null && !visits.length && <p>Nothing yet. Pages show here a minute or so after they are opened.</p>}
        {next === undefined && !failed && <p role="status">Loading…</p>}
        {failed && <p className="error" role="alert">{failed}</p>}
        {(next || failed) && <button className="link" disabled={busy} onClick={() => void more()}>{failed ? 'Try again' : 'Show more'}</button>}
      </section>
      {back && <div className="actions"><button className="secondary" onClick={back}>Back</button></div>}
    </>
  );
}
