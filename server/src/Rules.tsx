// An adult's phone: what the children may open. Their mode, the family's
// activities and blocks, what was blocked, and a child who asks for more.
// Contract: docs/specs/family-data.md -> "Playroom and Adventure".
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { addDays, dateAt, recentDay, timeOf, type Zone } from '../worker/family-time.ts';
import { addressOf, placeOf, placesFor, typedPlaceOf, type PlaceChoice } from '../worker/place.ts';
import {
  answerAsk, getBlocked, getFavorites, getRules, getSites, messageOf, MODE, REASON, removeActivity, removeBlock, saveActivity, saveBlock, setMode, startPlayroom,
  type Activity, type Ask, type Blocked, type BlockedKey, type Family, type NewActivity, type Rules,
} from './api.ts';

type Child = Family['children'][number];
export interface FormProps {
  busy: boolean;
  change: (action: () => Promise<unknown>, after?: () => void) => void;
  back: () => void;
}
export const submit = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};
/** A place as it reads best: `caf%C3%A9` is `café`. */
function shown(place: string) {
  try {
    return decodeURI(place);
  } catch {
    return place;
  }
}
const names = (children: Child[], whose: number[] | null) =>
  whose === null ? 'Every child' : children.filter(({ id }) => whose.includes(id)).map(({ name }) => name).join(', ') || 'Nobody';
const MODES = { [MODE.playroom]: 'Playroom', [MODE.adventure]: 'Adventure' };

/** Loads when it opens, and again after each change. */
export function useLoad<T>(load: () => Promise<T>, again: unknown[] = []) {
  const [value, setValue] = useState<T>();
  const [failed, setFailed] = useState('');
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let isOver = false;
    setFailed('');
    load().then((value) => !isOver && setValue(value), (error: unknown) => !isOver && setFailed(messageOf(error)));
    return () => void (isOver = true);
  }, [tries, ...again]);
  return { value, failed, reload: () => setTries((tries) => tries + 1) };
}
export const Waiting = ({ failed, reload }: { failed: string; reload: () => void }) =>
  failed ? (
    <>
      <p className="error" role="alert">{failed}</p>
      <div className="actions"><button className="secondary" onClick={reload}>Try again</button></div>
    </>
  ) : <p role="status">Loading…</p>;

// --- A child asks -------------------------------------------------------------

type Yes = Extract<Parameters<typeof answerAsk>[1], { yes: true }>;
const YES: Yes = { yes: true, alone: false, place: null, also: [], everyone: false, join: false };

/**
 * Whether a yes may open only the page and leave the blocks. Of a sign-in page
 * only the host is kept, so a block on a path there is narrower than anything
 * that could be added.
 */
const canBeAlone = ({ url, blocks }: Ask) =>
  blocks.length > 0 && (/[/?]/.test(placeOf(url)!) || blocks.every(({ place }) => !/[/?]/.test(place)));

/** Whose the blocks an ask met are. */
const blockedFor = ({ blocks }: Ask, child: Child, children: Child[]) =>
  blocks.some(({ personId }) => personId === null) && children.length > 1 ? 'every child' : child.name;
/** Says what goes when an ask's blocks do. */
const allowAll = (ask: Ask, child: Child, children: Child[]) =>
  `Allow all of ${ask.blocks.length === 1 ? shown(ask.blocks[0]!.place) : 'these pages'} for ${blockedFor(ask, child, children)}`;
/**
 * No block it met is left, so it may open already. Or it may not: an ask names
 * no block made after it, and only a computer knows what covers a page.
 */
const mayOpen = ({ blocks }: Ask, child: Child) => !blocks.length && child.mode === MODE.adventure;

/** What a no does. */
const refusal = (ask: Ask, child: Child) => (mayOpen(ask, child) ? `Tell ${child.name} no` : 'Keep it blocked');

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="8.5" /><path d={d} /></svg>
);
/** Only on what allows a page, never on a step toward it. */
export const YesIcon = () => <Icon d="m8 12.3 2.8 2.7L16 9.5" />;
export const NoIcon = () => <Icon d="m6 6 12 12" />;

/** The yeses that need no more than a press. Each is only for the child, unless its label says otherwise. */
function quickYeses(ask: Ask, child: Child, children: Child[]): [label: string, answer: Yes][] {
  const isPlayroom = child.mode === MODE.playroom;
  if (!ask.blocks.length) {
    // So that it opens past a block made since, too.
    if (!isPlayroom) return [['Allow this page', { ...YES, alone: true }]];
    const choices = placesFor(ask.url, ask.site);
    return [...new Set([choices[0]!, choices.at(-1)!])].map(({ what, place }) => [what === 'page' ? 'Allow this page' : `Allow all of ${shown(place)}`, { ...YES, place }]);
  }
  return [
    ...(canBeAlone(ask) ? [['Allow this page', { ...YES, alone: true }] as [string, Yes]] : []),
    // With more than one, an adult sees them all before they go.
    ...(ask.blocks.length === 1 && !isPlayroom
      ? [[allowAll(ask, child, children), YES] as [string, Yes]]
      : []),
  ];
}

/** One a child waits to hear about, on the family's page, with the usual answers. */
export const AskCard = ({ ask, child, children, busy, change, more }: Omit<FormProps, 'back'> & { ask: Ask; child: Child; children: Child[]; more: () => void }) => (
  <section className="asked" aria-label={`${child.name} asks for a page`}>
    <strong>{child.name} asks to open {ask.site}</strong>
    <p><a className="address" href={ask.url} target="_blank" rel="noreferrer noopener">{ask.url}</a></p>
    {mayOpen(ask, child) && <p>What blocked it when {child.name} asked is gone, so it may open already.</p>}
    <div className="actions">
      {quickYeses(ask, child, children).map(([label, answer]) => (
        <button key={label} className="primary" disabled={busy} onClick={() => change(() => answerAsk(ask.id, answer))}><YesIcon />{label}</button>
      ))}
      <button className="secondary" disabled={busy} onClick={() => change(() => answerAsk(ask.id, { yes: false, message: null }))}><NoIcon />{refusal(ask, child)}</button>
    </div>
    <button className="link" onClick={more}>More choices</button>
  </section>
);

const WHAT: Record<PlaceChoice['what'], string> = { page: 'This page', path: 'Everything under', host: 'All of', site: 'All of' };

export function AskPage({ ask, child, children, busy, change, back }: FormProps & { ask: Ask; child: Child; children: Child[] }) {
  const isPlayroom = child.mode === MODE.playroom;
  const choices = placesFor(ask.url, ask.site);
  const { blocks } = ask;
  const [step, setStep] = useState<'answer' | 'unblock' | 'keep'>('answer');
  const [place, setPlace] = useState(choices.at(-1)!.place);
  const [also, setAlso] = useState<string[]>([]);
  const [everyone, setEveryone] = useState(false);
  const [join, setJoin] = useState(false);
  const [message, setMessage] = useState('');
  const answer = (given: Parameters<typeof answerAsk>[1]) => change(() => answerAsk(ask.id, given));

  if (step === 'keep')
    return (
      <>
        <h1>{refusal(ask, child)}</h1>
        <form onSubmit={submit(() => answer({ yes: false, message: message.trim() || null }))}>
          <label htmlFor="message">Tell {child.name} why, if you like</label>
          <input id="message" maxLength={200} value={message} onChange={(event) => setMessage(event.target.value)} />
          <button className="primary" disabled={busy}><NoIcon />{refusal(ask, child)}</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setStep('answer')}>Back</button>
        </form>
      </>
    );
  const page = (
    <>
      <h1>{child.name} asks to open a page</h1>
      <p><a className="address" href={ask.url} target="_blank" rel="noreferrer noopener">{ask.url}</a></p>
    </>
  );
  const sites = isPlayroom && ask.lately.length > 0 && (
    <fieldset>
      <legend>Blocked around the same time</legend>
      {ask.lately.map((host) => (
        <label key={host} className="choice">
          <input type="checkbox" checked={also.includes(host)} onChange={(event) => setAlso(event.target.checked ? [...also, host] : also.filter((one) => one !== host))} />
          Allow all of {shown(host)} too
        </label>
      ))}
      <p>A site may need another one, such as to sign in.</p>
    </fieldset>
  );
  const keep = <button type="button" className="secondary" disabled={busy} onClick={() => setStep('keep')}><NoIcon />{refusal(ask, child)} and say why</button>;

  if (blocks.length > 0 && step === 'answer') {
    return (
      <>
        {page}
        <form onSubmit={submit(() => undefined)}>
          <fieldset>
            <legend>You blocked</legend>
            <ul>{blocks.map(({ place, personId }) => <li key={`${place} ${personId}`}>{shown(place)}, for {personId === null ? 'every child' : child.name}</li>)}</ul>
          </fieldset>
          {sites}
          {canBeAlone(ask) && (
            <button type="button" className="primary" disabled={busy} onClick={() => answer({ ...YES, alone: true, also })}><YesIcon />Allow only this page, only for {child.name}</button>
          )}
          {isPlayroom ? (
            // Without a block, Playroom still opens only what an activity names.
            <button type="button" className="primary" disabled={busy} onClick={() => setStep('unblock')}>Choose what to allow</button>
          ) : (
            <button type="button" className="primary" disabled={busy} onClick={() => answer(YES)}><YesIcon />{allowAll(ask, child, children)}</button>
          )}
          {keep}
          <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
        </form>
      </>
    );
  }
  const joins = join && ask.activity !== null;
  const picked = choices.find((choice) => choice.place === place)!;
  const what = !isPlayroom || picked.what === 'page' ? 'this page' : `${WHAT[picked.what].toLowerCase()} ${shown(place)}`;
  return (
    <>
      {page}
      <form onSubmit={submit(() => answer(isPlayroom ? { ...YES, place, also, everyone: !joins && everyone, join: joins } : { ...YES, alone: true }))}>
        {isPlayroom && (
          <fieldset>
            <legend>Allow</legend>
            {choices.map((choice) => (
              <label key={choice.place} className="choice">
                <input type="radio" name="place" checked={place === choice.place} onChange={() => setPlace(choice.place)} />
                {WHAT[choice.what]}{choice.what === 'page' ? '' : ` ${shown(choice.place)}`}
                {choice.what === 'page' && <small>{shown(choice.place)}</small>}
              </label>
            ))}
          </fieldset>
        )}
        {sites}
        {isPlayroom && ask.activity && (
          <fieldset>
            <legend>Put it in</legend>
            <label className="choice">
              <input type="radio" name="into" checked={!join} onChange={() => setJoin(false)} />
              An activity of its own
              <small>Called {ask.site}.</small>
            </label>
            <label className="choice">
              <input type="radio" name="into" checked={join} onChange={() => setJoin(true)} />
              {ask.activity.name}, where {child.name} was
              <small>{ask.activity.isOwn ? `Only ${child.name} has it.` : 'For everyone who has it.'}</small>
            </label>
          </fieldset>
        )}
        {isPlayroom && !joins && children.length > 1 && (
          <label className="choice">
            <input type="checkbox" checked={everyone} onChange={(event) => setEveryone(event.target.checked)} />
            For every child
          </label>
        )}
        <button className="primary" disabled={busy}>
          <YesIcon />
          {blocks.length ? `Remove the block${blocks.length === 1 ? '' : 's'} for ${blockedFor(ask, child, children)} and allow ${what}` : `Allow ${what}`}
        </button>
        {!blocks.length && keep}
        <button type="button" className="secondary" disabled={busy} onClick={() => (blocks.length ? setStep('answer') : back())}>Back</button>
      </form>
    </>
  );
}

// --- Activities and blocks -----------------------------------------------------

export function RulesPage({ children, busy, change, back }: FormProps & { children: Child[] }) {
  const { value: rules, failed, reload } = useLoad(getRules);
  const [view, setView] = useState<{ on: 'activity' | 'block'; id: number | null } | null>(null);
  const forms = { busy, back: () => setView(null), change: (action: () => Promise<unknown>) => change(action, () => (setView(null), reload())) };
  if (!rules || failed) return <><h1>What they may open</h1><Waiting failed={failed} reload={reload} /><Back back={back} /></>;
  if (view?.on === 'activity') return <ActivityForm {...forms} children={children} activity={rules.activities.find(({ id }) => id === view.id)} />;
  if (view?.on === 'block') return <BlockForm {...forms} children={children} rules={rules} id={view.id} />;
  return (
    <>
      <h1>What they may open</h1>
      <p>In Playroom a child opens only their activities. In Adventure they open anything you haven’t blocked.</p>
      <section className="group" aria-label="Activities">
        <h2>Activities</h2>
        <ul className="rows">
          {rules.activities.map(({ id, name, children: whose, isCandy }) => (
            <li key={id}><button className="row" onClick={() => setView({ on: 'activity', id })}><span>{name}<small>{names(children, whose)}{!isCandy && ' · Veggies'}</small></span></button></li>
          ))}
        </ul>
        <button className="link" onClick={() => setView({ on: 'activity', id: null })}>Make an activity</button>
      </section>
      <section className="group" aria-label="Blocked">
        <h2>Blocked</h2>
        <ul className="rows">
          {rules.blocks.map(({ id, place, personId, message }) => (
            <li key={id}>
              <button className="row" onClick={() => setView({ on: 'block', id })}>
                <span><span className="address">{shown(place)}</span><small>{names(children, personId === null ? null : [personId])}{message && ` · “${message}”`}</small></span>
              </button>
            </li>
          ))}
        </ul>
        <button className="link" onClick={() => setView({ on: 'block', id: null })}>Block a site or a page</button>
      </section>
      <Back back={back} />
    </>
  );
}

export const Back = ({ back }: { back: () => void }) => <div className="actions"><button className="secondary" onClick={back}>Back</button></div>;

/** `start`: what a new one begins with. */
export function ActivityForm({ activity, start, children, busy, change, back }: FormProps & { activity?: Activity; start?: NewActivity; children: Child[] }) {
  const begun = activity ?? start;
  const [name, setName] = useState(begun?.name ?? '');
  const [startUrl, setStartUrl] = useState(begun?.startUrl ?? '');
  const [places, setPlaces] = useState(begun?.places.map(shown).join('\n') ?? '');
  const [whose, setWhose] = useState<number[] | null>(begun ? begun.children : null);
  const [isCandy, setIsCandy] = useState(begun?.isCandy ?? true);
  const [wrong, setWrong] = useState('');
  const save = () => {
    // What it already had stands, though a child's page may be on a host an adult couldn't type.
    const begins = begun && startUrl === begun.startUrl ? new URL(startUrl) : addressOf(startUrl);
    if (!begins) return setWrong(`${startUrl} isn’t an address.`);
    const lines = places.split('\n').map((line) => line.trim()).filter(Boolean);
    const had = (line: string) => begun?.places.includes(placeOf(line) ?? '');
    const bad = lines.find((line) => !had(line) && !typedPlaceOf(line));
    if (bad) return setWrong(`${bad} isn’t an address.`);
    setWrong('');
    // With none written, the whole of where it begins.
    const saved = { name, startUrl: begins.href, places: lines.length ? lines : [begins.host], isCandy, children: whose };
    change(() => saveActivity(activity?.id ?? null, saved));
  };
  return (
    <>
      <h1>{activity ? activity.name : 'Make an activity'}</h1>
      <form onSubmit={submit(save)}>
        <label htmlFor="name">Name</label>
        <input id="name" required maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
        <label htmlFor="start">Opens</label>
        <input id="start" required inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="scratch.mit.edu" value={startUrl} onChange={(event) => setStartUrl(event.target.value)} />
        <label htmlFor="places">Everything it may open, one on each line</label>
        <textarea id="places" rows={4} autoCapitalize="none" autoCorrect="off" placeholder={addressOf(startUrl)?.host ?? 'scratch.mit.edu'} value={places} onChange={(event) => setPlaces(event.target.value)} />
        <p>A site, such as poki.com, or a part of one, such as scratch.mit.edu/projects. Left empty, it’s the whole site it opens.</p>
        <Whose children={children} whose={whose} setWhose={setWhose} />
        <fieldset>
          <legend>Counts as</legend>
          <label className="choice">
            <input type="radio" name="mark" checked={isCandy} onChange={() => setIsCandy(true)} />
            Candy
            <small>Its time counts toward the candy limit too.</small>
          </label>
          <label className="choice">
            <input type="radio" name="mark" checked={!isCandy} onChange={() => setIsCandy(false)} />
            Veggies
            <small>Open after the candy is gone.</small>
          </label>
        </fieldset>
        {wrong && <p className="error" role="alert">{wrong}</p>}
        <button className="primary" disabled={busy}>Save</button>
        {activity && <button type="button" className="secondary danger" disabled={busy} onClick={() => change(() => removeActivity(activity.id))}>Delete {activity.name}</button>}
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

function Whose({ children, whose, setWhose }: { children: Child[]; whose: number[] | null; setWhose: (whose: number[] | null) => void }) {
  return (
    <fieldset>
      <legend>Who has it</legend>
      <label className="choice">
        <input type="checkbox" checked={whose === null} onChange={(event) => setWhose(event.target.checked ? null : children.map(({ id }) => id))} />
        Every child
        <small>And any you add later.</small>
      </label>
      {whose !== null && children.map(({ id, name }) => (
        <label key={id} className="choice">
          <input type="checkbox" checked={whose.includes(id)} onChange={(event) => setWhose(event.target.checked ? [...whose, id] : whose.filter((one) => one !== id))} />
          {name}
        </label>
      ))}
    </fieldset>
  );
}

function BlockForm({ rules, id, children, busy, change, back }: FormProps & { rules: Rules; id: number | null; children: Child[] }) {
  const block = rules.blocks.find((one) => one.id === id);
  const [place, setPlace] = useState('');
  const [personId, setPersonId] = useState<number | null>(null);
  const [message, setMessage] = useState(block?.message ?? '');
  const [wrong, setWrong] = useState('');
  const save = () => {
    if (!block && !typedPlaceOf(place)) return setWrong(`${place} isn’t an address.`);
    const saved = { place: block?.place ?? place, personId: block ? block.personId : personId, message: message.trim() || null };
    change(() => saveBlock(saved));
  };
  return (
    <>
      <h1 className="address">{block ? shown(block.place) : 'Block a site or a page'}</h1>
      {block && <p>Blocked for {block.personId === null ? 'every child' : names(children, [block.personId])}.</p>}
      <form onSubmit={submit(save)}>
        {!block && (
          <>
            <label htmlFor="place">Address</label>
            <input id="place" required inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="roblox.com" value={place} onChange={(event) => setPlace(event.target.value)} />
            <label htmlFor="who">For</label>
            <select id="who" value={personId ?? ''} onChange={(event) => setPersonId(event.target.value ? Number(event.target.value) : null)}>
              <option value="">Every child</option>
              {children.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </>
        )}
        <label htmlFor="message">What they’ll read, if you like</label>
        <input id="message" maxLength={200} value={message} onChange={(event) => setMessage(event.target.value)} />
        {wrong && <p className="error" role="alert">{wrong}</p>}
        <button className="primary" disabled={busy}>{block ? 'Save' : 'Block it'}</button>
        {block && <button type="button" className="secondary" disabled={busy} onClick={() => change(() => removeBlock(block.id))}>Stop blocking it</button>}
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

// --- A child's mode --------------------------------------------------------------

export function ModePage({ child, zones, busy, change, back }: FormProps & { child: Child; zones: Zone[] }) {
  const [mode, pick] = useState(child.mode);
  const [offering, setOffering] = useState(false);
  if (offering) return <PlayroomOffer child={child} zones={zones} busy={busy} change={change} back={() => setOffering(false)} />;
  const isMove = mode !== child.mode;
  return (
    <>
      <h1>What {child.name} may open</h1>
      <form onSubmit={submit(() => (isMove && mode === MODE.playroom ? setOffering(true) : isMove ? change(() => setMode(child.id, mode)) : undefined))}>
        <label className="choice">
          <input type="radio" name="mode" checked={mode === MODE.playroom} onChange={() => pick(MODE.playroom)} />
          Playroom
          <small>Only the activities you give them. They can ask for more.</small>
        </label>
        <label className="choice">
          <input type="radio" name="mode" checked={mode === MODE.adventure} onChange={() => pick(MODE.adventure)} />
          Adventure
          <small>Anything except what you block.</small>
        </label>
        <p>Kid safe stays on in both.</p>
        {isMove && <button className="primary" disabled={busy}>{mode === MODE.playroom ? `Choose ${child.name}’s activities` : 'Switch to Adventure'}</button>}
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}
export const modeName = (child: Child) => MODES[child.mode];

/** The sites and pages a child has used, each of which the adult may keep as an activity. */
function PlayroomOffer({ child, zones, busy, change, back }: FormProps & { child: Child; zones: Zone[] }) {
  const today = dateAt(zones, Date.now());
  const { value: offers, failed, reload } = useLoad(async () => {
    const [rules, favorites, { sites }] = await Promise.all([getRules(), getFavorites(child.id), getSites(child.id, { from: addDays(today, -29), to: today })]);
    const has = new Set(rules.activities.filter(({ children }) => children === null || children.includes(child.id)).flatMap(({ places }) => places));
    const all = [
      ...favorites.map(({ url, title, site }) => ({ name: title ?? site, startUrl: url, place: placesFor(url, site)[0]!.place, says: 'A favorite' })),
      ...sites.slice(0, 10).map(({ domain }) => ({ name: domain, startUrl: `https://${domain}/`, place: domain, says: 'Used in the last 30 days' })),
    ];
    return { rules: has.size, offers: all.filter(({ place }, n) => !has.has(place) && all.findIndex((one) => one.place === place) === n) };
  });
  const [kept, setKept] = useState<string[]>([]);
  if (!offers || failed) return <><h1>{child.name} in Playroom</h1><Waiting failed={failed} reload={reload} /><Back back={back} /></>;
  const activities = offers.offers.filter(({ place }) => kept.includes(place)).map(({ name, startUrl, place }) => ({ name: [...name].slice(0, 40).join(''), startUrl, places: [place], isCandy: true, children: [child.id] }));
  return (
    <>
      <h1>{child.name} in Playroom</h1>
      <p>{offers.offers.length ? `Pick what ${child.name} keeps. Each becomes an activity, and everything else closes.` : `${child.name} hasn’t used anything you could keep.`}</p>
      <form onSubmit={submit(() => change(() => startPlayroom(child.id, activities)))}>
        {offers.offers.map(({ name, place, says }) => (
          <label key={place} className="choice">
            <input type="checkbox" checked={kept.includes(place)} onChange={(event) => setKept(event.target.checked ? [...kept, place] : kept.filter((one) => one !== place))} />
            {name}
            <small>{says}{name !== place && ` · ${shown(place)}`}</small>
          </label>
        ))}
        {!kept.length && !offers.rules && <p>With no activities, {child.name} can’t open anything until you add one.</p>}
        <button className="primary" disabled={busy}>Start Playroom</button>
        <button type="button" className="secondary" disabled={busy} onClick={back}>Back</button>
      </form>
    </>
  );
}

// --- What was blocked --------------------------------------------------------------

export function BlockedPage({ child, zones, children, busy, change, back }: FormProps & { child: Child; zones: Zone[]; children: Child[] }) {
  const [blocked, setBlocked] = useState<Blocked[]>([]);
  const [next, setNext] = useState<BlockedKey | null>(null);
  const [making, setMaking] = useState<Blocked | null>(null);
  const { value: first, failed, reload } = useLoad(() => getBlocked(child.id, null));
  const [moreFailed, setMoreFailed] = useState('');
  useEffect(() => void (first && (setBlocked(first.blocked), setNext(first.before))), [first]);
  const more = () => getBlocked(child.id, next).then((answer) => (setBlocked([...blocked, ...answer.blocked]), setNext(answer.before), setMoreFailed('')), (error: unknown) => setMoreFailed(messageOf(error)));
  if (making)
    return (
      <ActivityForm
        busy={busy} change={(action) => change(action, () => setMaking(null))} back={() => setMaking(null)} children={children}
        start={{ name: making.site, startUrl: making.url!, places: [placeOf(new URL(making.url!).host)!], isCandy: true, children: [child.id] }}
      />
    );
  const today = dateAt(zones, Date.now());
  const list = (label: string, those: Blocked[], says: (one: Blocked) => ReactNode) => those.length > 0 && (
    <section className="group" aria-label={label}>
      <h2>{label}</h2>
      <ul className="rows">
        {those.map((one) => (
          <li key={`${one.blockedMs}.${one.deviceId}.${one.blockedId}`}>
            <span className="row">
              <span>
                <span className="address">{one.url ?? one.site}</span>
                <small>{recentDay(dateAt(zones, one.blockedMs), today)}, {timeOf(zones, one.blockedMs)}{one.times > 1 && ` · ${one.times} times`}{one.activity && ` · in ${one.activity}`}</small>
                {says(one)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <h1>What {child.name} couldn’t open</h1>
      {blocked.length > 0 && <p>These were blocked when {child.name} tried them. {child.name} can see this list too.</p>}
      {!first ? <Waiting failed={failed} reload={reload} /> : !first.blocked.length && (
        <p className="nothing">Nothing here. When your rules or Kid safe stop {child.name} from opening a page, it’s listed here.</p>
      )}
      {list('By your rules', blocked.filter(({ reason }) => reason !== REASON.kidSafe), (one) =>
        one.reason === REASON.block ? <small>You blocked it</small> : <button className="link" onClick={() => setMaking(one)}>Make it an activity</button>)}
      {list('By Kid safe', blocked.filter(({ reason }) => reason === REASON.kidSafe), () => null)}
      {moreFailed && <p className="error" role="alert">{moreFailed}</p>}
      {next && <button className="link" onClick={() => void more()}>Show more</button>}
      <Back back={back} />
    </>
  );
}
