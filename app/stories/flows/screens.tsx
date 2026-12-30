// The screens a family is set up and synced from, as drafts: a computer's
// window and the pages of bouncehou.se on a phone.
import type { ReactNode } from 'react';
import { providerNames } from '../../../server/src/api';
import { ProviderIcon } from '../../../server/src/ProviderIcon';
import { Titlebar } from '../../src/Titlebar';
import { household } from '../fixtures';

/** The saves, or with none the three sites it spent longest on. */
export interface Hint {
  played: string;
  saves: number;
  sites?: [domain: string, time: string][];
}

export interface Person {
  name: string;
  avatar: string;
  color: string;
  adult?: boolean;
  /** Opens with a card, not by clicking the name. */
  card?: boolean;
  admin?: boolean;
  /** Being added to the family, so with no look of their own yet. */
  isNew?: boolean;
  /** What tells an adult whose a profile was, on a computer that has not joined. */
  hint?: Hint;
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

export const Avatar = ({ person }: { person: Person }) => (
  <span className="face" style={{ borderColor: person.color }} aria-hidden="true">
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
              <button type="button" className="update">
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
          <span className="avatar" style={{ borderColor: person.color }} aria-hidden="true">{person.avatar}</span>
          <span className="nickname">{person.name}</span>
        </span>
      </div>
    </div>
    <div className="page" />
  </div>
);

/** Lucide's `qr-code` (ISC, https://lucide.dev/license), since there is no emoji of one. */
const QrIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect width="5" height="5" x="3" y="3" rx="1" />
    <rect width="5" height="5" x="16" y="3" rx="1" />
    <rect width="5" height="5" x="3" y="16" rx="1" />
    <path d="M21 16h-3a2 2 0 0 0-2 2v3" />
    <path d="M21 21v.01" />
    <path d="M12 7v3a2 2 0 0 1-2 2H7" />
    <path d="M3 12h.01" />
    <path d="M12 3h.01" />
    <path d="M12 16v.01" />
    <path d="M16 12h1" />
    <path d="M21 12v.01" />
    <path d="M12 21v-1" />
  </svg>
);

/** That a profile is locked, and what opens it. */
const Lock = ({ opens }: { opens: 'phone' | 'qr' }) => (
  <span className="lock" role="img" aria-label={opens === 'phone' ? 'Locked: opens with a phone' : 'Locked: opens with a QR code'}>
    <span>🔒</span>
    {opens === 'phone' ? <span>📱</span> : <QrIcon />}
  </span>
);

export const WhosPlaying = ({ people }: { people: Person[] }) => (
  <div className="center">
    <h3>Who’s playing?</h3>
    <div className="people">
      {people.map((person) => (
        <button key={person.name} type="button" className="person">
          <Avatar person={person} />
          <strong>{person.name}</strong>
          {(person.adult || person.card) && <Lock opens={person.adult ? 'phone' : 'qr'} />}
        </button>
      ))}
    </div>
    <button type="button" className="add-profile">+ Add new profile</button>
  </div>
);

/** The first question of "Add new profile". */
export const AdultOrChild = () => (
  <div className="center">
    <h3>Who is the new profile for?</h3>
    <div className="branches">
      <button type="button">
        <strong>A child</strong>
        <small>Plays here once an adult says yes</small>
      </button>
      <button type="button">
        <strong>An adult</strong>
        <small>Gets an invitation by email</small>
      </button>
    </div>
    <button type="button" className="plain">Cancel</button>
  </div>
);

/** What it then asks. An adult has an email address to be invited at. */
export const NewProfile = ({ name, email }: { name: string; email?: string }) => (
  <div className="center">
    <h3>{email === undefined ? 'New child’s profile' : 'New adult’s profile'}</h3>
    <p>We’ll email the adults to ask.</p>
    <form className="ask-form">
      <input readOnly aria-label="Name" value={name} />
      {email !== undefined && <input readOnly aria-label="Email" value={email} />}
      <span>
        <button type="button" className="plain">Back</button>
        <button type="button" className="plain strong">Ask</button>
      </span>
    </form>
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

/** The sign-in page (server/src/App.tsx) with a reason to be there. Its email field is left out. */
export const SignIn = ({ computer }: { computer: string }) => (
  <>
    <h1>Parent sign-in</h1>
    <p>To add {computer} to your family.</p>
    <div className="providers">
      {(['google', 'apple', 'microsoft'] as const).map((id) => (
        <button key={id} type="button" className="secondary">
          <ProviderIcon provider={id} />
          Continue with {providerNames[id]}
        </button>
      ))}
    </div>
    <p className="or">or</p>
    <div className="actions">
      <button type="button" className="secondary">Email me a code</button>
    </div>
  </>
);

/** A page that says one thing. With `yes` it asks: on a phone already signed in, nothing happens until its owner presses. */
export const Page = ({ title, children, yes, danger = false }: { title: string; children: ReactNode; yes?: string; danger?: boolean }) => (
  <>
    <h1>{title}</h1>
    <p>{children}</p>
    {yes && (
      <div className="actions">
        <button type="button" className={danger ? 'secondary danger' : 'primary'}>{yes}</button>
        <button type="button" className="secondary">Cancel</button>
      </div>
    )}
  </>
);

export const ShowDigits = ({ digits, computer }: { digits: string; computer: string }) => (
  <>
    <h1>Type this on {computer}</h1>
    <p className="two-digits">{digits}</p>
    <p>No computer in front of you asking for it? Someone else sent you here. Close this page.</p>
  </>
);

export const Invite = ({ name, email }: { name: string; email: string }) => (
  <>
    <h1>Invite an adult</h1>
    <p>We’ll email them a link. It works once, for 7 days.</p>
    <form>
      <label>Name</label>
      <input readOnly aria-label="Name" value={name} />
      <label>Email</label>
      <input readOnly aria-label="Email" value={email} />
      <label className="choice">
        <input type="checkbox" readOnly checked={false} />
        Admin
        <small>Can add and delete new accounts, and change billing details</small>
      </label>
      <button type="button" className="primary">Send invitation</button>
    </form>
  </>
);

/** What an invitation's link opens, once signed in. */
export const Invited = ({ by, email }: { by: string; email: string }) => (
  <Page title={`Join ${by}’s family?`} yes="Join">
    You’ll join as {email}. You’ll see the family’s children and computers, and help look after them.
  </Page>
);

export const HowToStart = ({ name }: { name: string }) => (
  <>
    <h1>{name}</h1>
    <form>
      <fieldset>
        <legend>How does {name} start playing?</legend>
        <label className="choice">
          <input type="radio" readOnly checked={false} />
          Clicks their name
          <small>Brothers and sisters can click it too, and see what {name} has been doing.</small>
        </label>
        <label className="choice">
          <input type="radio" readOnly checked />
          Shows a card
          <small>You print it, or show it on your phone.</small>
        </label>
      </fieldset>
      <button type="button" className="primary">Make the card</button>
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

interface FamilyProps {
  people: Person[];
  computers: [name: string, seen: string][];
  you: string;
  /** Who asked for a profile, and on which computer: an adult has an email address. Only an admin sees them. */
  asked?: { name: string; email?: string; on: string }[];
}

export const Family = ({ people, computers, you, asked = [] }: FamilyProps) => (
  <>
    <h1>Your family</h1>
    {asked.map(({ name, email, on }) => (
      <section key={name} className="asked" aria-label={`A profile for ${name}?`}>
        <strong>A profile for {name}?</strong>
        <p>
          {email ? `An adult, ${email}` : 'A child'}. Asked on {on}.
        </p>
        <div className="actions">
          <button type="button" className="primary">{email ? 'Send invitation' : `Add ${name}`}</button>
          <button type="button" className="secondary">No</button>
        </div>
      </section>
    ))}
    <section className="group" aria-label="Adults">
      <h2>Adults</h2>
      <People people={people.filter((p) => p.adult)} says={(p) => [p.name === you && 'You', p.admin && 'Admin', 'Opens with their phone'].filter(Boolean).join(' · ')} />
      {people.some((p) => p.name === you && p.admin) && <button type="button" className="link">Invite an adult</button>}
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
    {people.some((p) => p.name === you && p.admin) && (
      <div className="actions">
        <button type="button" className="secondary">Add a child</button>
      </div>
    )}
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
