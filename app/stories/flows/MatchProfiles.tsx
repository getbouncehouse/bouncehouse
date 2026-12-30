// What an adult sees on a computer as it joins: people on the left, and the
// profiles already on it, which move between the slots on the right by
// dragging, or by pressing a profile and then a slot. A profile given to a
// person keeps its saves and sign-ins; the rest are deleted.
import { useState } from 'react';
import { Avatar, type Hint, type Person } from './screens';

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
  /** Whose each profile starts as, by the two names. Nobody's is to be deleted. */
  start?: Record<string, string>;
}

export function MatchProfiles({ people: known, profiles, start = {} }: MatchProps) {
  // Two people or two profiles may share a name, so each goes by its place.
  const [people, setPeople] = useState(known);
  const [whose, setWhose] = useState<(number | null)[]>(() =>
    profiles.map(({ name }) => {
      const person = known.findIndex((one) => one.name === start[name]);
      return person < 0 ? null : person;
    }),
  );
  const [held, setHeld] = useState<number | null>(null);
  const [adding, setAdding] = useState('');

  /** The profiles a person has; `null` is nobody, here and below. */
  const at = (person: number | null) => profiles.flatMap((_, profile) => (whose[profile] === person ? [profile] : []));
  function drop(person: number | null) {
    if (held === null) return;
    const from = whose[held]!;
    // A person has one profile, so one already there trades places.
    setWhose(whose.map((owner, profile) => (profile === held ? person : person !== null && owner === person ? from : owner)));
    setHeld(null);
  }
  function addChild() {
    const name = adding.trim();
    if (!name) return;
    setPeople([...people, { name, avatar: '🦉', color: '#d18b00', isNew: true }]);
    setAdding('');
  }
  const doomed = at(null).length;

  const slot = (person: number | null, label: string) => (
    <div
      className={held !== null ? 'slot open' : 'slot'}
      role="group"
      aria-label={label}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => (event.preventDefault(), drop(person))}
      onClick={() => drop(person)}
    >
      {at(person).map((at) => {
        const profile = profiles[at]!;
        return (
          <button
            key={at}
            type="button"
            draggable
            className="profile-card"
            aria-pressed={held === at}
            onDragStart={(event) => (event.dataTransfer?.setData('text/plain', profile.name), setHeld(at))}
            onDragEnd={() => setHeld(null)}
            onClick={(event) => {
              // With another profile in hand, a press here is a press on the slot.
              if (held !== null && held !== at) return;
              event.stopPropagation();
              setHeld(held === null ? at : null);
            }}
          >
            <span aria-hidden="true">{profile.avatar}</span> {profile.name}
            {profile.hint && <HintText hint={profile.hint} />}
          </button>
        );
      })}
      {held !== null && whose[held] !== person && (person === null || at(person).length === 0) && (
        <button type="button" className="put">Put {profiles[held]!.name} here</button>
      )}
      {held === null && at(person).length === 0 && <span className="empty">{person === null ? 'None' : 'Starts fresh'}</span>}
    </div>
  );

  return (
    <div className="match">
      <h3>Who has been playing here?</h3>
      <p>Drag a profile to a person to keep its saves and sign-ins.</p>
      <div className="match-rows">
        <strong className="column">Your family</strong>
        <strong className="column">Profiles on this computer</strong>
        {people.map((person, index) => {
          // Someone new takes the look of the profile they are given.
          const given = at(index)[0];
          const look = person.isNew && given !== undefined ? profiles[given]! : person;
          return (
            <div key={index} className="match-row">
              <span className="who">
                <Avatar person={look} />
                <span>
                  <b>{person.name}</b>
                  <small>{person.adult ? 'Adult' : 'Child'}</small>
                </span>
              </span>
              <div>
                {slot(index, `${person.name}’s profile`)}
                {!person.adult && given !== undefined && (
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
          {slot(null, 'Profiles to delete')}
        </div>
      </div>
      <button type="button" className={doomed ? 'plain delete' : 'plain strong'}>
        {doomed ? `Delete ${doomed} ${doomed === 1 ? 'profile' : 'profiles'} and finish` : 'Finish'}
      </button>
    </div>
  );
}
