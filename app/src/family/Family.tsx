// A family's computer, from the app's state: the screens for joining one,
// which cover the panes, and what a pane with nobody in it shows.
import { useEffect, useState } from 'react';
import {
  askToOpen, cancelJoining, cancelOpening, finishJoining, requestProfile, sendDigits, showCard, startJoining, switchProfile,
  type FamilyState, type PaneName, type ProfileSummary, type ToolbarState,
} from '../api';
import { MatchProfiles } from './MatchProfiles';
import { AdultOrChild, Message, NewProfile, Scan, TypeDigits, WhosPlaying } from './screens';
import { ShowCard } from './ShowCard';

const cancel = () => void cancelJoining();
const again = () => void startJoining();

const FAILED = {
  ended: ['That code ran out', 'Codes work for 10 minutes.', 'Show a new QR code'],
  wrong: ['That’s not the number', 'Scan again to get a new one.', 'Show a new QR code'],
  offline: ['Can’t reach Bounce House', 'Setting up a family needs the internet.', 'Try again'],
  refused: ['That didn’t work', null, 'Show a new QR code'],
} as const;

/** Joining a family, over the whole window. */
export function Joining({ family }: { family: Exclude<FamilyState, { step: 'none' }> }) {
  switch (family.step) {
    case 'starting':
      return <Scan url={null} onCancel={cancel} />;
    case 'scan':
      return <Scan url={family.url} onCancel={cancel} />;
    case 'digits':
      return <TypeDigits onDigits={(digits) => void sendDigits(digits)} onCancel={cancel} />;
    case 'checking':
      return family.waiting ? <Message title="Almost there" onCancel={cancel}>Waiting for the internet.</Message> : <Message title="Checking the number…" />;
    case 'match':
      return <MatchProfiles {...family} onFinish={(children, keep) => void finishJoining(children, keep)} onCancel={cancel} />;
    case 'finishing':
      return family.waiting ? <Message title="Almost there">Waiting for the internet to finish.</Message> : <Message title="Setting up your family…" />;
    case 'failed': {
      const [title, text, action] = FAILED[family.why];
      return <Message title={title} action={action} onAction={again} onCancel={cancel}>{text ?? family.message}</Message>;
    }
    case 'left':
      return <Message title="This computer left the family" action="Start playing" onAction={cancel}>An adult removed it. Everyone’s profiles, saves and sign-ins are gone from it.</Message>;
  }
}

/** What a pane with nobody in it is in the middle of. */
type Asking = { is: 'who' } | { is: 'card'; person: ProfileSummary } | { is: 'kind' } | { is: 'new'; adult: boolean } | { is: 'asked'; name: string; adult: boolean };

/** A pane with nobody in it. */
export function Empty({ pane, state }: { pane: PaneName; state: ToolbarState }) {
  const [asking, setAsking] = useState<Asking>({ is: 'who' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { opening } = state[pane];
  const go = (next: Asking) => {
    setError(null);
    setAsking(next);
  };
  const who = () => go({ is: 'who' });
  // The card's owner is gone, or clicks their name now.
  const card = asking.is === 'card' && state.profiles.some((p) => p.id === asking.person.id && p.opens === 'card');
  useEffect(() => {
    if (asking.is === 'card' && !card) who();
  }, [asking, card]);

  if (opening) {
    const name = state.profiles.find((p) => p.id === opening.profile)?.nickname ?? 'This';
    if (opening.error !== null) {
      return <Message title={`${name}’s profile didn’t open`} action="Try again" onAction={() => void askToOpen(pane, opening.profile)} onCancel={() => void cancelOpening(pane)}>{opening.error}</Message>;
    }
    return <Scan url={opening.url} opens={name} onCancel={() => void cancelOpening(pane)} />;
  }
  switch (asking.is) {
    case 'card':
      return <ShowCard name={asking.person.nickname} onCard={(text) => showCard(pane, text)} onCancel={who} />;
    case 'kind':
      return <AdultOrChild onPick={(adult) => go({ is: 'new', adult })} onCancel={who} />;
    case 'new':
      return (
        <NewProfile
          adult={asking.adult}
          error={error}
          busy={busy}
          onBack={() => go({ is: 'kind' })}
          onAsk={(name, email) => {
            setBusy(true);
            setError(null);
            void requestProfile(name, email)
              .then(() => go({ is: 'asked', name, adult: asking.adult }), (e: unknown) => setError(String(e)))
              .finally(() => setBusy(false));
          }}
        />
      );
    case 'asked':
      return (
        <Message title="We asked the adults" action="OK" onAction={who}>
          {asking.adult ? `${asking.name} gets an invitation by email once one of them says yes.` : `${asking.name}’s profile shows up here once one of them says yes.`}
        </Message>
      );
    case 'who':
      return (
        <WhosPlaying
          people={state.profiles}
          error={error}
          onAdd={() => go({ is: 'kind' })}
          onPick={(person) => {
            if (person.opens === 'card') return go({ is: 'card', person });
            setError(null);
            const opened = person.opens === 'phone' ? askToOpen(pane, person.id) : switchProfile(pane, person.id);
            void opened.catch((e: unknown) => setError(String(e)));
          }}
        />
      );
  }
}
