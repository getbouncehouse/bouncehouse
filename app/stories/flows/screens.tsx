// The screens a family is set up and synced from, as drafts: a computer's
// window and the pages of bouncehou.se on a phone.
import type { ReactNode } from 'react';
import { ProviderIcon } from '../../../server/src/ProviderIcon';
import { Titlebar } from '../../src/Titlebar';
import { household } from '../fixtures';

export interface Person {
  name: string;
  avatar: string;
  color: string;
  adult?: boolean;
  /** Opens with a card, not by clicking the name. */
  card?: boolean;
}

/** A drawing of a QR code, the same for the same text. It does not scan. */
export function Qr({ text, size = 132 }: { text: string; size?: number }) {
  const cells = 25;
  let seed = [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
  const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) & 1;
  const corner = (x: number, y: number) => {
    for (const [cx, cy] of [[0, 0], [cells - 7, 0], [0, cells - 7]]) {
      const [dx, dy] = [x - cx, y - cy];
      if (dx >= -1 && dx <= 7 && dy >= -1 && dy <= 7) {
        const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        return ring === 3 || ring <= 1;
      }
    }
    return null;
  };
  let path = '';
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) if (corner(x, y) ?? next()) path += `M${x} ${y}h1v1h-1z`;
  return (
    <svg className="qr" role="img" aria-label="QR code" width={size} height={size} viewBox={`0 0 ${cells} ${cells}`} shapeRendering="crispEdges">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

const Avatar = ({ person }: { person: Person }) => (
  <span className="avatar" style={{ borderColor: person.color }} aria-hidden="true">
    {person.avatar}
  </span>
);

// --- A computer ------------------------------------------------------------

/** The app's window. `button`: what the title bar offers. */
export function Computer({ name, button, screens = 2, children }: { name: string; button?: string; screens?: 1 | 2; children: ReactNode }) {
  return (
    <figure className="screen" aria-label={name}>
      <figcaption>{name}</figcaption>
      <div className="computer-screen">
        <div className="app">
          <Titlebar state={household({ split: screens === 1 ? 'one' : 'cols2' })} platform="windows">
            {button && (
              <button type="button" className="family-button">
                {button}
              </button>
            )}
          </Titlebar>
          <div className="stage">{children}</div>
        </div>
      </div>
    </figure>
  );
}

/** A pane someone is playing in. */
export const Playing = ({ person }: { person: Person }) => (
  <div className="playing">
    <div className="bar" style={{ borderColor: person.color }}>
      <div className="bar-row">
        <span className="profile">
          <Avatar person={person} />
          <span className="nickname" style={{ display: 'inline' }}>
            {person.name}
          </span>
        </span>
      </div>
    </div>
    <div className="page" />
  </div>
);

export const WhosPlaying = ({ people, half = false }: { people: Person[]; half?: boolean }) => (
  <div className={half ? 'center split-two' : 'center'}>
    <h3>Who’s playing?</h3>
    <div className="people">
      {people.map((person) => (
        <button key={person.name} type="button" className="person">
          <Avatar person={person} />
          <strong>{person.name}</strong>
          {(person.adult || person.card) && <small>{person.adult ? '🔒 Phone' : '🪪 Card'}</small>}
        </button>
      ))}
    </div>
  </div>
);

export const ScanToJoin = ({ code }: { code: string }) => (
  <div className="center">
    <div className="scan">
      <Qr text={code} />
      <div>
        <h3>Scan with your phone</h3>
        <p>Your phone will show this code too:</p>
        <span className="short-code">{code}</span>
        <button type="button" className="plain">Cancel</button>
      </div>
    </div>
  </div>
);

export const ScanToOpen = ({ person, code }: { person: Person; code: string }) => (
  <div className="center">
    <div className="scan">
      <Qr text={person.name + code} />
      <div>
        <h3>Open {person.name}’s profile</h3>
        <p>Scan with a phone that is signed in to this family. It will show:</p>
        <span className="short-code">{code}</span>
        <button type="button" className="plain">Back</button>
      </div>
    </div>
  </div>
);

export const Message = ({ title, children, action }: { title: string; children: ReactNode; action?: string }) => (
  <div className="center" role="status">
    <h3>{title}</h3>
    <p>{children}</p>
    {action && (
      <button type="button" className="plain strong">
        {action}
      </button>
    )}
  </div>
);

// --- A phone ---------------------------------------------------------------

export const Phone = ({ name, children }: { name: string; children: ReactNode }) => (
  <figure className="screen" aria-label={name}>
    <figcaption>{name}</figcaption>
    <div className="phone-screen">
      <main>{children}</main>
    </div>
  </figure>
);

/** The sign-in page as it is today, with a reason to be there. */
export const SignIn = ({ computer }: { computer: string }) => (
  <>
    <h1>Parent sign-in</h1>
    <p>To add {computer} to your family.</p>
    <div className="providers">
      {(['google', 'apple', 'microsoft'] as const).map((id) => (
        <button key={id} type="button" className="secondary">
          <ProviderIcon provider={id} />
          Continue with {{ google: 'Google', apple: 'Apple', microsoft: 'Microsoft' }[id]}
        </button>
      ))}
    </div>
    <p className="or">or</p>
    <div className="actions">
      <button type="button" className="secondary">Email me a code</button>
    </div>
  </>
);

/** One question, its two answers, and the code that ties it to a screen. */
export const Confirm = ({ title, children, code, yes, no }: { title: string; children: ReactNode; code: string; yes: string; no: string }) => (
  <>
    <h1>{title}</h1>
    <p>{children}</p>
    <p className="short-code">{code}</p>
    <p>Does the computer show this code?</p>
    <div className="actions">
      <button type="button" className="primary">{yes}</button>
      <button type="button" className="secondary">{no}</button>
    </div>
  </>
);

export const NameYourself = ({ computer, value, others }: { computer: string; value: string; others: Person[] }) => (
  <>
    <h1>{computer} is in your family</h1>
    <p>The first player on it is now your profile.</p>
    <form>
      <label>Your name</label>
      <input readOnly aria-label="Your name" value={value} />
      <button type="button" className="primary">Next: add a child</button>
    </form>
    {others.length > 0 && (
      <>
        <h2>Also on that computer</h2>
        <People people={others} says={() => 'An adult’s profile now. Children get new ones.'} />
      </>
    )}
  </>
);

export const AddChild = ({ name, how }: { name: string; how: 'click' | 'card' }) => (
  <>
    <h1>Add a child</h1>
    <form>
      <label>Name or nickname</label>
      <input readOnly aria-label="Name or nickname" value={name} />
      <fieldset>
        <legend>How does {name} start playing?</legend>
        <label className="choice">
          <input type="radio" readOnly checked={how === 'click'} />
          Clicks their name
          <small>Brothers and sisters can click it too, and see what {name} has been doing.</small>
        </label>
        <label className="choice">
          <input type="radio" readOnly checked={how === 'card'} />
          Shows a card
          <small>You print it, or show it on your phone.</small>
        </label>
      </fieldset>
      <button type="button" className="primary">Add {name}</button>
    </form>
  </>
);

const People = ({ people, says }: { people: Person[]; says: (person: Person) => string }) => (
  <ul className="rows">
    {people.map((person) => (
      <li key={person.name}>
        <Avatar person={person} />
        <span>
          {person.name}
          <small>{says(person)}</small>
        </span>
      </li>
    ))}
  </ul>
);

export const Family = ({ people, computers, you }: { people: Person[]; computers: [name: string, seen: string][]; you: string }) => (
  <>
    <h1>Your family</h1>
    <h2>People</h2>
    <People people={people} says={(p) => (p.name === you ? 'You' : p.adult ? 'Adult' : p.card ? 'Shows a card' : 'Clicks their name')} />
    <h2>Computers</h2>
    <ul className="rows">
      {computers.map(([name, seen]) => (
        <li key={name}>
          <span>
            {name}
            <small>{seen}</small>
          </span>
        </li>
      ))}
    </ul>
    <div className="actions">
      <button type="button" className="secondary">Add a child</button>
    </div>
  </>
);

export const Card = ({ person }: { person: Person }) => (
  <>
    <h1>{person.name}’s card</h1>
    <p>Hold it up to the computer’s camera. A new card stops this one.</p>
    <div className="card" style={{ borderColor: person.color }}>
      <span style={{ fontSize: 34 }}>{person.avatar}</span>
      <Qr text={`card ${person.name}`} size={120} />
      <strong>{person.name}</strong>
    </div>
    <div className="actions">
      <button type="button" className="primary">Print</button>
    </div>
  </>
);

export const Remove = ({ title, children, yes }: { title: string; children: ReactNode; yes: string }) => (
  <>
    <h1>{title}</h1>
    <p>{children}</p>
    <div className="actions">
      <button type="button" className="secondary danger">{yes}</button>
      <button type="button" className="secondary">Cancel</button>
    </div>
  </>
);

export const Note = ({ title, children }: { title: string; children: ReactNode }) => (
  <>
    <h1>{title}</h1>
    <p>{children}</p>
  </>
);
