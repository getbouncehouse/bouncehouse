import { useEffect, useRef, useState } from 'react';
import { displayAddress } from './address';
import {
  addApp,
  getState,
  navigate,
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

/** Provisional: adds the pane's page as an app, or removes the app it is in. */
function AppToggle({ pane, state }: { pane: PaneName; state: PaneState }) {
  const [error, setError] = useState<string | null>(null);
  const { app } = state;
  const toggle = () => {
    if (app !== null && !window.confirm(`Remove “${app}” and everything it saved?`)) return;
    (app === null ? addApp(pane) : removeApp(pane)).then(
      () => setError(null),
      (e: unknown) => setError(String(e)),
    );
  };
  return (
    <button
      type="button"
      className={`icon${app !== null ? ' on' : ''}`}
      disabled={app === null && !state.can_add}
      aria-pressed={app !== null}
      title={error ?? (app !== null ? `App: ${app}. Remove it` : 'Add this page as an app')}
      onClick={toggle}
    >
      {app !== null ? '★' : '☆'}
    </button>
  );
}

function AddressBar({ pane, state }: { pane: PaneName; state: PaneState | null }) {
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
      {state && <AppToggle pane={pane} state={state} />}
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
  return (
    <header className="toolbar">
      <AddressBar pane="left" state={state?.left ?? null} />
      <div className="pads" aria-label="Controllers">
        {state && state.pads.length === 0 && <span className="hint">Connect a controller</span>}
        {state?.pads.map((pad) => <PadChip key={pad.id} pad={pad} />)}
      </div>
      <AddressBar pane="right" state={state?.right ?? null} />
    </header>
  );
}
