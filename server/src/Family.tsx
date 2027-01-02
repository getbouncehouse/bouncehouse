// An adult's phone: what a QR code or a link brought them to do, and then
// their family.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { encode } from 'uqr';
import {
  acceptInvitation, addChild, answerRequest, approveOpening, claimPairing, getFamily, getInvitation, getOpening, getPairing,
  invite, removeAdult, removeChild, removeComputer, rename, setCard, setKidSafe, setTimeZone, ShownError, type Family, type Pairing,
} from './api.ts';
import { endErrand, type Errand } from './errand.ts';
import { ChildHistory } from './History.tsx';
import { LimitsPage, RefuseTime, TimeAskCard } from './Limits.tsx';
import { AskCard, AskPage, BlockedPage, modeName, ModePage, RulesPage, type FormProps } from './Rules.tsx';
import { timeOf, zoneAt, type Zone } from '../worker/family-time.ts';

type Act = (label: string, action: () => Promise<unknown>) => Promise<void>;
interface Shared {
  act: Act;
  busy: boolean;
}

export function FamilyPages({ errand, onErrandDone, ...shared }: Shared & { errand: Errand | null; onErrandDone: () => void }) {
  if (errand?.kind === 'join') return <JoinComputer code={errand.code} done={onErrandDone} {...shared} />;
  if (errand?.kind === 'invitation') return <Invitation code={errand.code} done={onErrandDone} {...shared} />;
  if (errand?.kind === 'open') return <OpenProfile code={errand.code} done={onErrandDone} {...shared} />;
  return <YourFamily {...shared} />;
}

/** One thing said or asked. */
function Page({ title, children, yes, no = 'Cancel', danger, busy, onYes, onNo }: {
  title: string; children: ReactNode; yes?: string; no?: string; danger?: boolean; busy?: boolean; onYes?: () => void; onNo?: () => void;
}) {
  return (
    <>
      <h1>{title}</h1>
      <p>{children}</p>
      <div className="actions">
        {yes && <button className={danger ? 'secondary danger' : 'primary'} disabled={busy} onClick={onYes}>{yes}</button>}
        {onNo && <button className="secondary" disabled={busy} onClick={onNo}>{no}</button>}
      </div>
    </>
  );
}

/** Loads once, and shows what the server says when it can't. `poll` loads it again, and only the server's own no ends that. */
function useLoaded<T>(load: () => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [failed, setFailed] = useState('');
  // Each page is made for one code, so what it loads never changes.
  const get = useCallback(async (isPoll: boolean) => {
    try {
      setValue(await load());
      setFailed('');
    } catch (error) {
      if (isPoll && !(error instanceof ShownError && error.isAnswer)) return;
      setFailed(error instanceof ShownError ? error.message : 'That did not work. Try again.');
    }
  }, []);
  const reload = useCallback(() => get(false), [get]);
  const poll = useCallback(() => get(true), [get]);
  useEffect(() => void reload(), [reload]);
  return { value, failed, reload, poll, setValue };
}
const Loading = () => <p role="status">Loading…</p>;

/** Once it is over, loading the page again shows the family. */
const useEnded = (over: boolean) => useEffect(() => void (over && endErrand()), [over]);

interface ErrandProps extends Shared {
  code: string;
  done: () => void;
}

function JoinComputer({ code, done, act, busy }: ErrandProps) {
  const { value: pairing, failed, poll, setValue } = useLoaded<Pairing>(() => getPairing(code));
  useEnded(!!failed || pairing?.state === 'joined');
  const watching = pairing?.state === 'claimed' || pairing?.state === 'verified';
  useEffect(() => {
    if (!watching || failed) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && void poll(), 2000);
    return () => clearInterval(timer);
  }, [watching, failed, poll]);
  if (failed) return <Page title="Not added" no="Your family" onNo={done}>{failed}</Page>;
  if (!pairing) return <Loading />;
  const { computer, digits } = pairing;
  if (pairing.state === 'joined') return <Page title={`${computer} is in your family`} yes="Your family" onYes={done}>Everyone can play on it.</Page>;
  if (pairing.state === 'verified') return <Page title="That’s the number">Finish on {computer}.</Page>;
  if (digits)
    return (
      <>
        <h1>Type this on {computer}</h1>
        <p className="two-digits">{digits}</p>
        <p>No computer in front of you asking for it? Someone else sent you here. Close this page.</p>
      </>
    );
  return (
    <Page title="Add this computer to your family?" yes="Add it" busy={busy} onNo={done} onYes={() => void act('claim', async () => setValue(await claimPairing(code)))}>
      {computer}
    </Page>
  );
}

function Invitation({ code, done, act, busy }: ErrandProps) {
  const { value, failed } = useLoaded(() => getInvitation(code));
  useEnded(!!failed);
  if (failed) return <Page title="Nothing to join" no="Your family" onNo={done}>{failed}</Page>;
  if (!value) return <Loading />;
  return (
    <Page title={`Join ${value.by}’s family?`} yes="Join" no="Not now" busy={busy} onNo={done} onYes={() => void act('accept', async () => (await acceptInvitation(code), done()))}>
      You’ll join as <strong className="address">{value.email}</strong>{value.makesAdmin && ', an admin'}. You’ll see the family’s children and computers, and help look after them.
    </Page>
  );
}

function OpenProfile({ code, done, act, busy }: ErrandProps) {
  const { value, failed } = useLoaded(() => getOpening(code));
  const [opened, setOpened] = useState(false);
  useEnded(!!failed || opened);
  if (failed) return <Page title="Not opened" no="Your family" onNo={done}>{failed}</Page>;
  if (!value) return <Loading />;
  if (opened) return <Page title="It’s open" no="Your family" onNo={done}>On {value.computer}, until someone else plays there.</Page>;
  return (
    <Page title="Open your profile?" yes="Open it" busy={busy} onNo={done} onYes={() => void act('open', async () => (await approveOpening(code), setOpened(true)))}>
      On {value.computer}.
    </Page>
  );
}

type View = { on: 'child' | 'history' | 'mode' | 'blocked' | 'time' | 'ask' | 'time-ask' | 'adult' | 'computer'; id: number } | { on: 'invite' | 'add' | 'zone' | 'rules' | 'limits' } | null;

function YourFamily(shared: Shared) {
  const { act, busy } = shared;
  const { value: family, failed, reload } = useLoaded(getFamily);
  const [view, setView] = useState<View>(null);
  const back = () => setView(null);
  /** Does it, then shows the family as it now is. */
  const change = (action: () => Promise<unknown>, after: () => void = back) =>
    void act('family', async () => {
      try {
        await action();
        after();
      } finally {
        await reload();
      }
    });

  if (failed) return <Page title="Your family" no="Try again" onNo={() => void reload()}>{failed}</Page>;
  if (family === undefined) return <Loading />;
  if (family === null)
    return (
      <>
        <h1>No family yet</h1>
        <p>In Bounce House on your computer, press “Set up family”, then scan the QR code it shows.</p>
      </>
    );
  const forms = { busy, change, back };
  if (view?.on === 'invite') return <InviteForm {...forms} />;
  if (view?.on === 'add') return <NameForm {...forms} title="Add a child" button="Add" save={addChild} />;
  if (view?.on === 'child') {
    const child = family.children.find((one) => one.id === view.id);
    if (child) return <ChildPage key={child.id} {...forms} child={child} isAdmin={family.isAdmin} onSee={(on) => setView({ on, id: child.id })} />;
  }
  if (view?.on === 'history') {
    const child = family.children.find((one) => one.id === view.id);
    if (child) return <ChildHistory key={child.id} child={child} zones={family.timeZones} back={() => setView({ on: 'child', id: child.id })} />;
  }
  if (view?.on === 'mode' || view?.on === 'blocked' || view?.on === 'time') {
    const child = family.children.find((one) => one.id === view.id);
    const toChild = { ...forms, back: () => setView({ on: 'child', id: view.id }) };
    if (child && view.on === 'time') return <LimitsPage key={child.id} {...toChild} child={child} zones={family.timeZones} />;
    if (child && view.on === 'mode') return <ModePage key={child.id} {...toChild} child={child} zones={family.timeZones} />;
    if (child) return <BlockedPage key={child.id} {...toChild} child={child} zones={family.timeZones} children={family.children} />;
  }
  if (view?.on === 'ask') {
    const ask = family.asks.find((one) => one.id === view.id);
    const child = family.children.find((one) => one.id === ask?.childId);
    if (ask && child) return <AskPage key={ask.id} {...forms} ask={ask} child={child} children={family.children} />;
  }
  if (view?.on === 'time-ask') {
    const ask = family.timeAsks.find((one) => one.id === view.id);
    const child = family.children.find((one) => one.id === ask?.childId);
    if (ask && child) return <RefuseTime key={ask.id} {...forms} ask={ask} child={child} />;
  }
  if (view?.on === 'limits') return <LimitsPage {...forms} child={null} zones={family.timeZones} />;
  if (view?.on === 'rules') return <RulesPage {...forms} children={family.children} />;
  if (view?.on === 'zone') return <ZoneForm {...forms} zones={family.timeZones} />;
  if (view?.on === 'adult') {
    const adult = family.adults.find((one) => one.id === view.id);
    if (adult) return <AdultPage key={adult.id} {...forms} adult={adult} isAdmin={family.isAdmin} />;
  }
  if (view?.on === 'computer') {
    const computer = family.computers.find((one) => one.id === view.id);
    if (computer)
      return (
        <Page danger title={`Remove ${computer.name}?`} yes="Remove it" busy={busy} onNo={back} onYes={() => change(() => removeComputer(computer.id))}>
          Everyone’s profiles, saves and sign-ins are erased from it the next time it is online.
        </Page>
      );
  }
  return (
    <>
      <h1>Your family</h1>
      {family.timeAsks.map((ask) => {
        const child = family.children.find((one) => one.id === ask.childId);
        return child && <TimeAskCard key={ask.id} {...forms} ask={ask} child={child} zones={family.timeZones} refuse={() => setView({ on: 'time-ask', id: ask.id })} />;
      })}
      {family.asks.map((ask) => {
        const child = family.children.find((one) => one.id === ask.childId);
        return child && <AskCard key={ask.id} {...forms} ask={ask} child={child} children={family.children} more={() => setView({ on: 'ask', id: ask.id })} />;
      })}
      {family.requests.map(({ id, name, email, computer }) => (
        <section key={id} className="asked" aria-label={`A profile for ${name}?`}>
          <strong>A profile for {name}?</strong>
          <p>{email ? `An adult, ${email}` : 'A child'}. Asked on {computer}.</p>
          <div className="actions">
            <button className="primary" disabled={busy} onClick={() => change(() => answerRequest(id, true))}>{email ? 'Send invitation' : `Add ${name}`}</button>
            <button className="secondary" disabled={busy} onClick={() => change(() => answerRequest(id, false))}>{email ? `Don’t invite ${name}` : `Don’t add ${name}`}</button>
          </div>
        </section>
      ))}
      <section className="group" aria-label="Adults">
        <h2>Adults</h2>
        <ul className="rows">
          {family.adults.map((one) => (
            <Row key={one.id} person={one} says={[one.you && 'You', one.isAdmin && 'Admin', 'Opens with their phone']} onPress={() => setView({ on: 'adult', id: one.id })} />
          ))}
          {family.invitations.map(({ name, email }) => (
            <li key={email}>
              <span className="row"><span>{name}<small>Invited at {email}</small></span></span>
            </li>
          ))}
        </ul>
        {family.isAdmin && <button className="link" onClick={() => setView({ on: 'invite' })}>Invite an adult</button>}
      </section>
      <section className="group" aria-label="Children">
        <h2>Children</h2>
        <ul className="rows">
          {family.children.map((one) => (
            <Row key={one.id} person={one} says={[modeName(one), one.cardCode ? 'Shows a card' : 'Clicks their name', one.extraUntilMs !== null && `More time until ${timeOf(family.timeZones, one.extraUntilMs)}`]} onPress={() => setView({ on: 'child', id: one.id })} />
          ))}
        </ul>
        <button className="link" onClick={() => setView({ on: 'rules' })}>Activities and blocks</button>
        <button className="link" onClick={() => setView({ on: 'limits' })}>Time limits and bedtime</button>
        {family.isAdmin && <button className="link" onClick={() => setView({ on: 'add' })}>Add a child</button>}
      </section>
      <section className="group" aria-label="Computers">
        <h2>Computers</h2>
        <ul className="rows">
          {family.computers.map((one) => (
            <li key={one.id}>
              <button className="row" onClick={() => setView({ on: 'computer', id: one.id })}>
                <span>{one.name}<small>{seen(one.seenMs)}</small></span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="group" aria-label="Time zone">
        <h2>Time zone</h2>
        <ul className="rows">
          <li><button className="row" onClick={() => setView({ on: 'zone' })}><span>{zoneName(zoneAt(family.timeZones, Date.now()))}</span></button></li>
        </ul>
      </section>
    </>
  );
}

const zoneName = (zone: string) => zone.replaceAll('_', ' ');

function ZoneForm({ zones, busy, change, back }: FormProps & { zones: Zone[] }) {
  const now = zoneAt(zones, Date.now());
  const [name, setName] = useState(now);
  return (
    <>
      <h1>Time zone</h1>
      <p>When your family’s day begins and ends, on every computer. A change moves the days and hours of past history too.</p>
      <form onSubmit={submit(() => change(() => setTimeZone(name)))}>
        <label htmlFor="zone">Time zone</label>
        <select id="zone" value={name} onChange={(event) => setName(event.target.value)}>
          {[...new Set([now, ...Intl.supportedValuesOf('timeZone')])].sort().map((one) => <option key={one} value={one}>{zoneName(one)}</option>)}
        </select>
        <button className="primary" disabled={busy}>Save</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

/** The server keeps only the hour. */
function seen(ms: number) {
  const hours = Math.floor((Date.now() - ms) / 3_600_000);
  if (hours < 2) return 'Online in the last hour or so';
  if (hours < 24) return `Last online ${hours} hours ago`;
  return `Last online ${new Date(ms).toLocaleDateString()}`;
}

type Look = { name: string; avatar: string; color: number };
const colorOf = ({ color }: Look) => `#${color.toString(16).padStart(6, '0')}`;

const Row = ({ person, says, onPress }: { person: Look; says: (string | false)[]; onPress: () => void }) => (
  <li>
    <button className="row" onClick={onPress}>
      <span className="face" style={{ borderColor: colorOf(person) }} aria-hidden="true">{person.avatar}</span>
      <span>{person.name}<small>{says.filter(Boolean).join(' · ')}</small></span>
    </button>
  </li>
);

const submit = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};

function NameForm({ title, button, save, start = '', busy, change, back }: FormProps & { title: string; button: string; start?: string; save: (name: string) => Promise<unknown> }) {
  const [name, setName] = useState(start);
  return (
    <>
      <h1>{title}</h1>
      <form onSubmit={submit(() => change(() => save(name)))}>
        <label htmlFor="name">Name</label>
        <input id="name" required maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
        <button className="primary" disabled={busy}>{button}</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

function InviteForm({ busy, change, back }: FormProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [makesAdmin, setMakesAdmin] = useState(false);
  return (
    <>
      <h1>Invite an adult</h1>
      <p>We’ll email them a link. It works once, for 7 days.</p>
      <form onSubmit={submit(() => change(() => invite(name, email, makesAdmin)))}>
        <label htmlFor="name">Name</label>
        <input id="name" required maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
        <label htmlFor="email">Email</label>
        <input id="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        <label className="choice">
          <input type="checkbox" checked={makesAdmin} onChange={(event) => setMakesAdmin(event.target.checked)} />
          Admin
          <small>Can add and delete accounts.</small>
        </label>
        <button className="primary" disabled={busy}>Send invitation</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

function AdultPage({ adult, isAdmin, ...forms }: FormProps & { adult: Family['adults'][number]; isAdmin: boolean }) {
  const [removing, setRemoving] = useState(false);
  if (removing)
    return (
      <Page danger title={`Remove ${adult.name}?`} yes={`Remove ${adult.name}`} busy={forms.busy} onNo={() => setRemoving(false)} onYes={() => forms.change(() => removeAdult(adult.id))}>
        {adult.name} leaves the family. Their profile, saves and sign-ins are deleted from every computer. This can’t be undone.
      </Page>
    );
  return (
    <>
      <NameForm {...forms} title={adult.name} button="Save name" start={adult.name} save={(name) => rename(adult.id, name)} />
      <form>
        <label className="choice">
          <input type="checkbox" checked={adult.kidSafe} disabled={forms.busy} onChange={(event) => forms.change(() => setKidSafe(adult.id, event.target.checked), () => {})} />
          Kid safe
          <small>Blocks adult websites and searches in this profile.</small>
        </label>
      </form>
      {isAdmin && !adult.you && (
        <div className="actions">
          <button className="secondary danger" disabled={forms.busy} onClick={() => setRemoving(true)}>Remove {adult.name}</button>
        </div>
      )}
    </>
  );
}

function ChildPage({ child, isAdmin, onSee, busy, change, back }: FormProps & { child: Family['children'][number]; isAdmin: boolean; onSee: (on: 'history' | 'mode' | 'blocked' | 'time') => void }) {
  const [removing, setRemoving] = useState(false);
  const [dropping, setDropping] = useState(false);
  const stay = () => {};
  if (removing)
    return (
      <Page danger title={`Remove ${child.name}?`} yes={`Remove ${child.name}`} busy={busy} onNo={() => setRemoving(false)} onYes={() => change(() => removeChild(child.id))}>
        {child.name}’s profile, saves, sign-ins and history are deleted from every computer. This can’t be undone.
      </Page>
    );
  if (dropping)
    return (
      <Page title={`Let ${child.name} click their name?`} yes="Click their name" busy={busy} onNo={() => setDropping(false)} onYes={() => change(() => setCard(child.id, false), () => setDropping(false))}>
        Brothers and sisters can click it too, and then see {child.name}’s history.
      </Page>
    );
  return (
    <>
      <NameForm title={child.name} button="Save name" start={child.name} save={(name) => rename(child.id, name)} busy={busy} change={change} back={back} />
      <div className="actions">
        <button className="secondary" onClick={() => onSee('mode')}>{modeName(child)}: what {child.name} may open</button>
        <button className="secondary" onClick={() => onSee('time')}>{child.name}’s time limits and bedtime</button>
        <button className="secondary" onClick={() => onSee('history')}>See {child.name}’s history</button>
        <button className="secondary" onClick={() => onSee('blocked')}>See what {child.name} couldn’t open</button>
      </div>
      {child.cardCode ? (
        <>
          <Card child={child} code={child.cardCode} />
          <div className="actions">
            <button className="primary" onClick={() => print()}>Print the card</button>
            <button className="secondary" disabled={busy} onClick={() => change(() => setCard(child.id, true), stay)}>Make a new card</button>
            <button className="secondary" disabled={busy} onClick={() => setDropping(true)}>Click their name instead</button>
          </div>
          <p>A new card stops the old one on each computer once it is online.</p>
        </>
      ) : (
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={() => change(() => setCard(child.id, true), stay)}>Start playing with a card</button>
          <p>Now {child.name} clicks their name. Brothers and sisters can click it too, and then see {child.name}’s history.</p>
        </div>
      )}
      {isAdmin && (
        <div className="actions">
          <button className="secondary danger" disabled={busy} onClick={() => setRemoving(true)}>Remove {child.name}</button>
        </div>
      )}
    </>
  );
}

function Card({ child, code }: { child: Look; code: string }) {
  const { data, size } = encode(`bouncehouse:card:${code}`, { border: 2 });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <div className="card" style={{ borderColor: colorOf(child) }}>
      <span aria-hidden="true">{child.avatar}</span>
      <svg role="img" aria-label="QR code" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"><path d={path} fill="currentColor" /></svg>
      <strong>{child.name}</strong>
    </div>
  );
}
