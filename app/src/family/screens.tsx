// The screens of a family's computer: joining one, and "Who's playing?".
// Each shows what it is given and says what was pressed; Family.tsx decides.
import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import encodeQR from 'qr';
import type { ProfileSummary } from '../api';

/** A QR code, big enough that a phone reads it from the couch. */
export function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const rows = encodeQR(text, 'raw', { border: 2 });
  const path = rows.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg className="qr" role="img" aria-label="QR code" width={size} height={size} viewBox={`0 0 ${rows.length} ${rows.length}`} shapeRendering="crispEdges">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export const Face = ({ avatar, color }: { avatar: string; color: string }) => (
  <span className="face" style={{ borderColor: color }} aria-hidden="true">
    {avatar}
  </span>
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
const Lock = ({ opens }: { opens: 'phone' | 'card' }) => (
  <span className="lock" role="img" aria-label={opens === 'phone' ? 'Locked: opens with a phone' : 'Locked: opens with a QR code'}>
    <span>🔒</span>
    {opens === 'phone' ? <span>📱</span> : <QrIcon />}
  </span>
);

export const WhosPlaying = ({ people, error, busy = false, onPick, onAdd }: { people: ProfileSummary[]; error?: string | null; busy?: boolean; onPick?: (person: ProfileSummary) => void; onAdd?: () => void }) => (
  <div className="family center">
    <h3>Who’s playing?</h3>
    <div className="people">
      {people.map((person) => (
        <button key={person.id} type="button" className="person" disabled={busy} onClick={() => onPick?.(person)}>
          <Face {...person} />
          <strong>{person.nickname}</strong>
          {person.opens !== 'click' && <Lock opens={person.opens} />}
        </button>
      ))}
    </div>
    {error && <p className="wrong" role="alert">{error}</p>}
    <button type="button" className="add-profile" onClick={onAdd}>+ Add new profile</button>
  </div>
);

/** The first question of "Add new profile". */
export const AdultOrChild = ({ onPick, onCancel }: { onPick?: (adult: boolean) => void; onCancel?: () => void }) => (
  <div className="family center">
    <h3>Who is the new profile for?</h3>
    <div className="branches">
      <button type="button" onClick={() => onPick?.(false)}>
        <strong>A child</strong>
        <small>Plays here once an adult says yes</small>
      </button>
      <button type="button" onClick={() => onPick?.(true)}>
        <strong>An adult</strong>
        <small>Gets an invitation by email</small>
      </button>
    </div>
    <button type="button" className="plain" onClick={onCancel}>Cancel</button>
  </div>
);

/** What it then asks. An adult has an email address to be invited at. */
export function NewProfile({ adult, name: startName = '', email: startEmail = '', error, busy = false, onAsk, onBack }: {
  adult: boolean;
  name?: string;
  email?: string;
  error?: string | null;
  busy?: boolean;
  onAsk?: (name: string, email: string | null) => void;
  onBack?: () => void;
}) {
  const [name, setName] = useState(startName);
  const [email, setEmail] = useState(startEmail);
  const ask = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() && (!adult || email.trim())) onAsk?.(name.trim(), adult ? email.trim() : null);
  };
  return (
    <div className="family center">
      <h3>{adult ? 'New adult’s profile' : 'New child’s profile'}</h3>
      <p>We’ll email the adults to ask.</p>
      <form className="ask-form" onSubmit={ask}>
        <input aria-label="Name" placeholder="Name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
        {adult && <input aria-label="Email" placeholder="Email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />}
        {error && <p className="wrong" role="alert">{error}</p>}
        <span>
          <button type="button" className="plain" onClick={onBack}>Back</button>
          <button type="submit" className="plain strong" disabled={busy}>Ask</button>
        </span>
      </form>
    </div>
  );
}

/** `opens`: whose profile the code opens. Without it, the code joins the computer to a family. `url`: null until the server has answered. */
export const Scan = ({ url, opens, onCancel }: { url: string | null; opens?: string; onCancel?: () => void }) => (
  <div className="family center">
    <div className="scan">
      {url === null ? <span className="qr waiting" role="status" aria-label="Getting a QR code" /> : <Qr text={url} />}
      <div>
        <h3>{opens ? `Open ${opens}’s profile` : 'Scan with your phone'}</h3>
        <p>{opens ? 'Scan with a phone that is signed in to this family.' : 'Your phone will ask you to sign in.'}</p>
        <button type="button" className="plain" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  </div>
);

/** Asks for the two digits on the phone. The second one sends them. */
export function TypeDigits({ typed = '', onDigits, onCancel }: { typed?: string; onDigits?: (digits: string) => void; onCancel?: () => void }) {
  const [digits, setDigits] = useState([typed[0] ?? '', typed[1] ?? '']);
  const type = (at: number, box: HTMLInputElement) => {
    // The last one typed, so that typing over a digit replaces it.
    const digit = box.value.replace(/\D/g, '').slice(-1);
    const next = digits.map((old, i) => (i === at ? digit : old));
    setDigits(next);
    if (!digit) return;
    if (at === 0) (box.nextElementSibling as HTMLInputElement | null)?.focus();
    if (next.every(Boolean)) onDigits?.(next.join(''));
  };
  const back = (at: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && at === 1 && !digits[1]) (event.currentTarget.previousElementSibling as HTMLInputElement | null)?.focus();
  };
  return (
    <div className="family center">
      <h3>Type the number on your phone</h3>
      <div className="digits" role="group" aria-label="The number on your phone">
        {digits.map((digit, i) => (
          <input
            key={i}
            inputMode="numeric"
            autoComplete="off"
            autoFocus={i === 0 && onDigits !== undefined}
            aria-label={i === 0 ? 'First digit' : 'Second digit'}
            value={digit}
            onFocus={(event) => event.target.select()}
            onChange={(event) => type(i, event.target)}
            onKeyDown={(event) => back(i, event)}
          />
        ))}
      </div>
      <button type="button" className="plain" onClick={onCancel}>Cancel</button>
    </div>
  );
}

export const Message = ({ title, children, action, onAction, onCancel }: { title: string; children?: ReactNode; action?: string; onAction?: () => void; onCancel?: () => void }) => (
  <div className="family center" role="status">
    <h3>{title}</h3>
    {children && <p>{children}</p>}
    {(action || onCancel) && (
      <span className="answers">
        {onCancel && <button type="button" className="plain" onClick={onCancel}>Cancel</button>}
        {action && <button type="button" className="plain strong" onClick={onAction}>{action}</button>}
      </span>
    )}
  </div>
);
