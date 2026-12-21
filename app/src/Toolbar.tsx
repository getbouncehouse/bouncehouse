import { useCallback, useEffect, useRef, useState } from 'react';
import { displayAddress } from './address';
import {
  addApp,
  getState,
  navigate,
  pageTitle,
  onState,
  paneHistory,
  removeApp,
  setProfile,
  setRoute,
  type PadSummary,
  type PaneName,
  type PaneState,
  type Route,
  type ToolbarState,
} from './api';

const ROUTES: { route: Route; label: string; title: string }[] = [
  { route: 'left', label: 'L', title: 'Left pane' },
  { route: 'both', label: 'Both', title: 'Both panes' },
  { route: 'right', label: 'R', title: 'Right pane' },
  { route: 'off', label: 'Off', title: 'No pane' },
];

/** Whose pane this is: the profile's avatar ringed in its color. Both can be changed here. */
function ProfileChip({ pane, color, avatar }: { pane: PaneName; color: string; avatar: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The native event: it fires once the picker closes, React's on every drag.
    const input = picker.current!;
    const commit = () => void setProfile(pane, { color: input.value }).catch(() => {});
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [pane]);
  const commitAvatar = () => {
    if (draft !== null && draft !== avatar) void setProfile(pane, { avatar: draft }).catch(() => {});
    setDraft(null);
  };
  return (
    <span className="profile" style={{ borderColor: color }}>
      <input
        className="avatar"
        aria-label={`${pane} player avatar`}
        title="Avatar: any one character"
        value={draft ?? avatar}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={commitAvatar}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(null);
        }}
      />
      <input ref={picker} type="color" aria-label={`${pane} player color`} title="Color" defaultValue={color} key={color} />
    </span>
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

function AddressBar({ pane, state, onPrompt }: { pane: PaneName; state: PaneState | null; onPrompt: (prompt: Prompt) => void }) {
  const url = state?.url ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = draft ?? displayAddress(url);
  return (
    <form
      className={`address${error ? ' address-error' : ''}`}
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
      {state && <ProfileChip pane={pane} color={state.color} avatar={state.avatar} />}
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
  // A question about a page the pane has since left is no longer a question.
  const asked = prompt && state ? state[prompt.pane] : null;
  if (prompt && asked && (prompt.kind === 'allow' ? asked.offered : asked.app !== null)) {
    return <PromptBar prompt={prompt} state={asked} onClose={close} />;
  }
  return (
    <header className="toolbar">
      <AddressBar pane="left" state={state?.left ?? null} onPrompt={setPrompt} />
      <div className="pads" aria-label="Controllers">
        {state && state.pads.length === 0 && <span className="hint">Connect a controller</span>}
        {state?.pads.map((pad) => <PadChip key={pad.id} pad={pad} />)}
      </div>
      <AddressBar pane="right" state={state?.right ?? null} onPrompt={setPrompt} />
    </header>
  );
}
