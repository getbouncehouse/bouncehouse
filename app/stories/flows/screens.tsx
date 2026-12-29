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
export function Computer({ name, button, screens = 2, large = false, children }: { name: string; button?: string; screens?: 1 | 2; large?: boolean; children: ReactNode }) {
  return (
    <figure className="screen" aria-label={name}>
      <figcaption>{name}</figcaption>
      <div className={large ? 'computer-screen large' : 'computer-screen'}>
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

/** `opens`: whose profile the code opens. Without it, the code joins the computer to a family. */
export const Scan = ({ opens }: { opens?: Person }) => (
  <div className="center">
    <div className="scan">
      <Qr text={opens ? `open ${opens.name}` : 'join'} />
      <div>
        <h3>{opens ? `Open ${opens.name}’s profile` : 'Scan with your phone'}</h3>
        <p>{opens ? 'Scan with a phone that is signed in to this family.' : 'Your phone will ask you to sign in.'}</p>
        <button type="button" className="plain">Cancel</button>
      </div>
    </div>
  </div>
);

/** Asks for the two digits on the phone, once it shows them. */
export const TypeDigits = ({ typed = '' }: { typed?: string }) => (
  <div className="center">
    <h3>Type the number on your phone</h3>
    <div className="digits" role="group" aria-label="The number on your phone">
      {[0, 1].map((i) => (
        <input key={i} readOnly inputMode="numeric" aria-label={i === 0 ? 'First digit' : 'Second digit'} value={typed[i] ?? ''} />
      ))}
    </div>
    <button type="button" className="plain">Cancel</button>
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

/** On a phone already signed in: nothing happens until its owner presses. */
export const Ask = ({ title, children, yes }: { title: string; children: ReactNode; yes: string }) => (
  <>
    <h1>{title}</h1>
    <p>{children}</p>
    <div className="actions">
      <button type="button" className="primary">{yes}</button>
      <button type="button" className="secondary">Cancel</button>
    </div>
  </>
);

export const ShowDigits = ({ digits, computer }: { digits: string; computer: string }) => (
  <>
    <h1>Type this on {computer}</h1>
    <p className="two-digits">{digits}</p>
    <p>No computer in front of you asking for it? Someone else sent you here. Close this page.</p>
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
    <section className="group" aria-label="Adults">
      <h2>Adults</h2>
      <People people={people.filter((p) => p.adult)} says={(p) => (p.name === you ? 'You. Opens with your phone' : 'Opens with a phone')} />
    </section>
    <section className="group" aria-label="Children">
      <h2>Children</h2>
      <People people={people.filter((p) => !p.adult)} says={(p) => (p.card ? 'Shows a card' : 'Clicks their name')} />
    </section>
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
