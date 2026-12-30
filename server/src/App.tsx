import { useEffect, useRef, useState, type FormEvent } from 'react';
import logoDark from './brand/logo-dark.svg';
import logoLight from './brand/logo-light.svg';
import {
  continueWith,
  getProviders,
  getSession,
  isProvider,
  providerNames,
  sendCode,
  ShownError,
  signOut,
  verifyCode,
  type Provider,
  type Session,
} from './api.ts';
import { endErrand, takeErrand } from './errand.ts';
import { FamilyPages } from './Family.tsx';
import { ProviderIcon } from './ProviderIcon.tsx';

const arrivedFor = takeErrand();
/** Why someone is asked to sign in, when a link brought them. */
const REASONS = {
  join: 'Sign in to add this computer to your family.',
  invitation: 'Sign in to see your invitation. Any account works.',
  open: 'Sign in to open your profile.',
};

/** What a provider's callback reported in the address bar. */
function takeCallbackError() {
  const query = new URLSearchParams(location.search);
  history.replaceState(null, '', location.pathname);
  const provider = query.get('provider');
  return {
    failed: query.has('error'),
    /** The provider whose email address still needs a code. */
    confirming:
      query.get('error') === 'email_verification_required' && isProvider(provider)
        ? provider
        : null,
  };
}
const callback = takeCallbackError();

type Loaded = { session: Session | null; providers: Provider[] };

export function App() {
  const [errand, setErrand] = useState(arrivedFor);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [confirming, setConfirming] = useState(callback.confirming);
  const [email, setEmail] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const codeInput = useRef<HTMLInputElement>(null);

  async function act(label: string, action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (error) {
      setError(error instanceof ShownError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy('');
    }
  }
  const load = async () => {
    const [session, providers] = await Promise.all([getSession(), getProviders()]);
    setLoaded({ session, providers });
    return session;
  };
  useEffect(() => {
    void act('load', async () => {
      const session = await load();
      if (session && callback.confirming)
        setError(
          `You are signed in, but ${providerNames[callback.confirming]} is not connected because it uses a different email address.`,
        );
      else if (callback.failed && !callback.confirming)
        setError('That sign-in did not finish. Try again, or use your email instead.');
    });
    // The back button can restore this page still waiting on a provider.
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    addEventListener('pageshow', restored);
    return () => removeEventListener('pageshow', restored);
  }, []);
  useEffect(() => {
    if (codeSent) codeInput.current?.focus();
  }, [codeSent]);

  const send = () =>
    act('send', async () => {
      await sendCode(email.trim());
      setCode('');
      setCodeSent(true);
    });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!codeSent) return void send();
    void act('verify', async () => {
      await verifyCode(email.trim(), code.replace(/\D/g, ''));
      // The address is proven now, so the provider can be joined to it.
      if (confirming) return continueWith(confirming);
      await load();
      setCodeSent(false);
      setCode('');
    });
  }
  const startOver = () => {
    setConfirming(null);
    setCodeSent(false);
    setCode('');
    setError('');
  };

  return (
    <main aria-busy={busy !== ''}>
      <picture>
        <source srcSet={logoDark} media="(prefers-color-scheme: dark)" />
        <img className="logo" src={logoLight} alt="Bounce House Browser" />
      </picture>
      {content()}
      <p className="error" role="alert">
        {error}
      </p>
    </main>
  );

  function content() {
    if (!loaded)
      return busy ? (
        <p role="status">Loading…</p>
      ) : (
        <button className="primary" onClick={() => void act('load', load)}>
          Try again
        </button>
      );
    if (loaded.session)
      return (
        <>
          <FamilyPages
            errand={errand}
            onErrandDone={() => {
              endErrand();
              setErrand(null);
            }}
            act={act}
            busy={busy !== ''}
          />
          <p className="signed-in address">Signed in as {loaded.session.user.email}</p>
          <button
            className="secondary"
            disabled={!!busy}
            onClick={() =>
              void act('signout', async () => {
                await signOut();
                startOver();
                await load();
              })
            }
          >
            {busy === 'signout' ? 'Signing out…' : 'Sign out'}
          </button>
        </>
      );
    if (codeSent)
      return (
        <>
          <h1>Check your email</h1>
          <p>
            We sent a code to <strong className="address">{email.trim()}</strong>. It works for 10
            minutes.
          </p>
          <form onSubmit={submit}>
            <label htmlFor="code">6-digit code</label>
            <input
              ref={codeInput}
              id="code"
              className="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <button className="primary" disabled={!!busy}>
              {busy === 'verify' ? 'Checking…' : 'Continue'}
            </button>
          </form>
          <div className="links">
            <button className="link" disabled={!!busy} onClick={() => void send()}>
              Send a new code
            </button>
            <button className="link" disabled={!!busy} onClick={startOver}>
              Start over
            </button>
          </div>
        </>
      );
    const emailForm = (
      <form onSubmit={submit}>
        <label htmlFor="email">Email</label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <button className="primary" disabled={!!busy}>
          {busy === 'send' ? 'Sending…' : 'Email me a code'}
        </button>
      </form>
    );
    if (confirming)
      return (
        <>
          <h1>Confirm your email</h1>
          <p>
            Enter the email address on your {providerNames[confirming]} account and we’ll send a
            code. You only do this once.
          </p>
          {emailForm}
          <div className="links">
            <button className="link" disabled={!!busy} onClick={startOver}>
              Sign in another way
            </button>
          </div>
        </>
      );
    return (
      <>
        <h1>Parent sign-in</h1>
        <p>{errand ? REASONS[errand.kind] : 'Accounts are for parents. Kids don’t need one.'}</p>
        {loaded.providers.length > 0 && (
          <>
            <div className="providers">
              {loaded.providers.map((id) => (
                <button
                  key={id}
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => void act(id, () => continueWith(id))}
                >
                  <ProviderIcon provider={id} />
                  {busy === id ? `Opening ${providerNames[id]}…` : `Continue with ${providerNames[id]}`}
                </button>
              ))}
            </div>
            <p className="or">or</p>
          </>
        )}
        {emailForm}
      </>
    );
  }
}
