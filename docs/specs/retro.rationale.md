# Retro: rationale

## Cores

The excluded cores' own licenses decide it. Snes9x is "freeware for PERSONAL USE only", and defines commercial use to include "using Snes9x as a promotion for your commercial product"; its libretro port adds that commercial rights will not be given. Genesis Plus GX and PicoDrive say redistributions "may not be sold, nor may they be used in a commercial product or activity". The MAME 2000 and 2003 and FB Alpha cores carry non-commercial terms of the same kind. Every core Nostalgist offers for SNES is a Snes9x variant, which is why SNES waits for a bsnes build of our own.

Nostalgist's default core loader fetches each archive from jsDelivr and its unzip library from a second CDN at run time. Passing the core's own URLs skips both, so the page loads nothing from another origin.

The cores are RetroArch 1.22.2 web builds, dated 2025-11-17 inside their archives. Measured with headless Chrome on Windows 11, 2026-12, against `pnpm -C retro build` served by `vite preview`, with the built Content-Security-Policy: Concentration Room (a homebrew NES game, GPL-3.0) was added from a file, played on Nestopia, quit with Escape, and played again. Nothing the page loaded was refused by the policy.

## Games and saves

Nostalgist's `saveSRAM` asks RetroArch to write its save file and waits for it for about a minute. A game with no in-game save never writes one, so the player stops asking for that game after the first wait runs out.
