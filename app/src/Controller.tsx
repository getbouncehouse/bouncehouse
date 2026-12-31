import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { onPadPress, setPadAppearance, type PadSummary } from './api';

const families = ['Xbox 360', 'Xbox One', 'Xbox Series', 'DualShock 4', 'DualSense', 'Switch Pro', 'Generic'] as const;
type Family = typeof families[number];
const colors = { Blue: '#2676cf', Coral: '#d34442', Green: '#16815e', Violet: '#8050cb', Gold: '#b26708', Slate: '#515b70' };

export function detectFamily(pad: PadSummary): Family {
  const model = pad.identity?.split('-').slice(1, 3).join(':');
  if (model === '045e:0000' || model === '045e:028e' || model === '045e:02a1' || /360/i.test(pad.name)) return 'Xbox 360';
  if (model === '045e:0b13' || model === '045e:0b12' || /xbox series/i.test(pad.name)) return 'Xbox Series';
  if (/^045e:(02d1|02dd|02e0|02ea|02fd|0b20)$/.test(model ?? '') || /xbox one/i.test(pad.name)) return 'Xbox One';
  if (/dualsense/i.test(pad.name)) return 'DualSense';
  if (/dualshock/i.test(pad.name)) return 'DualShock 4';
  if (/switch pro/i.test(pad.name)) return 'Switch Pro';
  return 'Generic';
}

const Pressed = createContext<ReadonlySet<number>>(new Set());
export function ControllerActivity({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(new Set<number>());
  useEffect(() => {
    const timers = new Map<number, number>();
    let live = true;
    const stop = onPadPress((id) => {
      if (!live) return;
      window.clearTimeout(timers.get(id));
      timers.set(id, window.setTimeout(() => {
        timers.delete(id);
        setActive(new Set(timers.keys()));
      }, 700));
      setActive(new Set(timers.keys()));
    });
    return () => {
      live = false;
      stop.then((unlisten) => unlisten());
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);
  return <Pressed.Provider value={active}>{children}</Pressed.Provider>;
}

// The same pad can appear in every pane. Keep copies in sync even if
// webview storage is unavailable.
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useController(pad: PadSummary) {
  const key = 'controller/' + (pad.identity ?? 'slot/' + pad.name + '/' + pad.id);
  const value = useSyncExternalStore(subscribe, () => {
    if (memory.has(key)) return memory.get(key)!;
    try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
  });
  const [shape, tint] = value.split('|');
  const family = families.find((name) => name === shape);
  const color = Object.keys(colors).find((name) => name === tint);
  function save(shape: string, tint: string) {
    const next = shape + '|' + tint;
    memory.set(key, next);
    try { localStorage.setItem(key, next); } catch { /* Keep the choice for this run. */ }
    listeners.forEach((listener) => listener());
  }
  const active = useContext(Pressed).has(pad.id);
  const auto = detectFamily(pad);
  const fill = color ? colors[color as keyof typeof colors] : Object.values(colors)[pad.id % 4];
  return { active, auto, family, color, fill, save };
}

export function CheckAppearance({ pad }: { pad: PadSummary }) {
  const { family, auto, fill } = useController(pad);
  useEffect(() => { void setPadAppearance(pad.id, family ?? auto, fill); }, [pad.id, family, auto, fill]);
  return null;
}

export function Avatar({ family, fill }: { family: Family; fill: string }) {
  const generic = family === 'Generic';
  const sony = family === 'DualSense' || family === 'DualShock 4';
  const classic = family === 'Xbox 360';
  const nintendo = family === 'Switch Pro';
  const body = generic ? 'M19 11H61A18 18 0 1 1 47 41H33A18 18 0 1 1 19 11Z'
    : nintendo ? 'M16 7H64L74 18L79 51L71 58L55 42H25L9 58L1 51L6 18Z'
    : sony ? 'M21 10Q10 10 7 27L2 48Q1 60 11 58L26 42H54L69 58Q79 60 78 48L73 27Q70 10 59 10Z'
    : classic ? 'M19 8Q40 15 61 8Q74 6 78 44Q81 65 65 54L55 42Q40 37 25 42L15 54Q-1 65 2 44Q6 6 19 8Z'
    : 'M18 9H62Q73 9 76 31L79 49Q78 63 67 55L55 42H25L13 55Q2 63 1 49L4 31Q7 9 18 9Z';
  return (
    <svg className="avatar-pad" viewBox="0 0 80 62" aria-label={family} role="img">
      <path d="M12 14L15 6L28 5L30 12M50 12L52 5L65 6L68 14" fill="#252737" />
      <path d={body} fill={fill} stroke="#111827" strokeOpacity=".4" strokeWidth="1.5" />
      {family === 'DualSense' && <path d="M9 34Q40 56 71 34L55 45H25Z" fill="#161928" />}
      {sony && <rect x="29" y="13" width="22" height="13" rx="3" fill="#202331" />}
      {!generic && [sony ? [29, 36] : [18, 22], [51, 36]].map(([cx, cy]) => (
        <circle key={cx} cx={cx} cy={cy} r="6.5" fill="#171a28" stroke="#ffffff80" strokeWidth="1.5" />
      ))}
      <path transform={generic ? 'translate(18 28)' : sony ? 'translate(18 22)' : 'translate(29 36)'} d="M-2 -7H2V-2H7V2H2V7H-2V2H-7V-2H-2Z" fill="#151925" stroke="#ffffff80" />
      {[[62, 16], [68, 22], [62, 28], [56, 22]].map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="3" stroke="#171a28" fill={nintendo ? '#242735' : sony ? '#fafafa' : ['#ffdc4b', '#ff7774', '#78ec9b', '#76ceff'][i]} />
      ))}
    </svg>
  );
}

export function Appearance({ pad }: { pad: PadSummary }) {
  const { auto, family, color, fill, save } = useController(pad);
  const scope = pad.identity?.startsWith('device-') ? 'Device' : 'Slot';
  return (
    <div className="appearance">
      <Avatar family={family ?? auto} fill={fill} />
      <div>
        <select aria-label="Controller family" value={family ?? ''} onChange={(e) => save(e.target.value, color ?? '')}>
          <option value="">Auto ({auto})</option>
          {families.map((name) => <option key={name}>{name}</option>)}
        </select>
        <select aria-label="Controller color" value={color ?? ''} onChange={(e) => save(family ?? '', e.target.value)}>
          <option value="">Auto color</option>
          {Object.keys(colors).map((name) => <option key={name}>{name}</option>)}
        </select>
        <small title={pad.name}>{scope} preference</small>
      </div>
    </div>
  );
}
