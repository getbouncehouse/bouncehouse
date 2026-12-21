#!/usr/bin/env node
// Fetches the emulator cores the player serves into retro/cores/, which Vite
// serves at the site root: retro/cores/<core>/<version>/<core>_libretro.{js,wasm}.
// The cores are GPL and MPL programs built by the libretro buildbot and
// republished unmodified by retroarch-emscripten-build; they are never
// committed. Which cores, and why only these: docs/specs/retro.md -> "Cores".
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import cores from '../src/cores.json' with { type: 'json' };

const { version: CORE_VERSION, sha256: CORES } = cores;

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'cores');
const base = `https://cdn.jsdelivr.net/gh/arianrhodsandlot/retroarch-emscripten-build@v${CORE_VERSION}/retroarch`;

for (const [core, sha256] of Object.entries(CORES)) {
  const dir = join(root, core, CORE_VERSION);
  const names = [`${core}_libretro.js`, `${core}_libretro.wasm`];
  if (names.every((name) => existsSync(join(dir, name)))) {
    console.log(`${core}: already here`);
    continue;
  }
  const response = await fetch(`${base}/${core}_libretro.zip`);
  if (!response.ok) throw new Error(`${core}: HTTP ${response.status}`);
  const zip = new Uint8Array(await response.arrayBuffer());
  const digest = createHash('sha256').update(zip).digest('hex');
  if (digest !== sha256) throw new Error(`${core}: expected sha256 ${sha256}, got ${digest}`);
  const files = unzipSync(zip);
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const entry = Object.keys(files).find((path) => path.endsWith(`/${name}`) || path === name);
    if (!entry) throw new Error(`${core}: ${name} is not in the zip`);
    writeFileSync(join(dir, name), files[entry]);
  }
  console.log(`${core}: ${CORE_VERSION}`);
}
