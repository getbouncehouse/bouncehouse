import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ReactNode } from 'react';
import { approveUpdate, restartToUpdate, toggleScreens, type ToolbarState } from './api';
import { screensText, splitOf } from './split';

/** Whose window buttons: a Mac draws its own over the left of the title bar; elsewhere the title bar has them. */
export type Platform = 'mac' | 'windows';

export const thisPlatform = (): Platform => (/Macintosh/.test(navigator.userAgent) ? 'mac' : 'windows');

const act = (action: 'minimize' | 'toggleMaximize' | 'close') => () => void getCurrentWindow()[action]();

/** A newer version of the app: a press downloads it, and once it is ready another restarts into it. */
function UpdateButton({ update }: { update: NonNullable<ToolbarState['update']> }) {
  const [text, title, press] = {
    available: ['Update', `Bounce House ${update.version} is out. Click to download it; it installs when you close Bounce House.`, approveUpdate],
    downloading: ['Updating…', `Downloading Bounce House ${update.version}`, undefined],
    ready: ['Restart to update', `Bounce House ${update.version} is ready. It installs when you close Bounce House, or click to restart now.`, restartToUpdate],
  }[update.status] as [string, string, (() => Promise<void>) | undefined];
  return (
    // A failure to install shows as a problem, so nothing is said here.
    <button type="button" className="update" title={title} disabled={!press} onClick={() => void press?.().catch(() => {})}>
      {text}
    </button>
  );
}

/** The window's title bar, which drags it. Its controls sit at the right, after `children`. */
export function Titlebar({ state, platform, children }: { state: ToolbarState | null; platform: Platform; children?: ReactNode }) {
  return (
    <div className={`titlebar ${platform}`} data-tauri-drag-region="deep">
      <span className="titlebar-name">Bounce House</span>
      {children}
      {state?.update && <UpdateButton update={state.update} />}
      {state && (
        <button
          type="button"
          className="screens-button"
          title={splitOf(state.split).label}
          aria-haspopup="dialog"
          aria-expanded={state.screens}
          // On the press: it takes the keyboard from an open panel, which closes it, and the app tells the two apart by time.
          onPointerDown={(event) => event.button === 0 && void toggleScreens()}
          onClick={(event) => event.detail === 0 && void toggleScreens()}
        >
          {screensText(splitOf(state.split).screens)}
          <span aria-hidden="true">▾</span>
        </button>
      )}
      {platform === 'windows' && (
        <span className="window-buttons">
          <button type="button" aria-label="Minimize" title="Minimize" onClick={act('minimize')}>
            <svg viewBox="0 0 10 10"><path d="M0 5.5h10" /></svg>
          </button>
          <button type="button" aria-label="Maximize or restore" title="Maximize or restore" onClick={act('toggleMaximize')}>
            <svg viewBox="0 0 10 10"><path d="M.5.5h9v9h-9z" /></svg>
          </button>
          <button type="button" className="close" aria-label="Close" title="Close" onClick={act('close')}>
            <svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" /></svg>
          </button>
        </span>
      )}
    </div>
  );
}
