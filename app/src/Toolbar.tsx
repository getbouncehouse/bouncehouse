import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { displayAddress } from './address';
import { chipTitle, nicknameEdit, paneProfile, panesOn, sharesProfile } from './profiles';
import { ISSUES, TEMPORARY_TITLE, copyText, noticeTitle, padsHint } from './report';
import {
  addApp,
  addProfile,
  copyDetails,
  getState,
  navigate,
  openIssueSearch,
  pageTitle,
  onState,
  paneHistory,
  removeApp,
  setProfile,
  setRoute,
  showReport,
  switchProfile,
  type PadSummary,
  type PaneName,
  type PaneState,
  type Problem,
  type ProfileSummary,
  type Route,
  type ToolbarState,
} from './api';

const ROUTES: { route: Route; label: string; title: string }[] = [
  { route: 'left', label: 'L', title: 'Left pane' },
  { route: 'both', label: 'Both', title: 'Both panes' },
  { route: 'right', label: 'R', title: 'Right pane' },
  { route: 'off', label: 'Off', title: 'No pane' },
];

/** Whose pane this is: the profile's avatar ringed in its color, with its nickname. It opens the profile bar. */
function ProfileChip({ pane, profile, shared, temporary, onOpen }: { pane: PaneName; profile: ProfileSummary; shared: boolean; temporary: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={`profile${shared ? ' shared' : ''}${temporary ? ' temporary' : ''}`}
      style={{ color: profile.color }}
      aria-label={`${pane} pane player: ${profile.nickname}${temporary ? ', temporary' : ''}`}
      title={temporary ? `${TEMPORARY_TITLE} ${chipTitle(profile, shared)}` : chipTitle(profile, shared)}
      onClick={onOpen}
    >
      <span className="avatar">{profile.avatar}</span>
      <span className="nickname">{profile.nickname}</span>
    </button>
  );
}

/** A text field that saves when it is left or Enter is pressed, and Escape puts back. */
function EditField({ label, title, className, value, onSave }: { label: string; title: string; className: string; value: string; onSave: (draft: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className={className}
      aria-label={label}
      title={title}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => {
        if (draft !== null) onSave(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(null);
          event.stopPropagation();
        }
      }}
    />
  );
}

/**
 * Who a pane is: every profile to switch to, a new one to add, and the
 * current one's nickname, avatar and color to change. In place of the toolbar,
 * which cannot draw over the panes.
 */
function ProfileBar({ pane, state, onClose }: { pane: PaneName; state: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const current = paneProfile(state, pane);
  const run = (action: Promise<void>) => {
    setBusy(true);
    setError(null);
    void action.catch((e: unknown) => setError(String(e))).finally(() => setBusy(false));
  };
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The native event: it fires once the picker closes, React's on every drag.
    const input = picker.current;
    if (!input) return;
    const commit = () => run(setProfile(pane, { color: input.value }));
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [pane, current?.id]);
  return (
    <header className="toolbar profiles" role="dialog" aria-label={`${pane} pane player`}>
      <strong className="profiles-pane">{pane === 'left' ? '◧ Left pane' : '◨ Right pane'}</strong>
      <div className="profile-list" role="group" aria-label="Players">
        {state.profiles.map((profile) => (
          <button
            key={profile.id}
            type="button"
            className="player"
            style={{ borderColor: profile.color }}
            aria-pressed={profile.id === current?.id}
            disabled={busy}
            title={profile.id === current?.id ? `${profile.nickname} is in this pane` : `Switch this pane to ${profile.nickname}`}
            onClick={() => profile.id !== current?.id && run(switchProfile(pane, profile.id))}
          >
            <span>{profile.avatar}</span>
            <span className="nickname">{profile.nickname}</span>
            {panesOn(state, profile.id).map((on) => (
              <span key={on} className="on-pane" title={`In the ${on} pane`}>
                {on === 'left' ? 'L' : 'R'}
              </span>
            ))}
          </button>
        ))}
        <button type="button" className="player add" disabled={busy} title="A new player, with sign-ins and saves of their own, in this pane" onClick={() => run(addProfile(pane))}>
          ＋ Add a player
        </button>
      </div>
      {error ? (
        <span className="prompt-error" title={error}>
          {error}
        </span>
      ) : (
        current && (
          <span className="profile-edit" key={current.id}>
            <EditField
              className="nickname-field"
              label="Nickname"
              title="Nickname"
              value={current.nickname}
              onSave={(draft) => {
                const nickname = nicknameEdit(draft, current.nickname);
                if (nickname !== null) run(setProfile(pane, { nickname }));
              }}
            />
            <EditField
              className="avatar-field"
              label="Avatar"
              title="Avatar: any one character"
              value={current.avatar}
              onSave={(draft) => draft !== current.avatar && run(setProfile(pane, { avatar: draft }))}
            />
            <input ref={picker} type="color" aria-label="Color" title="Color" defaultValue={current.color} key={current.color} />
          </span>
        )
      )}
      <button type="button" autoFocus onClick={onClose}>
        Done
      </button>
    </header>
  );
}

/** Which question the toolbar is asking, about which pane's page. */
interface Prompt {
  pane: PaneName;
  kind: 'allow' | 'stop';
  title: string;
}

/** Whether this pane's page saves to Bounce House: a warning while it has asked and nobody agreed. */
function SaveChip({ pane, state, onPrompt }: { pane: PaneName; state: PaneState; onPrompt: (prompt: Prompt) => void }) {
  const { app } = state;
  if (app !== null) {
    return (
      <button type="button" className="save" title={`“${app}” saves progress in Bounce House`} onClick={() => onPrompt({ pane, kind: 'stop', title: app })}>
        💾 Saving
      </button>
    );
  }
  if (!state.offered) return null;
  const ask = () =>
    void pageTitle(pane).then(
      (title) => onPrompt({ pane, kind: 'allow', title }),
      () => {},
    );
  return (
    <button type="button" className="save warn" title="This page has asked to save progress in Bounce House" onClick={ask}>
      ⚠ Not saving
    </button>
  );
}

/** The question, in place of the toolbar: it cannot draw over the panes. */
function PromptBar({ prompt, state, onClose }: { prompt: Prompt; state: PaneState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const allow = prompt.kind === 'allow';
  const page = `“${prompt.title}”${state.origin ? ` (${state.origin})` : ''}`;
  const headline = allow ? 'Progress on this page isn’t being saved to Bounce House.' : `${page} saves your progress in Bounce House.`;
  const detail = allow
    ? `${page} has asked to save it here. A parent needs to allow this. The page will see each player’s avatar and color, never a name or contact info. It reloads to turn this on.`
    : 'It sees each player’s avatar and color, never a name or contact info. Stopping is for a parent: it deletes everything this page saved, for every player.';
  const act = () =>
    void (allow ? addApp(prompt.pane) : removeApp(prompt.pane)).then(onClose, (e: unknown) => setError(String(e)));
  return (
    <header className="toolbar prompt" role="alertdialog" aria-label={headline}>
      <div className="prompt-text">
        <strong>{headline}</strong>
        <span className={error ? 'prompt-error' : undefined} title={error ?? detail}>
          {error ?? detail}
        </span>
      </div>
      <button type="button" className={allow ? 'primary' : 'danger'} onClick={act}>
        {allow ? 'I’m a parent, save progress' : 'I’m a parent, stop and delete saved progress'}
      </button>
      <button type="button" autoFocus onClick={onClose}>
        {allow ? 'Not now' : 'Close'}
      </button>
    </header>
  );
}

/** One problem, for a parent: what isn't working, what still does, and what to do. */
function ProblemReport({ problem }: { problem: Problem }) {
  const details = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const search = (event: MouseEvent) => {
    event.preventDefault();
    void openIssueSearch(problem.code);
  };
  return (
    <article className="problem">
      <p>
        <strong>{problem.title}</strong> {problem.body}
      </p>
      <p>
        Go to{' '}
        <a href={problem.search} onClick={search}>
          {ISSUES}
        </a>{' '}
        and search for{' '}
        <a href={problem.search} onClick={search}>
          <code>{problem.code}</code>
        </a>
        . There may already be a fix. If not, open an issue and paste this:
      </p>
      <div className="details">
        <textarea ref={details} readOnly aria-label={`Details for ${problem.code}`} value={problem.details} rows={problem.details.split('\n').length} />
        <button type="button" onClick={() => void copyText(() => copyDetails(problem), details.current).then(setCopied)}>
          {copied === null ? 'Copy details' : copied ? 'Copied' : 'Selected: press Ctrl+C or ⌘C'}
        </button>
      </div>
    </article>
  );
}

/** What isn't working, in place of the toolbar, which grows taller to fit it while it shows. */
function ReportBar({ problems, onClose }: { problems: Problem[]; onClose: () => void }) {
  useEffect(() => {
    void showReport(true);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      void showReport(false);
    };
  }, [onClose]);
  return (
    <header className="toolbar report" role="dialog" aria-label="What isn’t working">
      <div className="problems">
        {problems.map((problem) => (
          <ProblemReport key={`${problem.code} ${problem.pane ?? ''}`} problem={problem} />
        ))}
      </div>
      <button type="button" autoFocus onClick={onClose}>
        Done
      </button>
    </header>
  );
}

interface AddressBarProps {
  pane: PaneName;
  state: PaneState | null;
  profile: ProfileSummary | null;
  /** Whether the other pane is on this profile too. */
  shared: boolean;
  onPrompt: (prompt: Prompt) => void;
  onProfiles: (pane: PaneName) => void;
}

function AddressBar({ pane, state, profile, shared, onPrompt, onProfiles }: AddressBarProps) {
  const url = state?.url ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = draft ?? displayAddress(url);
  return (
    <form
      className={`address${error ? ' address-error' : ''}`}
      style={{ borderBottomColor: profile?.color }}
      onSubmit={(event) => {
        event.preventDefault();
        navigate(pane, shown).then(
          () => {
            setDraft(null);
            setError(null);
            (document.activeElement as HTMLElement | null)?.blur();
          },
          (e: unknown) => setError(String(e)),
        );
      }}
    >
      {profile && <ProfileChip pane={pane} profile={profile} shared={shared} temporary={state?.temporary ?? false} onOpen={() => onProfiles(pane)} />}
      <button type="button" className="icon" title="Back" onClick={() => paneHistory(pane, 'back')}>
        ‹
      </button>
      <button type="button" className="icon" title="Reload" onClick={() => paneHistory(pane, 'reload')}>
        ↻
      </button>
      <input
        aria-label={`${pane} pane address`}
        placeholder={pane === 'left' ? 'Left pane: type an address' : 'Right pane: type an address'}
        spellCheck={false}
        value={shown}
        title={error ?? undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onFocus={(event) => event.target.select()}
        onBlur={() => {
          if (!error) setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setDraft(null);
            setError(null);
            event.currentTarget.blur();
          }
        }}
      />
      {state && <SaveChip pane={pane} state={state} onPrompt={onPrompt} />}
    </form>
  );
}

function PadChip({ pad }: { pad: PadSummary }) {
  return (
    <div className="pad" role="group" aria-label={pad.name}>
      <span className="pad-name" title={pad.name}>
        {pad.name}
      </span>
      <span className="segments">
        {ROUTES.map(({ route, label, title }) => (
          <button
            key={route}
            type="button"
            title={title}
            aria-pressed={pad.route === route}
            className={pad.route === route ? 'on' : undefined}
            onClick={() => setRoute(pad.id, route)}
          >
            {label}
          </button>
        ))}
      </span>
    </div>
  );
}

export function Toolbar() {
  const [state, setState] = useState<ToolbarState | null>(null);
  useEffect(() => {
    let live = true;
    const unlisten = onState((s) => live && setState(s));
    getState().then((s) => live && setState(s));
    return () => {
      live = false;
      unlisten.then((f) => f());
    };
  }, []);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const close = useCallback(() => setPrompt(null), []);
  const [picking, setPicking] = useState<PaneName | null>(null);
  const donePicking = useCallback(() => setPicking(null), []);
  const [reporting, setReporting] = useState(false);
  const doneReporting = useCallback(() => setReporting(false), []);
  // A question about a page the pane has since left is no longer a question.
  const asked = prompt && state ? state[prompt.pane] : null;
  if (prompt && asked && (prompt.kind === 'allow' ? asked.offered : asked.app !== null)) {
    return <PromptBar prompt={prompt} state={asked} onClose={close} />;
  }
  if (reporting && state && state.problems.length > 0) return <ReportBar problems={state.problems} onClose={doneReporting} />;
  if (picking && state) return <ProfileBar pane={picking} state={state} onClose={donePicking} />;
  const bar = (pane: PaneName) => (
    <AddressBar
      pane={pane}
      state={state?.[pane] ?? null}
      profile={state && paneProfile(state, pane)}
      shared={state !== null && sharesProfile(state)}
      onPrompt={setPrompt}
      onProfiles={setPicking}
    />
  );
  return (
    <header className="toolbar">
      {bar('left')}
      <div className="pads" aria-label="Controllers">
        {state && state.problems.length > 0 && (
          <button type="button" className="notice" title={noticeTitle(state.problems)} onClick={() => setReporting(true)}>
            ⚠ Show a grown-up
          </button>
        )}
        {state && state.pads.length === 0 && <span className="hint">{padsHint(state)}</span>}
        {state?.pads.map((pad) => <PadChip key={pad.id} pad={pad} />)}
      </div>
      {bar('right')}
    </header>
  );
}
