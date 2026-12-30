// What an adult sees on a computer as it joins: people on the left, whose
// names and looks they can change, and the profiles already on it, which move
// between the slots on the right by dragging, or by pressing a profile and then
// a slot. A profile given to a person keeps its saves and sign-ins; the rest
// are deleted.
import { useRef, useState, type FormEvent, type PointerEvent as Press } from 'react';
import type { Chosen, FamilyPerson, HereProfile, Invitee, Made, Whose } from '../api';
import { playedText, savesText, timeText } from './hints';
import { Face } from './screens';

const AVATARS = ['🦊', '🐸', '🐙', '🦉', '🐝', '🐢', '🦄', '🐧', '🐳', '🐻', '🐱', '🐶', '🐼', '🦁', '🐰', '🐲'];
/** The store's own `COLORS`, so that whoever has one of them sees it picked. */
const COLORS = [['Red', '#e2552d'], ['Orange', '#e2a52d'], ['Green', '#2da84f'], ['Teal', '#1fa8a8'], ['Blue', '#2d7be2'], ['Purple', '#a24bd6'], ['Pink', '#d6408c'], ['Brown', '#7a6a58']] as const;
/** The looks children start with, until they are given one or a profile. */
const LOOKS = [['🐢', '#1fa8a8'], ['🦉', '#e2a52d'], ['🐙', '#d6408c'], ['🐝', '#7a6a58'], ['🐳', '#2d7be2'], ['🐸', '#2da84f']] as const;
/** What the server takes for an email address, for the field to check first. */
const ADDRESS = '[^\\s@<>,;"]+@[^\\s@<>,;"]+\\.[^\\s@<>,;"]+';
/** How far a press moves before it is a drag. */
const DRAG_PX = 5;
/** The slot of the profiles that are nobody's. */
const NOBODY = '';

/** Someone a profile can be given to. */
interface Row extends Made {
  /** Tells people apart here: two may share a name. */
  key: string;
  /** Their number in the family. None: they are new to it. */
  id: number | null;
  isChild: boolean;
  /** Whether the adult picked their avatar or color here. */
  picked: boolean;
}

export interface MatchProps {
  /** The adult's own profile. None: this is a new family, and they are named `name`. */
  you: number | null;
  /** Empty: nobody has said yet what the adult is called. */
  name: string;
  isAdmin: boolean;
  people: FamilyPerson[];
  /** The profiles already on this computer, oldest first. */
  profiles: HereProfile[];
  message?: string | null;
  /** Where a story starts: children already added, and whose each profile is. */
  start?: { children: string[]; keep: [profile: number, whose: Whose][] };
  now?: number;
  onFinish?: (chosen: Chosen) => void;
  onCancel?: () => void;
}

const HintText = ({ profile, now }: { profile: HereProfile; now: number }) => (
  <small>
    {playedText(profile.playedMs, now)} · {savesText(profile.saves)}
    {profile.saves === 0 && profile.sites.map(([domain, ms]) => <span key={domain}>{domain}, {timeText(ms)}</span>)}
  </small>
);

const childRow = (name: string, at: number): Row => {
  const [avatar, color] = LOOKS[at % LOOKS.length]!;
  return { key: `new ${at}`, id: null, name, avatar, color, isChild: true, picked: false };
};
const submit = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};

export function MatchProfiles({ you, name, isAdmin, people, profiles, message, start, now = Date.now(), onFinish, onCancel }: MatchProps) {
  const [rows, setRows] = useState<Row[]>(() => [
    ...(you === null ? [{ key: 'you', id: null, name, avatar: '🦊', color: '#e2552d', isChild: false, picked: false }] : []),
    ...people.map((person): Row => ({ ...person, key: `known ${person.id}`, picked: false })),
    ...(start?.children ?? []).map(childRow),
  ]);
  /** Counts children ever added, so that no two get one key. */
  const added = useRef(start?.children.length ?? 0);
  // Whose each profile is, by their key; `NOBODY`'s are to be deleted. A
  // new family's adult starts with the first profile, which was here before them.
  const [owners, setOwners] = useState<Map<number, string>>(() => {
    const key = (whose: Whose) => (whose === 'you' ? (you === null ? 'you' : `known ${you}`) : 'new' in whose ? `new ${whose.new}` : `known ${whose.known}`);
    const keep = start?.keep ?? (you === null && profiles[0] ? [[profiles[0].id, 'you'] as const] : []);
    return new Map([...profiles.map(({ id }) => [id, NOBODY] as const), ...keep.map(([id, whose]) => [id, key(whose)] as const)]);
  });
  const [invitations, setInvitations] = useState<Invitee[]>([]);
  /** The profile that was pressed, and goes where the next press is. */
  const [held, setHeld] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ id: number; x: number; y: number; over: string | null } | null>(null);
  /** Whether the click about to come is only the end of a drag. */
  const dragged = useRef(false);
  /** Whose look is being picked. */
  const [picking, setPicking] = useState<string | null>(null);
  const [child, setChild] = useState('');
  const [inviting, setInviting] = useState(false);
  const [adult, setAdult] = useState<Invitee>({ name: '', email: '', makesAdmin: false });
  const [nameless, setNameless] = useState(false);

  const at = (key: string) => profiles.filter(({ id }) => owners.get(id) === key);
  /** Someone new takes the look of the profile they are given, unless they were given one. */
  const looks = (row: Row): Row => {
    const given = row.id === null && !row.picked ? at(row.key)[0] : undefined;
    return given ? { ...row, avatar: given.avatar, color: given.color } : row;
  };
  const change = (key: string, to: Partial<Row>) => setRows(rows.map((row) => (row.key === key ? { ...row, ...to } : row)));

  function give(id: number, key: string) {
    const next = new Map(owners);
    // A person has one profile, so one already there trades places.
    if (key !== NOBODY) for (const there of at(key)) next.set(there.id, owners.get(id)!);
    next.set(id, key);
    setOwners(next);
    setHeld(null);
  }

  /** Follows a press on a profile, in case it becomes a drag. The webview's own dragging never reaches a page in the app. */
  function press(event: Press, id: number) {
    if (event.button !== 0) return;
    const [x, y] = [event.clientX, event.clientY];
    const ended = new AbortController();
    const { signal } = ended;
    let moving = false;
    const slotAt = (e: PointerEvent) => document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-slot]') ?? null;
    const end = () => {
      ended.abort();
      setDrag(null);
    };
    window.addEventListener('pointermove', (e) => {
      if (!moving && Math.hypot(e.clientX - x, e.clientY - y) < DRAG_PX) return;
      moving = true;
      dragged.current = true;
      setHeld(null);
      const slot = slotAt(e);
      // Brings one that is half out of the window into it.
      slot?.scrollIntoView?.({ block: 'nearest' });
      setDrag({ id, x: e.clientX, y: e.clientY, over: slot?.dataset.slot ?? null });
    }, { signal });
    window.addEventListener('pointerup', (e) => {
      const key = moving ? slotAt(e)?.dataset.slot : undefined;
      if (key !== undefined) give(id, key);
      end();
      setTimeout(() => (dragged.current = false));
    }, { signal });
    window.addEventListener('pointercancel', () => {
      dragged.current = false;
      end();
    }, { signal });
  }

  function addChild() {
    if (!child.trim()) return;
    setRows([...rows, childRow(child.trim(), added.current++)]);
    setChild('');
  }
  function removeChild(key: string) {
    setRows(rows.filter((row) => row.key !== key));
    setOwners(new Map([...owners].map(([id, owner]) => [id, owner === key ? NOBODY : owner])));
  }
  function addAdult() {
    const email = adult.email.trim().toLowerCase();
    if (!adult.name.trim() || !email) return;
    setInvitations([...invitations.filter((one) => one.email !== email), { ...adult, name: adult.name.trim(), email }]);
    setAdult({ name: '', email: '', makesAdmin: false });
    setInviting(false);
  }

  function finish() {
    if (rows.some((row) => !row.name.trim())) return setNameless(true);
    const made = (row: Row): Made => {
      const { avatar, color } = looks(row);
      return { name: row.name.trim(), avatar, color };
    };
    const children = rows.filter((row) => row.id === null && row.isChild);
    const whose = (key: string): Whose => {
      const row = rows.find((one) => one.key === key)!;
      if (row.id !== null) return row.id === you ? 'you' : { known: row.id };
      return row.isChild ? { new: children.indexOf(row) } : 'you';
    };
    const adult = rows.find((row) => row.key === 'you');
    const changed = rows.flatMap((row) => {
      const was = people.find((person) => person.id === row.id);
      const now = made(row);
      return was && (was.name !== now.name || was.avatar !== now.avatar || was.color !== now.color) ? [{ id: was.id, ...now }] : [];
    });
    onFinish?.({ you: adult ? made(adult) : null, children: children.map(made), changed, invitations, keep: [...owners].filter(([, key]) => key !== NOBODY).map(([id, key]) => [id, whose(key)]) });
  }
  const doomed = at(NOBODY).length;
  const holding = profiles.find((profile) => profile.id === held);
  const moving = drag && profiles.find((profile) => profile.id === drag.id);

  const slot = (key: string, label: string) => (
    <div className={held !== null || drag ? (drag?.over === key ? 'slot open over' : 'slot open') : 'slot'} role="group" aria-label={label} onClick={() => held !== null && give(held, key)}>
      {at(key).map((profile) => (
        <button
          key={profile.id}
          type="button"
          className={drag?.id === profile.id ? 'profile-card moving' : 'profile-card'}
          aria-pressed={held === profile.id}
          onPointerDown={(event) => press(event, profile.id)}
          onClick={(event) => {
            // With another profile in hand, a press here is a press on the slot.
            if (held !== null && held !== profile.id) return;
            event.stopPropagation();
            setHeld(held === null ? profile.id : null);
          }}
        >
          <span aria-hidden="true">{profile.avatar}</span> {profile.nickname}
          <HintText profile={profile} now={now} />
        </button>
      ))}
      {holding && owners.get(holding.id) !== key && (key === NOBODY || at(key).length === 0) && (
        <button type="button" className="put">Put {holding.nickname} here</button>
      )}
      {held === null && at(key).length === 0 && <span className="empty">{key === NOBODY ? 'None' : 'Starts fresh'}</span>}
    </div>
  );

  return (
    <div
      className={drag ? 'family match dragging' : 'family match'}
      onClickCapture={(event) => {
        if (dragged.current) event.stopPropagation();
        dragged.current = false;
      }}
    >
      <h3>Who has been playing here?</h3>
      <p>Drag a profile to a person to keep its saves and sign-ins. Press a face to change it.</p>
      {message && <p className="wrong" role="alert">{message}</p>}
      <div className="match-rows">
        <strong className="column">Your family</strong>
        <strong className="column">Profiles on this computer</strong>
        {rows.map((row) => {
          const { avatar, color } = looks(row);
          const called = row.name.trim() || (row.isChild ? 'this child' : 'you');
          const missing = nameless && !row.name.trim();
          return (
            <div key={row.key} className="match-row" data-slot={row.key}>
              <div>
                <span className="who">
                  <button type="button" className="look" aria-label={`Change how ${called} looks`} aria-expanded={picking === row.key} onClick={() => setPicking(picking === row.key ? null : row.key)}>
                    <Face avatar={avatar} color={color} />
                  </button>
                  <span>
                    <input className="name" aria-label={row.isChild ? 'Child’s name' : 'Adult’s name'} aria-invalid={missing} placeholder={row.key === 'you' ? 'Your name' : 'Name'} maxLength={40} value={row.name} onChange={(event) => change(row.key, { name: event.target.value })} />
                    <small>
                      {row.isChild ? 'Child' : 'Adult'}
                      {row.isChild && row.id === null && <button type="button" className="undo" aria-label={`Don’t add ${called}`} onClick={() => removeChild(row.key)}>Remove</button>}
                    </small>
                    {missing && <small className="wrong" role="alert">Type a name.</small>}
                  </span>
                </span>
                {picking === row.key && (
                  <div className="looks" role="group" aria-label={`How ${called} looks`}>
                    {[...new Set([avatar, ...AVATARS])].map((one) => (
                      <button key={one} type="button" aria-label={one} aria-pressed={one === avatar} onClick={() => change(row.key, { avatar: one, color, picked: true })}>{one}</button>
                    ))}
                    <span className="colors">
                      {COLORS.map(([label, one]) => (
                        <button key={one} type="button" aria-label={label} aria-pressed={one === color} style={{ background: one }} onClick={() => change(row.key, { avatar, color: one, picked: true })} />
                      ))}
                    </span>
                  </div>
                )}
              </div>
              <div>
                {slot(row.key, `${row.name || 'Your'}${row.name ? '’s' : ''} profile`)}
                {row.isChild && at(row.key).length > 0 && (
                  <small className="warns">{row.name} will be signed in to every website this profile is. If an adult used it, don’t give it to a child.</small>
                )}
              </div>
            </div>
          );
        })}
        {invitations.map((one) => (
          <div key={one.email} className="match-row">
            <span className="who">
              <span className="face invited" aria-hidden="true">✉️</span>
              <span>
                <b>{one.name}</b>
                <small>
                  {one.makesAdmin ? 'Adult, admin' : 'Adult'}
                  <button type="button" className="undo" aria-label={`Don’t invite ${one.name}`} onClick={() => setInvitations(invitations.filter((other) => other !== one))}>Remove</button>
                </small>
              </span>
            </span>
            <small className="invited-at">We’ll email {one.email} when you finish. {one.name}’s profile shows up here once they join.</small>
          </div>
        ))}
        {isAdmin && (
          <div className="match-row adding">
            <form onSubmit={submit(addChild)}>
              <input aria-label="New child’s name" placeholder="Child’s name" maxLength={40} value={child} onChange={(event) => setChild(event.target.value)} />
              <button type="submit" className="plain">Add child</button>
            </form>
            {inviting ? (
              <form onSubmit={submit(addAdult)}>
                <input autoFocus required aria-label="New adult’s name" placeholder="Adult’s name" maxLength={40} value={adult.name} onChange={(event) => setAdult({ ...adult, name: event.target.value })} />
                <input required type="email" pattern={ADDRESS} aria-label="New adult’s email" placeholder="Email" maxLength={254} value={adult.email} onChange={(event) => setAdult({ ...adult, email: event.target.value })} />
                <label title="Can add and delete accounts.">
                  <input type="checkbox" checked={adult.makesAdmin} onChange={(event) => setAdult({ ...adult, makesAdmin: event.target.checked })} /> Admin
                </label>
                <button type="submit" className="plain">Invite</button>
                <button type="button" className="plain" onClick={() => setInviting(false)}>Cancel</button>
              </form>
            ) : (
              invitations.length < 10 && <button type="button" className="plain" onClick={() => setInviting(true)}>Invite another adult</button>
            )}
          </div>
        )}
        <div className="match-row to-delete" data-slot={NOBODY}>
          <span className="who">
            <span>
              <b>Profiles to delete</b>
              <small>With their saves and sign-ins</small>
            </span>
          </span>
          {slot(NOBODY, 'Profiles to delete')}
        </div>
      </div>
      <span className="answers">
        <button type="button" className="plain" onClick={onCancel}>Cancel</button>
        <button type="button" className={doomed ? 'plain delete' : 'plain strong'} onClick={finish}>
          {doomed ? `Delete ${doomed} ${doomed === 1 ? 'profile' : 'profiles'} and finish` : 'Finish'}
        </button>
      </span>
      {drag && moving && (
        <span className="profile-card ghost" aria-hidden="true" style={{ left: drag.x, top: drag.y }}>{moving.avatar} {moving.nickname}</span>
      )}
    </div>
  );
}
