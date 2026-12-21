# Retro

> - Owns the retro player in `retro/`: a page that plays a player's own game files on emulator cores, each game file a title a parent allows (`docs/specs/titles.md`), with in-game saves in `bounce.storage` (`docs/specs/app-storage.md`).
> - Read "Cores" before adding or updating a core.

## Cores

| Game files | Core | License |
|---|---|---|
| `.nes` | Nestopia | GPL-2.0-or-later |
| `.gb`, `.gbc` | Gambatte | GPLv2 |
| `.gba` | mGBA | MPL-2.0 |

- **Never add a core whose license forbids a commercial product**: Snes9x and its variants, Genesis Plus GX, PicoDrive, MAME 2000 and 2003, FB Alpha 2012 and FBNeo. A free site that supports Bounce House is still one (rationale).
- **Must pin every core to a version and the SHA-256 of its archive** in `retro/src/cores.json`. `pnpm -C retro cores` fetches the unmodified RetroArch web builds and refuses an archive that differs; the cores are never committed.
- **Must serve each core at `/<core>/<version>/`**, and name the core in every launch, never leaving it to Nostalgist's defaults.
- **Never let a player open RetroArch's menu or make a save state.**

Reserved: `/<core>/<version>/` also holds that core's source archive and license file, so each path is one license (**retro-next**).

Source of truth: `SYSTEMS` in `retro/src/systems.ts`; `retro/scripts/fetch-cores.mjs`; `RETROARCH` in `retro/src/session.ts`.

## Games and saves

A **game** is a file a player added to their shelf, identified by its SHA-256, which is also its title ID.

- **Never send a game file off the device.** Games are kept in the page's IndexedDB, inside the pane's webview profile, so each player has their own shelf. The built page's Content-Security-Policy allows requests to its own origin only.
- **Must request a game's title when it is added and before it plays, and play it only once `play` accepted it.**
- **Must write a game's in-game save to `bounce.storage` under `sram/<game ID>`**, when it changed, while the game runs and once more when it stops. A save state or a game file is never written there.
- **Must play without saving when another page of the same player has that game open**, and say so. A Web Lock per game decides.
- **Must stop a game, saving first, when its title runs out of time or is disallowed.**

Source of truth: `Library` in `retro/src/library.ts`; `Session` in `retro/src/session.ts`; `play` in `retro/src/main.ts`.

## Controllers

The page reads the pads its pane is routed (`docs/specs/gamepad-routing.md` -> "What a page sees"); several players of one game share one pane. On the shelf the d-pad or left stick moves between games and A picks one. Holding Select and Start together for a second quits a game, as does Escape.

Source of truth: `watchPads` in `retro/src/pad.ts`.

## Future

**Scope: retro-next** — near-term, in order:

1. **Source and licenses**: each core's exact source archive and license file beside it, and a `/licenses` page the app's About screen links to, before the site is public.
2. **Deploy** the built site to its own origin, `retro.bouncehou.se`.
3. **SNES** through a bsnes web build of our own.
4. **N64** through mupen64plus-Next, once the licenses of its bundled plugins allow it.
5. **Built-in homebrew games**, each with its author's written permission covering code, art and music.
