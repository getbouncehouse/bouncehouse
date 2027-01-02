// The screens a family is set up and synced from: a computer's window, with the
// app's own screens in it, and drawings of the pages of bouncehou.se on a phone.
import type { ReactNode } from 'react';
import { providerNames } from '../../../server/src/api';
import { ProviderIcon } from '../../../server/src/ProviderIcon';
import { Titlebar } from '../../src/Titlebar';
import type { PersonSummary, Whose } from '../../src/api';
import { MatchProfiles as AppMatchProfiles } from '../../src/family/MatchProfiles';
import { Face, NewPerson as AppNewPerson, Qr, Scan as AppScan, WhosPlaying as AppWhosPlaying } from '../../src/family/screens';
import { household } from '../fixtures';

/** The saves, or with none the three sites it spent longest on. */
export interface Hint {
  daysAgo: number;
  saves: number;
  sites?: [domain: string, minutes: number][];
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

export const Avatar = ({ person }: { person: Person }) => <Face {...person} />;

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

/** People as the app has them. Two may share a name, so each goes by their place. */
const summaries = (people: Person[]): PersonSummary[] =>
  people.map((p, id) => ({ id, nickname: p.name, avatar: p.avatar, color: p.color, opens: p.adult ? 'phone' : p.card ? 'card' : 'click', hasHistory: false }));

export const WhosPlaying = ({ people }: { people: Person[] }) => <AppWhosPlaying people={summaries(people)} />;
export const NewPerson = ({ name, email }: { name: string; email?: string }) => <AppNewPerson adult={email !== undefined} name={name} email={email} />;
export const Scan = ({ opens }: { opens?: Person }) => <AppScan url={`https://bouncehou.se/${opens ? 'open' : 'join'}#an-example`} opens={opens?.name} />;
export { AdultOrChild, Message, TypeDigits } from '../../src/family/screens';

/** When these stories are, so that "today" stays today. */
const NOW = new Date(2026, 10, 14, 17).getTime();

/** `people`: those being added are not in the family yet. `start`: whose each profile starts as, by the two names. */
export function MatchProfiles({ people, profiles, start = {} }: { people: Person[]; profiles: Person[]; start?: Record<string, string> }) {
  const known = people.filter((p) => !p.isNew).map((p, i) => ({ id: i + 1, name: p.name, avatar: p.avatar, color: p.color, isChild: !p.adult }));
  const children = people.filter((p) => p.isNew && !p.adult).map((p) => p.name);
  const keep = profiles.flatMap((profile, id): [number, Whose][] => {
    const name = start[profile.name];
    if (name === undefined) return [];
    return [[id, children.includes(name) ? { new: children.indexOf(name) } : 'you']];
  });
  const here = profiles.map((p, id) => ({ id, nickname: p.name, avatar: p.avatar, color: p.color, playedMs: NOW - p.hint!.daysAgo * 24 * 60 * 60_000, saves: p.hint!.saves, sites: (p.hint!.sites ?? []).map(([domain, min]): [string, number] => [domain, min * 60_000]) }));
  return <AppMatchProfiles you={known.length ? 1 : null} name={people[0]!.name} isAdmin people={known} profiles={here} start={{ children, keep }} now={NOW} />;
}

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

/** A page that says one thing. With `yes` it asks: on a phone already signed in, nothing happens until its owner presses. `no`: the way back, Cancel when it asks. */
export const Page = ({ title, children, yes, no = yes ? 'Cancel' : undefined, danger = false }: { title: string; children: ReactNode; yes?: string; no?: string; danger?: boolean }) => (
  <>
    <h1>{title}</h1>
    <p>{children}</p>
    {(yes || no) && (
      <div className="actions">
        {yes && <button type="button" className={danger ? 'secondary danger' : 'primary'}>{yes}</button>}
        {no && <button type="button" className="secondary">{no}</button>}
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
        <small>Can add and delete accounts.</small>
      </label>
      <button type="button" className="primary">Send invitation</button>
      <button type="button" className="secondary">Back</button>
    </form>
  </>
);

/** What an invitation's link opens, once signed in. */
export const Invited = ({ by, email }: { by: string; email: string }) => (
  <Page title={`Join ${by}’s family?`} yes="Join" no="Not now">
    You’ll join as {email}. You’ll see the family’s children and computers, and help look after them.
  </Page>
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
          <button type="button" className="secondary">{email ? `Don’t invite ${name}` : `Don’t add ${name}`}</button>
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
      {people.some((p) => p.name === you && p.admin) && <button type="button" className="link">Add a child</button>}
    </section>
    <section className="group" aria-label="Computers">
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
    </section>
  </>
);

/** A child's page, as an admin sees it: with a card once `person.card`, and otherwise the way to give them one. */
export const ChildPage = ({ person }: { person: Person }) => (
  <>
    <h1>{person.name}</h1>
    <form>
      <label>Name</label>
      <input readOnly aria-label="Name" value={person.name} />
      <button type="button" className="primary">Save name</button>
      <button type="button" className="secondary">Back</button>
    </form>
    {person.card ? (
      <>
        <div className="card" style={{ borderColor: person.color }}>
          <span aria-hidden="true">{person.avatar}</span>
          <Qr text={`card ${person.name}`} size={120} />
          <strong>{person.name}</strong>
        </div>
        <div className="actions">
          <button type="button" className="primary">Print the card</button>
          <button type="button" className="secondary">Make a new card</button>
          <button type="button" className="secondary">Click their name instead</button>
        </div>
        <p>A new card stops the old one on each computer once it is online.</p>
      </>
    ) : (
      <div className="actions">
        <button type="button" className="secondary">Start playing with a card</button>
        <p>Now {person.name} clicks their name. Brothers and sisters can click it too.</p>
      </div>
    )}
    <div className="actions">
      <button type="button" className="secondary danger">Remove {person.name}</button>
    </div>
  </>
);
