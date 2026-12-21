// One game running in the page: the emulator, and its in-game save written
// back every few seconds and once more when the game stops.
import { Nostalgist } from 'nostalgist';
import type { Game } from './library';
import type { Saves } from './saves';
import { coreFiles, systemFor } from './systems';

/** How often a running game's in-game save is checked and written if it changed. */
const SAVE_EVERY_MS = 10_000;
/** How long stopping waits for a last save before letting the game go. */
const LAST_SAVE_MS = 5_000;

/** RetroArch settings: no menu and no save states, so a player only plays. */
const RETROARCH = {
  input_menu_toggle: 'nul',
  input_menu_toggle_gamepad_combo: 0,
  savestate_auto_load: false,
  savestate_auto_save: false,
  video_shader_enable: false,
  notification_show_when_menu_is_alive: false,
} as const;

export class Session {
  private timer: ReturnType<typeof setInterval> | undefined;
  private saving: Promise<void> | null = null;
  /** False once the game shows it has no in-game save to write. */
  private hasSave = true;

  private constructor(
    readonly game: Game,
    private readonly nostalgist: Nostalgist,
    private readonly saves: Saves | null,
    private readonly onSaveError: (error: unknown) => void,
  ) {}

  /** Starts a game in `canvas`. With `saves` null it plays without saving. */
  static async start(options: { canvas: HTMLCanvasElement; game: Game; bytes: ArrayBuffer; saves: Saves | null; onSaveError: (error: unknown) => void }) {
    const { canvas, game, bytes, saves } = options;
    const system = systemFor(game.fileName);
    if (!system) throw new Error('This kind of file can’t be played here.');
    const sram = saves ? await saves.load() : undefined;
    const nostalgist = await Nostalgist.launch({
      element: canvas,
      core: coreFiles(system.core, import.meta.env.BASE_URL),
      rom: { fileName: game.fileName, fileContent: new Blob([bytes]) },
      sram: sram ? new Blob([sram.slice()]) : undefined,
      retroarchConfig: RETROARCH,
      style: { width: '100%', height: '100%', backgroundColor: 'black' },
    });
    const session = new Session(game, nostalgist, saves, options.onSaveError);
    if (saves) session.timer = setInterval(() => void session.save(), SAVE_EVERY_MS);
    return session;
  }

  /** Writes the in-game save if it changed. One write at a time. */
  save(): Promise<void> {
    if (!this.saves || !this.hasSave) return Promise.resolve();
    this.saving ??= (async () => {
      try {
        const blob = await this.nostalgist.saveSRAM();
        await this.saves!.store(new Uint8Array(await blob.arrayBuffer()));
      } catch (error) {
        // A game with no in-game save never writes the file Nostalgist waits for.
        if (error instanceof Error && error.message === 'fs timeout') this.hasSave = false;
        else this.onSaveError(error);
      } finally {
        this.saving = null;
      }
    })();
    return this.saving;
  }

  /** Saves one last time, briefly, then stops the emulator. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    await Promise.race([this.save(), new Promise((resolve) => setTimeout(resolve, LAST_SAVE_MS))]);
    try {
      this.nostalgist.exit({ removeCanvas: false });
    } catch {}
  }
}
