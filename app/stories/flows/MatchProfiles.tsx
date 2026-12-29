// What an adult sees on a computer as it joins: people on the left, and the
// profiles already on it, which move between the slots on the right by
// dragging, or by pressing a profile and then a slot. A profile given to a
// person keeps its saves and sign-ins; the rest are deleted.
import { useState } from 'react';
import type { Hint, Person } from './screens';

const DELETE = 'delete';

function HintText({ hint }: { hint: Hint }) {
  return (
    <small>
      {hint.played} · {hint.saves === 0 ? 'no saves' : hint.saves === 1 ? '1 save' : `${hint.saves} saves`}
      {hint.saves === 0 && hint.sites?.map(([domain, time]) => <span key={domain}>{domain}, {time}</span>)}
    </small>
  );
}

export interface MatchProps {
  people: Person[];
  /** The profiles already on this computer. */
  profiles: Person[];
  /** Whose each profile is, by name. One with no entry is to be deleted. */
  start?: Record<string, string>;
  /** A new family's people have no look yet, so each takes the look of the profile they get. */
  newFamily?: boolean;
}

export function MatchProfiles({ people: known, profiles, start = {}, newFamily = false }: MatchProps) {
  const [people, setPeople] = useState(known);
  const [whose, setWhose] = useState(start);
  const [held, setHeld] = useState<string | null>(null);
  const [adding, setAdding] = useState('');

  const at = (person: string) => profiles.filter((p) => (whose[p.name] ?? DELETE) === person);
  function drop(person: string) {
    if (!held) return;
    const from = whose[held] ?? DELETE;
    const next = { ...whose, [held]: person };
    // A person has one profile, so one already there trades places.
    if (person !== DELETE) for (const other of at(person)) if (other.name !== held) next[other.name] = from;
    setWhose(next);
    setHeld(null);
  }
  function addChild() {
    const name = adding.trim();
    if (!name || people.some((p) => p.name === name)) return;
    setPeople([...people, { name, avatar: '🦉', color: '#d18b00' }]);
    setAdding('');
  }
  const doomed = at(DELETE).length;

  const slot = (person: string, label: string) => (
    <div
      className={held ? 'slot open' : 'slot'}
      role="group"
      aria-label={label}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => (event.preventDefault(), drop(person))}
      onClick={() => drop(person)}
    >
      {at(person).map((profile) => (
        <button
          key={profile.name}
          type="button"
          draggable
          className="profile-card"
          aria-pressed={held === profile.name}
          onDragStart={(event) => (event.dataTransfer?.setData('text/plain', profile.name), setHeld(profile.name))}
          onDragEnd={() => setHeld(null)}
          onClick={(event) => {
            // With another profile in hand, a press here is a press on the slot.
            if (held && held !== profile.name) return;
            event.stopPropagation();
            setHeld(held ? null : profile.name);
          }}
        >
          <span aria-hidden="true">{profile.avatar}</span> {profile.name}
          {profile.hint && <HintText hint={profile.hint} />}
        </button>
      ))}
      {held && (whose[held] ?? DELETE) !== person && (person === DELETE || at(person).length === 0) && (
        <button type="button" className="put">Put {held} here</button>
      )}
      {!held && at(person).length === 0 && <span className="empty">{person === DELETE ? 'None' : 'Starts fresh'}</span>}
    </div>
  );

  return (
    <div className="match">
      <h3>Who has been playing here?</h3>
      <p>Drag a profile to a person to keep its saves and sign-ins.</p>
      <div className="match-rows">
        <strong className="column">Your family</strong>
        <strong className="column">Profiles on this computer</strong>
        {people.map((person) => {
          const look = (newFamily && at(person.name)[0]) || person;
          return (
            <div key={person.name} className="match-row">
              <span className="who">
                <span className="avatar" style={{ borderColor: look.color }} aria-hidden="true">{look.avatar}</span>
                <span>
                  <b>{person.name}</b>
                  <small>{person.adult ? 'Adult' : 'Child'}</small>
                </span>
              </span>
              <div>
                {slot(person.name, `${person.name}’s profile`)}
                {!person.adult && at(person.name).length > 0 && (
                  <small className="warns">{person.name} will be signed in to every website this profile is. If an adult used it, don’t give it to a child.</small>
                )}
              </div>
            </div>
          );
        })}
        <div className="match-row">
          <form className="add-child" onSubmit={(event) => (event.preventDefault(), addChild())}>
            <input aria-label="Child’s name" placeholder="Child’s name" value={adding} onChange={(event) => setAdding(event.target.value)} />
            <button type="submit" className="plain">Add</button>
          </form>
        </div>
        <div className="match-row to-delete">
          <span className="who">
            <span>
              <b>Profiles to delete</b>
              <small>With their saves and sign-ins</small>
            </span>
          </span>
          {slot(DELETE, 'Profiles to delete')}
        </div>
      </div>
      <button type="button" className={doomed ? 'plain delete' : 'plain strong'}>
        {doomed ? `Delete ${doomed} ${doomed === 1 ? 'profile' : 'profiles'} and finish` : 'Finish'}
      </button>
    </div>
  );
}
