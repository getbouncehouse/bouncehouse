// A proposal, for docs/specs/family-data.md -> "Undecided": as a computer
// joins, an adult says who each player on it was. People are on the left, and
// the players move between the slots on the right, by dragging or by pressing
// a player and then a slot.
import { useState } from 'react';
import type { Person } from './screens';

const NOBODY = 'nobody';

export interface MatchProps {
  people: Person[];
  /** The players already on this computer. */
  players: Person[];
  /** Whose each player is, by name. One with no entry is nobody's yet. */
  start?: Record<string, string>;
}

export function MatchPlayers({ people: known, players, start = {} }: MatchProps) {
  const [people, setPeople] = useState(known);
  const [whose, setWhose] = useState(start);
  const [held, setHeld] = useState<string | null>(null);
  const [everything, setEverything] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState('');

  const at = (person: string) => players.filter((p) => (whose[p.name] ?? NOBODY) === person);
  function drop(person: string) {
    if (!held) return;
    const from = whose[held] ?? NOBODY;
    const next = { ...whose, [held]: person };
    // A person has one profile, so a player already there trades places.
    if (person !== NOBODY) for (const other of at(person)) if (other.name !== held) next[other.name] = from;
    setWhose(next);
    setHeld(null);
  }
  function addChild() {
    const name = adding.trim();
    if (!name || people.some((p) => p.name === name)) return;
    setPeople([...people, { name, avatar: '🐢', color: '#0e8f8f' }]);
    setAdding('');
  }

  const slot = (person: string, label: string) => (
    <div
      className={held ? 'slot open' : 'slot'}
      role="group"
      aria-label={label}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => (event.preventDefault(), drop(person))}
      onClick={() => drop(person)}
    >
      {at(person).map((player) => (
        <button
          key={player.name}
          type="button"
          draggable
          className="player-card"
          aria-pressed={held === player.name}
          onDragStart={(event) => (event.dataTransfer?.setData('text/plain', player.name), setHeld(player.name))}
          onDragEnd={() => setHeld(null)}
          onClick={(event) => {
            // With another player in hand, a press here is a press on the slot.
            if (held && held !== player.name) return;
            event.stopPropagation();
            setHeld(held ? null : player.name);
          }}
        >
          <span aria-hidden="true">{player.avatar}</span> {player.name}
        </button>
      ))}
      {held && (person === NOBODY || at(person).length === 0) && <button type="button" className="put">Put {held} here</button>}
      {!held && at(person).length === 0 && <span className="empty">{person === NOBODY ? 'Every player is matched' : 'Starts fresh'}</span>}
    </div>
  );

  return (
    <div className="match">
      <h3>Who has been playing here?</h3>
      <p>Drag each player to the person it belongs to.</p>
      <div className="match-rows">
        <strong className="column">Your family</strong>
        <strong className="column">Players on this computer</strong>
        {people.map((person) => (
          <div key={person.name} className="match-row">
            <span className="who">
              <span className="avatar" style={{ borderColor: person.color }} aria-hidden="true">{person.avatar}</span>
              <span>
                <b>{person.name}</b>
                <small>{person.adult ? 'Adult' : 'Child'}</small>
              </span>
            </span>
            <div>
              {slot(person.name, `${person.name}’s player`)}
              {!person.adult && at(person.name).length > 0 && (
                <label className="keep">
                  <input
                    type="checkbox"
                    checked={everything[person.name] ?? false}
                    onChange={(event) => setEverything({ ...everything, [person.name]: event.target.checked })}
                  />
                  <span>
                    Only {person.name} used it: bring websites and sign-ins too
                    <small>
                      {everything[person.name]
                        ? `${person.name} gets everything in it.`
                        : `${person.name} gets a copy of its Bounce House saves. The player stays, locked, for adults.`}
                    </small>
                  </span>
                </label>
              )}
            </div>
          </div>
        ))}
        <div className="match-row">
          <form className="add-child" onSubmit={(event) => (event.preventDefault(), addChild())}>
            <input aria-label="Child’s name" placeholder="Child’s name" value={adding} onChange={(event) => setAdding(event.target.value)} />
            <button type="submit" className="plain">Add</button>
          </form>
        </div>
        <div className="match-row leftover">
          <span className="who">
            <span>
              <b>Not matched</b>
              <small>Kept, locked, for adults</small>
            </span>
          </span>
          {slot(NOBODY, 'Not matched')}
        </div>
      </div>
      <button type="button" className="plain strong">Done</button>
    </div>
  );
}
