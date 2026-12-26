import { useEffect, useRef } from 'react';
import type { SplitName } from './api';
import { SPLITS, screensText, type Split } from './split';

/** A split as a small window. */
function Thumb({ split, width }: { split: Split; width: number }) {
  const height = Math.round(width * 0.64);
  return (
    <svg width={width} height={height} aria-hidden="true">
      {split.panes.map(([x, y, w, h], i) => (
        <rect key={i} x={x * width + 1.5} y={y * height + 1.5} width={w * width - 3} height={h * height - 3} rx={3} fill="currentColor" />
      ))}
    </svg>
  );
}

interface ScreensPanelProps {
  split: SplitName;
  onPick: (split: SplitName) => void;
  /** `refocus`: closed from inside, so the keyboard goes back to the toolbar. */
  onClose: (refocus: boolean) => void;
}

/**
 * The panel that picks how the window is split: a row for each number of
 * screens, with every way to split that many. It fills a webview of its own,
 * over the panes, and closes when that loses the keyboard.
 */
export function ScreensPanel({ split, onPick, onClose }: ScreensPanelProps) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => root.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose(true);
    const onBlur = () => onClose(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [onClose]);
  return (
    <main ref={root} className="screens-panel" role="dialog" aria-label="Screens">
      {[...new Set(SPLITS.map((s) => s.screens))].map((screens) => (
        <div key={screens} className="screens-row" role="group" aria-label={screensText(screens)}>
          <strong>{screensText(screens)}</strong>
          {SPLITS.filter((s) => s.screens === screens).map((s) => (
            <button key={s.name} type="button" aria-label={s.label} title={s.label} aria-pressed={s.name === split} onClick={() => onPick(s.name)}>
              <Thumb split={s} width={72} />
            </button>
          ))}
        </div>
      ))}
    </main>
  );
}
