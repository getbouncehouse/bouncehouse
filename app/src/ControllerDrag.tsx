import { useEffect, useState, type PointerEvent, type ReactNode } from 'react';
import { setRoute, type PadSummary, type Route, type ToolbarState } from './api';
import { Avatar, useController } from './Controller';
import { openPanes, paneTitle } from './split';

interface Drag {
  pad: PadSummary;
  pointer: number;
  startX: number;
  startY: number;
  moving: boolean;
  x: number;
  y: number;
  over?: Route;
}

function Preview({ drag }: { drag: Drag }) {
  const { fill, family, auto } = useController(drag.pad);
  return (
    <div className="pad-preview" aria-hidden="true" style={{ left: drag.x, top: drag.y }}>
      <Avatar fill={fill} family={family ?? auto} />
      <strong className="pad-number" style={{ background: fill }}>{drag.pad.id + 1}</strong>
    </div>
  );
}

// Keep the pointer in the trusted toolbar even over a game's native webview.
// Only a press on our own controller card can start a move.
export function ControllerDrag({ state, enabled, children }: { state: ToolbarState | null; enabled: boolean; children: ReactNode }) {
  const [drag, setDrag] = useState<Drag>();
  const split = state?.split;
  const hidden = !!state && state.family.step !== 'none';
  const connected = !drag || state?.pads.some((pad) => pad.id === drag?.pad.id && pad.route === drag?.pad.route);
  const cancel = () => setDrag(undefined);
  useEffect(cancel, [enabled, hidden, split, connected]);
  useEffect(() => {
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  function start(e: PointerEvent<HTMLDivElement>) {
    if (!enabled || drag || e.button !== 0 || !e.isPrimary) return;
    const target = e.target as Element;
    if (target.closest('button,select,option')) return;
    const card = target.closest<HTMLElement>('[data-pad]');
    const pad = state?.pads.find((p) => String(p.id) === card?.dataset.pad);
    if (!pad) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ pad, pointer: e.pointerId, startX: e.clientX, startY: e.clientY, moving: false, x: e.clientX, y: e.clientY });
  }

  function track(e: PointerEvent<HTMLDivElement>, release: boolean) {
    if (!drag || !split || e.pointerId !== drag.pointer) return;
    const { clientX: x, clientY: y } = e;
    const moving = drag.moving || Math.hypot(x - drag.startX, y - drag.startY) >= 5;
    const doc = e.currentTarget.ownerDocument;
    const hit = doc.elementFromPoint ? doc.elementFromPoint(x, y) : e.target as Element;
    const part = hit?.closest<HTMLElement>('[data-pane], [data-route]');
    let over: Route | undefined;
    if (part && e.currentTarget.contains(part)) {
      const route = part.dataset.route;
      over = route === 'all' || route === 'off' ? route : openPanes(split).find((pane) => pane === part.dataset.pane);
    }
    if (release) {
      cancel();
      if (moving && connected && over && over !== drag.pad.route) void setRoute(drag.pad.id, over);
    } else if (moving) {
      setDrag({ ...drag, moving, over, x, y });
    }
  }

  return (
    <div className="parts" hidden={hidden} data-over={drag?.moving ? drag.over : undefined}
      onPointerDown={start} onPointerMove={(e) => track(e, false)} onPointerUp={(e) => track(e, true)}
      onLostPointerCapture={cancel} onPointerCancel={cancel}>
      {children}
      {drag?.moving && <Preview drag={drag} />}
      {drag?.moving && (
        <div className="drop-zones">
          {split !== 'one' && <span data-route="all" className={drag.over === 'all' ? 'target' : undefined}>All screens</span>}
          <span data-route="off" className={drag.over === 'off' ? 'target' : undefined}>Unassign</span>
        </div>
      )}
      {drag?.moving && drag.over && drag.over !== 'all' && drag.over !== 'off' && split && <span className="drop-label">Move to {paneTitle(split, drag.over)}</span>}
    </div>
  );
}
