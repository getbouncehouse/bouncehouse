// An adult's phone: how long the children may play. Limits, bedtime and the
// weekend days, for every child or for one, and more time, asked for or not.
// Contract: docs/specs/family-data.md -> "Limits".
import { useState } from 'react';
import { duration, timeOf, zoneAt, type Zone } from '../worker/family-time.ts';
import {
  answerTimeAsk, getLimits, getRules, giveTime, GIVEN, LIMIT, saveBedtime, saveLimit, setWeekend,
  type Amounts, type Family, type LimitKind, type Limits, type Nights, type TimeAsk,
} from './api.ts';
import { Back, NoIcon, submit, useLoad, Waiting, YesIcon, type FormProps } from './Rules.tsx';

type Child = Family['children'][number];
type Night = NonNullable<Nights['school']>;
const MINUTE = 60_000;

// --- In words -------------------------------------------------------------------

const amount = (ms: number | null) => (ms === null ? 'No limit' : ms === 0 ? 'No time' : duration(ms));
function amountsText(amounts: Amounts | undefined) {
  const { schoolMs, weekendMs } = amounts ?? { schoolMs: null, weekendMs: null };
  if (schoolMs === weekendMs) return schoolMs ? `${amount(schoolMs)} a day` : amount(schoolMs);
  return `School days: ${amount(schoolMs).toLowerCase()} · Weekends: ${amount(weekendMs).toLowerCase()}`;
}

const NOON = 720;
const DAY_MINUTES = 1440;
/** Minutes after noon as a time field has them, such as 20:00 for 480. */
function toField(minutes: number) {
  const ofDay = (minutes + NOON) % DAY_MINUTES;
  return [Math.floor(ofDay / 60), ofDay % 60].map((part) => String(part).padStart(2, '0')).join(':');
}
/** And back. `isEnd`: noon is the end of the night, and not its start. */
function fromField(value: string, isEnd: boolean) {
  const [hours, minutes] = value.split(':').map(Number) as [number, number];
  const after = (hours * 60 + minutes + NOON) % DAY_MINUTES;
  return isEnd && after === 0 ? DAY_MINUTES : after;
}
const clockText = (minutes: number) =>
  new Date(Date.UTC(2000, 0, 1, 12, minutes)).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
const nightText = (night: Night | null) => (night ? `${clockText(night.from)} to ${clockText(night.until)}` : 'none');
function nightLines(nights: Nights | undefined) {
  const [school, weekend] = [nightText(nights?.school ?? null), nightText(nights?.weekend ?? null)];
  if (school === weekend) return [nights?.school ? school : 'No bedtime'];
  return [`School nights: ${school}`, `Weekend nights: ${weekend}`];
}

/** Monday first. A weekend has 1 for Sunday, 2 for Monday, to 64. */
const DAYS = [1, 2, 3, 4, 5, 6, 0].map((day) => ({
  bit: 1 << day,
  name: new Date(Date.UTC(2000, 0, 2 + day)).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'long' }),
}));
const weekendText = (weekend: number) => DAYS.filter(({ bit }) => weekend & bit).map(({ name }) => name).join(', ') || 'None';

const zoneNote = (zones: Zone[]) => `By the clock in ${zoneAt(zones, Date.now()).replaceAll('_', ' ')}.`;

// --- A child's limits, or every child's ---------------------------------------------

interface What {
  name: string;
  kind: LimitKind;
  activityId: number | null;
}
type View = { on: 'limit'; what: What } | { on: 'bedtime' } | { on: 'weekend' } | null;

/** `child` null: what holds for every child without one of their own. */
export function LimitsPage({ child, zones, busy, change, back }: FormProps & { child: Child | null; zones: Zone[] }) {
  const { value, failed, reload } = useLoad(async () => {
    const [limits, rules] = await Promise.all([getLimits(), getRules()]);
    return { limits, activities: rules.activities };
  });
  const [view, setView] = useState<View>(null);
  const title = child ? `${child.name}’s time` : 'Time limits and bedtime';
  if (!value || failed) return <><h1>{title}</h1><Waiting failed={failed} reload={reload} /><Back back={back} /></>;
  const { limits, activities } = value;
  const personId = child?.id ?? null;
  const forms = { busy, back: () => setView(null), change: (action: () => Promise<unknown>) => change(action, () => (setView(null), reload())) };
  const find = (whose: number | null, { kind, activityId }: What) =>
    limits.limits.find((one) => one.personId === whose && one.kind === kind && one.activityId === activityId);
  const bedtime = (whose: number | null) => limits.bedtimes.find((one) => one.personId === whose);

  if (view?.on === 'limit') {
    const { name, ...of } = view.what;
    return (
      <LimitForm
        {...forms} title={name} child={child} own={find(personId, view.what)} shared={child ? find(null, view.what) : undefined}
        save={(amounts) => saveLimit({ personId, ...of }, amounts)}
      />
    );
  }
  if (view?.on === 'bedtime')
    return <BedtimeForm {...forms} child={child} zones={zones} own={bedtime(personId)} shared={child ? bedtime(null) : undefined} />;
  if (view?.on === 'weekend') return <WeekendForm {...forms} weekend={limits.weekend} />;

  const used = limits.used.find((one) => one.personId === personId);
  /** A limit, the child's own or every child's, and what of it is used today. */
  const row = (what: What, usedMs: number | undefined) => {
    const own = find(personId, what);
    const says = [amountsText(own ?? find(null, what)), child && own && `Only ${child.name}`];
    return (
      <li key={`${what.kind} ${what.activityId}`}>
        <button className="row" onClick={() => setView({ on: 'limit', what })}><span>{what.name}<small>{says.filter(Boolean).join(' · ')}</small>{child && <small>{usedMs ? duration(usedMs) : 'None'} used today</small>}</span></button>
      </li>
    );
  };
  const theirs = activities.filter(({ children }) => !child || children === null || children.includes(child.id));
  return (
    <>
      <h1>{title}</h1>
      <p>{child ? `What you set here is for ${child.name} alone.` : 'For every child, unless you set something else for one.'} Play stops at whichever limit comes first.</p>
      {child && <MoreTime child={child} zones={zones} extra={limits.extra} busy={busy} give={(minutes) => forms.change(() => giveTime(child.id, minutes))} />}
      <section className="group" aria-label="Limits">
        <h2>Limits</h2>
        <ul className="rows">
          {row({ name: 'The whole day', kind: LIMIT.day, activityId: null }, used?.dayMs)}
          {row({ name: 'Candy', kind: LIMIT.candy, activityId: null }, used?.candyMs)}
        </ul>
      </section>
      <section className="group" aria-label="Bedtime">
        <h2>Bedtime</h2>
        <ul className="rows">
          <li>
            <button className="row" onClick={() => setView({ on: 'bedtime' })}>
              <span>{nightLines(bedtime(personId) ?? bedtime(null)).map((line) => <div key={line}>{line}</div>)}{child && bedtime(personId) && <small>Only {child.name}</small>}</span>
            </button>
          </li>
        </ul>
      </section>
      {theirs.length > 0 && (
        <section className="group" aria-label="Activities">
          <h2>Activities</h2>
          <ul className="rows">
            {theirs.map(({ id, name }) => row({ name, kind: LIMIT.activity, activityId: id }, used?.activities.find((one) => one.id === id)?.ms))}
          </ul>
        </section>
      )}
      {!child && (
        <section className="group" aria-label="Weekend">
          <h2>Weekend days</h2>
          <ul className="rows">
            <li><button className="row" onClick={() => setView({ on: 'weekend' })}><span>{weekendText(limits.weekend)}</span></button></li>
          </ul>
        </section>
      )}
      <Back back={back} />
    </>
  );
}

function MoreTime({ child, zones, extra, busy, give }: { child: Child; zones: Zone[]; extra: Limits['extra']; busy: boolean; give: (minutes: number) => void }) {
  const until = extra.find((one) => one.personId === child.id && one.untilMs > Date.now())?.untilMs;
  return (
    <section className="group" aria-label="More time">
      <h2>More time</h2>
      <p role="status">{until ? extraText(child, zones, until) : `${child.name} can play from now, whatever has run out.`}</p>
      <div className="ranges">
        {GIVEN.map((minutes) => <button key={minutes} className="secondary" disabled={busy} onClick={() => give(minutes)}>{until && '+ '}{duration(minutes * MINUTE)}</button>)}
      </div>
    </section>
  );
}
const extraText = (child: Child, zones: Zone[], untilMs: number) => `${child.name} has more time until ${timeOf(zones, untilMs)}, or until a bedtime that begins before then.`;

// --- Setting them ---------------------------------------------------------------------

/** Whether a child has the same as every child, or their own. */
function Whose({ child, shared, isOwn, setOwn }: { child: Child; shared: string; isOwn: boolean; setOwn: (isOwn: boolean) => void }) {
  return (
    <fieldset>
      <legend>For {child.name}</legend>
      <label className="choice">
        <input type="radio" name="whose" checked={!isOwn} onChange={() => setOwn(false)} />
        The same as every child
        <small>{shared}</small>
      </label>
      <label className="choice">
        <input type="radio" name="whose" checked={isOwn} onChange={() => setOwn(true)} />
        Only for {child.name}
      </label>
    </fieldset>
  );
}

const AMOUNTS = [0, 15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480, 600, 720].map((minutes) => minutes * MINUTE);

function LimitForm({ title, child, own, shared, save, busy, change, back }: FormProps & {
  title: string; child: Child | null; own?: Amounts; shared?: Amounts; save: (amounts: Amounts | null) => Promise<unknown>;
}) {
  const [isOwn, setOwn] = useState(!child || !!own);
  const begun = own ?? shared;
  const [schoolMs, setSchool] = useState(begun?.schoolMs ?? null);
  const [weekendMs, setWeekendMs] = useState(begun?.weekendMs ?? null);
  // A child's own "no limit" is kept. Every child's is the same as none.
  const isNone = !isOwn || (!child && schoolMs === null && weekendMs === null);
  const field = (id: string, label: string, value: number | null, set: (ms: number | null) => void) => (
    <>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value ?? ''} onChange={(event) => set(event.target.value === '' ? null : Number(event.target.value))}>
        <option value="">No limit</option>
        {[...new Set([...AMOUNTS, ...(value === null ? [] : [value])])].sort((a, b) => a - b).map((ms) => <option key={ms} value={ms}>{amount(ms)}</option>)}
      </select>
    </>
  );
  return (
    <>
      <h1>{title}</h1>
      <form onSubmit={submit(() => change(() => save(isNone ? null : { schoolMs, weekendMs })))}>
        {child && <Whose child={child} shared={amountsText(shared)} isOwn={isOwn} setOwn={setOwn} />}
        {isOwn && field('school', 'School days', schoolMs, setSchool)}
        {isOwn && field('weekend', 'Weekend days', weekendMs, setWeekendMs)}
        <button className="primary" disabled={busy}>Save</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

const USUAL: Night = { from: 480, until: 1140 };

function BedtimeForm({ child, zones, own, shared, busy, change, back }: FormProps & { child: Child | null; zones: Zone[]; own?: Nights; shared?: Nights }) {
  const [isOwn, setOwn] = useState(!child || !!own);
  const begun = own ?? shared;
  const start = (night: Night | null | undefined) => ({ isOn: !!night, from: toField((night ?? USUAL).from), until: toField((night ?? USUAL).until) });
  const [school, setSchool] = useState(start(begun?.school));
  const [weekend, setWeekendNight] = useState(start(begun?.weekend));
  const [wrong, setWrong] = useState('');
  const save = () => {
    const night = ({ isOn, from, until }: typeof school) => (isOn ? { from: fromField(from, false), until: fromField(until, true) } : null);
    const nights = { school: night(school), weekend: night(weekend) };
    if (isOwn && [nights.school, nights.weekend].some((one) => one && one.from >= one.until)) return setWrong('A bedtime begins after noon and ends by the next noon.');
    setWrong('');
    const isNone = !isOwn || (!child && !nights.school && !nights.weekend);
    change(() => saveBedtime(child?.id ?? null, isNone ? null : nights));
  };
  const fields = (id: string, label: string, says: string, night: typeof school, set: (night: typeof school) => void) => (
    <fieldset>
      <label className="choice">
        <input type="checkbox" checked={night.isOn} onChange={(event) => set({ ...night, isOn: event.target.checked })} />
        {label}
        <small>{says}</small>
      </label>
      {night.isOn && (
        <div className="times">
          <label htmlFor={`${id}-from`}>From</label>
          <label htmlFor={`${id}-until`}>Until</label>
          <input id={`${id}-from`} type="time" required value={night.from} onChange={(event) => set({ ...night, from: event.target.value })} />
          <input id={`${id}-until`} type="time" required value={night.until} onChange={(event) => set({ ...night, until: event.target.value })} />
        </div>
      )}
    </fieldset>
  );
  return (
    <>
      <h1>Bedtime</h1>
      <p>Nothing opens during it. {zoneNote(zones)}</p>
      <form onSubmit={submit(save)}>
        {child && <Whose child={child} shared={nightLines(shared).join(' · ')} isOwn={isOwn} setOwn={setOwn} />}
        {isOwn && fields('school', 'School nights', 'Before a school day.', school, setSchool)}
        {isOwn && fields('weekend', 'Weekend nights', 'Before a weekend day.', weekend, setWeekendNight)}
        {wrong && <p className="error" role="alert">{wrong}</p>}
        <button className="primary" disabled={busy}>Save</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

function WeekendForm({ weekend, busy, change, back }: FormProps & { weekend: number }) {
  const [days, setDays] = useState(weekend);
  return (
    <>
      <h1>Weekend days</h1>
      <p>For every child. The other days are school days.</p>
      <form onSubmit={submit(() => change(() => setWeekend(days)))}>
        <fieldset>
          {DAYS.map(({ bit, name }) => (
            <label key={bit} className="choice">
              <input type="checkbox" checked={(days & bit) > 0} onChange={() => setDays(days ^ bit)} />
              {name}
            </label>
          ))}
        </fieldset>
        <button className="primary" disabled={busy}>Save</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

// --- A child asks for more --------------------------------------------------------------

/** On the family's page, with every answer but a message. */
export const TimeAskCard = ({ ask, child, zones, busy, change, refuse }: Omit<FormProps, 'back'> & { ask: TimeAsk; child: Child; zones: Zone[]; refuse: () => void }) => (
  <section className="asked" aria-label={`${child.name} asks for more time`}>
    <strong>{child.name} asks for more time</strong>
    <p>Asked at {timeOf(zones, ask.askedMs)}. More time starts when you give it.</p>
    <div className="actions">
      {GIVEN.map((minutes) => (
        <button key={minutes} className="primary" disabled={busy} onClick={() => change(() => answerTimeAsk(ask.id, { yes: true, minutes }))}><YesIcon />Give {duration(minutes * MINUTE)}</button>
      ))}
      <button className="secondary" disabled={busy} onClick={() => change(() => answerTimeAsk(ask.id, { yes: false, message: null }))}><NoIcon />Tell {child.name} no</button>
    </div>
    <button className="link" onClick={refuse}>Say no and why</button>
  </section>
);

export function RefuseTime({ ask, child, busy, change, back }: FormProps & { ask: TimeAsk; child: Child }) {
  const [message, setMessage] = useState('');
  return (
    <>
      <h1>No more time</h1>
      <form onSubmit={submit(() => change(() => answerTimeAsk(ask.id, { yes: false, message: message.trim() || null })))}>
        <label htmlFor="message">Tell {child.name} why, if you like</label>
        <input id="message" maxLength={200} value={message} onChange={(event) => setMessage(event.target.value)} />
        <button className="primary" disabled={busy}><NoIcon />Tell {child.name} no</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}
