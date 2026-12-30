// What an adult sees on a computer as it joins: people on the left, and the
// profiles already on it, which move between the slots on the right by
// dragging, or by pressing a profile and then a slot. A profile given to a
// person keeps its saves and sign-ins; the rest are deleted.
import { useState } from 'react';
import type { FamilyPerson, HereProfile, NewChild, Whose } from '../api';
import { playedText, savesText, timeText } from './hints';
import { Face } from './screens';

/** The looks children start with, until a profile is given to them. */
const LOOKS = [['🐢', '#0e8f8f'], ['🦉', '#d18b00'], ['🐙', '#c2407a'], ['🐝', '#8a5a2b'], ['🐳', '#2d7be2'], ['🐸', '#2c9a4b']] as const;

/** Someone a profile can be given to. */
interface Row {
  whose: Whose;
  name: string;
  avatar: string;
  color: string;
  isChild: boolean;
  /** Being added to the family, so with no look of their own yet. */
  isNew: boolean;
}

export interface MatchProps {
  /** The adult's own profile. None: this is a new family, and they are named `name`. */
  you: number | null;
  name: string;
  isAdmin: boolean;
  people: FamilyPerson[];
  /** The profiles already on this computer, oldest first. */
  profiles: HereProfile[];
  message?: string | null;
  /** Where a story starts: children already added, and whose each profile is. */
  start?: { children: string[]; keep: [profile: number, whose: Whose][] };
  now?: number;
  onFinish?: (children: NewChild[], keep: [profile: number, whose: Whose][]) => void;
  onCancel?: () => void;
}

const same = (a: Whose | null, b: Whose | null) => JSON.stringify(a) === JSON.stringify(b);

const HintText = ({ profile, now }: { profile: HereProfile; now: number }) => (
  <small>
    {playedText(profile.playedMs, now)} · {savesText(profile.saves)}
    {profile.saves === 0 && profile.sites.map(([domain, ms]) => <span key={domain}>{domain}, {timeText(ms)}</span>)}
  </small>
);

export function MatchProfiles({ you, name, isAdmin, people, profiles, message, start, now = Date.now(), onFinish, onCancel }: MatchProps) {
  const [children, setChildren] = useState<string[]>(start?.children ?? []);
  // Whose each profile is; one that is nobody's is to be deleted. A new
  // family's adult starts with the first profile, which was here before them.
  const [whose, setWhose] = useState<Map<number, Whose>>(() => new Map(start?.keep ?? (you === null && profiles[0] ? [[profiles[0].id, 'you']] : [])));
  const [held, setHeld] = useState<number | null>(null);
  const [adding, setAdding] = useState('');

  const look = (at: number) => LOOKS[at % LOOKS.length]!;
  const rows: Row[] = [
    ...(you === null ? [{ whose: 'you' as const, name, avatar: '🙂', color: '#8a857d', isChild: false, isNew: true }] : []),
    ...people.map((person): Row => ({ ...person, whose: person.id === you ? 'you' : { known: person.id }, isNew: false })),
    ...children.map((child, at): Row => ({ whose: { new: at }, name: child, avatar: look(at)[0], color: look(at)[1], isChild: true, isNew: true })),
  ];
  /** The profiles a person has; `null` is nobody, here and below. */
  const at = (person: Whose | null) => profiles.filter(({ id }) => same(whose.get(id) ?? null, person));

  function drop(person: Whose | null) {
    if (held === null) return;
    const from = whose.get(held);
    const next = new Map(whose);
    // A person has one profile, so one already there trades places.
    if (person !== null) for (const { id } of at(person)) from === undefined ? next.delete(id) : next.set(id, from);
    if (person === null) next.delete(held);
    else next.set(held, person);
    setWhose(next);
    setHeld(null);
  }
  function addChild() {
    const child = adding.trim();
    if (!child) return;
    setChildren([...children, child]);
    setAdding('');
  }
  function finish() {
    const added = rows.filter((row) => row.isNew && row.isChild).map((row): NewChild => {
      const given = at(row.whose)[0] ?? row;
      return { name: row.name, avatar: given.avatar, color: given.color };
    });
    onFinish?.(added, [...whose]);
  }
  const doomed = at(null).length;
  const holding = profiles.find((profile) => profile.id === held);

  const slot = (person: Whose | null, label: string) => (
    <div
      className={held !== null ? 'slot open' : 'slot'}
      role="group"
      aria-label={label}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => (event.preventDefault(), drop(person))}
      onClick={() => drop(person)}
    >
      {at(person).map((profile) => (
        <button
          key={profile.id}
          type="button"
          draggable
          className="profile-card"
          aria-pressed={held === profile.id}
          onDragStart={(event) => (event.dataTransfer?.setData('text/plain', profile.nickname), setHeld(profile.id))}
          onDragEnd={() => setHeld(null)}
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
      {holding && !same(whose.get(holding.id) ?? null, person) && (person === null || at(person).length === 0) && (
        <button type="button" className="put">Put {holding.nickname} here</button>
      )}
      {held === null && at(person).length === 0 && <span className="empty">{person === null ? 'None' : 'Starts fresh'}</span>}
    </div>
  );

  return (
    <div className="family match">
      <h3>Who has been playing here?</h3>
      <p>Drag a profile to a person to keep its saves and sign-ins.</p>
      {message && <p className="wrong" role="alert">{message}</p>}
      <div className="match-rows">
        <strong className="column">Your family</strong>
        <strong className="column">Profiles on this computer</strong>
        {rows.map((row) => {
          // Someone new takes the look of the profile they are given.
          const given = at(row.whose)[0];
          return (
            <div key={JSON.stringify(row.whose)} className="match-row">
              <span className="who">
                <Face {...(row.isNew && given ? given : row)} />
                <span>
                  <b>{row.name}</b>
                  <small>{row.isChild ? 'Child' : 'Adult'}</small>
                </span>
              </span>
              <div>
                {slot(row.whose, `${row.name}’s profile`)}
                {row.isChild && given && (
                  <small className="warns">{row.name} will be signed in to every website this profile is. If an adult used it, don’t give it to a child.</small>
                )}
              </div>
            </div>
          );
        })}
        {isAdmin && (
          <div className="match-row">
            <form className="add-child" onSubmit={(event) => (event.preventDefault(), addChild())}>
              <input aria-label="Child’s name" placeholder="Child’s name" maxLength={40} value={adding} onChange={(event) => setAdding(event.target.value)} />
              <button type="submit" className="plain">Add</button>
            </form>
          </div>
        )}
        <div className="match-row to-delete">
          <span className="who">
            <span>
              <b>Profiles to delete</b>
              <small>With their saves and sign-ins</small>
            </span>
          </span>
          {slot(null, 'Profiles to delete')}
        </div>
      </div>
      <span className="answers">
        <button type="button" className="plain" onClick={onCancel}>Cancel</button>
        <button type="button" className={doomed ? 'plain delete' : 'plain strong'} onClick={finish}>
          {doomed ? `Delete ${doomed} ${doomed === 1 ? 'profile' : 'profiles'} and finish` : 'Finish'}
        </button>
      </span>
    </div>
  );
}
