// Which core plays which game file. Only cores whose licenses allow a
// commercial product are listed: docs/specs/retro.md -> "Cores".
import cores from './cores.json';

export type CoreName = keyof typeof cores.sha256;

export interface System {
  id: 'nes' | 'gb' | 'gba';
  core: CoreName;
  /** Lowercase file extensions, without the dot. */
  extensions: readonly string[];
}

export const SYSTEMS: readonly System[] = [
  { id: 'nes', core: 'nestopia', extensions: ['nes'] },
  { id: 'gb', core: 'gambatte', extensions: ['gb', 'gbc'] },
  { id: 'gba', core: 'mgba', extensions: ['gba'] },
];

export const CORE_VERSION = cores.version;

/** Every extension the player opens, for a file picker's `accept`. */
export const ACCEPT = SYSTEMS.flatMap((s) => s.extensions.map((e) => `.${e}`)).join(',');

export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot + 1).toLowerCase();
}

/** The system that plays a file, by its extension; `undefined` for one no core plays. */
export function systemFor(fileName: string): System | undefined {
  const extension = extensionOf(fileName);
  return SYSTEMS.find((s) => s.extensions.includes(extension));
}

/** Where a core's files are served: `/<core>/<version>/`, beside its source and license. */
export function coreFiles(core: CoreName, base = '/') {
  const dir = `${base}${core}/${CORE_VERSION}/${core}_libretro`;
  return { name: core, js: `${dir}.js`, wasm: `${dir}.wasm` };
}

/** What a player sees a game called: its file name without the extension. */
export function displayName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const name = (dot > 0 ? fileName.slice(0, dot) : fileName).replace(/[_]+/g, ' ').trim();
  return (name || fileName).slice(0, 200);
}
