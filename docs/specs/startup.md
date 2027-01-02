# Startup

> - Owns what the app does when a part of it fails to start or stops: which failures it runs on through, how it tells a parent, the log, and how to force a failure. What each part loses is that part's spec's: the store in `docs/specs/app-storage.md` -> "Local store", a pane's profile in `docs/specs/panes.md` -> "Profiles", the controllers in `docs/specs/gamepad-routing.md` -> "Device reader", play time in `docs/specs/titles.md` -> "The titles object", history in `docs/specs/family-data.md` -> "History".

## Degraded start

The app always starts: each failure costs the least it can, and the rest runs. Each failure has a **code**.

| Code | What failed | What runs |
|---|---|---|
| `BH-STORE-OPEN` | The store, or the directory it is in | Every pane, with saving and daily limits off |
| `BH-PROFILE-OPEN` | A pane's profile | That pane, on a temporary profile |
| `BH-PANE-OPEN` | A pane's webview, on its profile and on a temporary one | Everything but that pane |
| `BH-PADS` | The controller reader, at start or later | Every pane, by mouse and keyboard |
| `BH-PLAY-TIME` | The play-time counter, at start or later | Every pane, with daily limits off |
| `BH-HISTORY` | The history recorder, at start or later | Every pane, with no history recorded and no child's limits applied |
| `BH-KID-SAFE` | A profile's proxy (`docs/specs/kid-safe.md`); on Windows, every profile's | Everything but web pages, in panes on that profile: they open only the controller check |
| `BH-UPDATE` | Installing an update (`docs/specs/release.md` -> "Updating an installed app") | Everything, at the version it was |
| `BH-TOOLBAR` | The toolbar's webview | Every pane, pads on their default routes |
| `BH-WEBVIEW` | Every webview | Nothing |
| `BH-WINDOW` | The window | Nothing |
| `BH-START` | Tauri, before or while it ran setup | Nothing |
| `BH-CRASH` | A panic on the main thread | Nothing |

- **Never end the app for a failure it can run on through.** Only the last four end it, each after the native message box ("Telling a parent") is closed.
- **Never panic where an error can be returned**, at startup or after.
- **Must take a poisoned lock's guard and go on**: a panic on one thread never takes the others down.
- **Must run a store call that panics alone**: the calls after it still run.
- **Never delete, move or rewrite data that failed to open**, the store file or a profile, so a fix that opens it gets everything back.

Source of truth: `setup` and `open_window` in `app/src-tauri/src/lib.rs`; `Code` in `app/src-tauri/src/problems.rs`.

## Telling a parent

Kids use the app, and a parent fixes it.

- **Never show a problem inside a pane.** The title bar shows a small notice asking for a grown-up; opened, every problem shows under it, moving the panes down. With no toolbar, a native message box shows it.
- **Must say, for each problem, what isn't working, what still works, and what to do**: search `github.com/playbouncehouse/bouncehouse/issues` for its code, as a link to that search, where there may already be a fix; if not, open an issue and paste the details.
- **Never reuse or rename a code**: issues name it. A new failure gets a new code.
- **Must give the details as plain text to copy, with a button that copies them**: the code, the pane, the error, the app's version, the OS and its version, the webview engine and its version, and the log's path. **Must write the home directory as `~`** wherever it appears in them.
- **Must copy through the system clipboard from Rust** (rationale), selecting the text for the keyboard where that fails.
- **Must open only the issue search for a known code, and copy only a known problem's details**: the toolbar's two commands take a code and a pane, never a URL or text.

On Windows the message box copies its whole text on Ctrl+C and offers to open the search; on macOS it has buttons for both (rationale).

Source of truth: `Problem` in `app/src-tauri/src/problems.rs`; `ReportBar` in `app/src/Toolbar.tsx`; `show` in `app/src-tauri/src/alert.rs`.

## Log

- **Must append every problem, and every panic with its thread and a backtrace, to `logs/bouncehouse.log` in the app's local data directory**, or in the temp directory until that directory is known, with the home directory written as `~`.
- **Never fail because the log can't be written.**

Source of truth: `log` and `install_panic_hook` in `app/src-tauri/src/problems.rs`.

## Forcing a failure

`BOUNCEHOUSE_FAIL`, a comma-separated list, makes the app fail as though each named part had, in any build, for a manual check.

| Name | Gives |
|---|---|
| `store` | `BH-STORE-OPEN` |
| `profile-` and a pane's name, like `profile-left` | `BH-PROFILE-OPEN` |
| `pane-` and a pane's name | `BH-PANE-OPEN` |
| `pads` | `BH-PADS` at start |
| `pads-panic` | `BH-PADS` from a panic holding the router's lock |
| `play-time` | `BH-PLAY-TIME`, a second after start |
| `history` | `BH-HISTORY`, a second after start |
| `kid-safe` | `BH-KID-SAFE` |
| `update` | `BH-UPDATE` |
| `toolbar` | `BH-TOOLBAR` |
| `webview` | `BH-WEBVIEW` |
| `window` | `BH-WINDOW` |
| `crash` | `BH-CRASH` |

- **Never touch data on disk for a forced failure**: it fails before the part is tried.

Source of truth: `forced` in `app/src-tauri/src/problems.rs`.

## Future

**Scope: startup-next** — near-term, in order:

1. **Run it on macOS.** Nothing here has run there: the `osascript` alert, `pbcopy`, a pane on a non-persistent data store.
2. **Recover the store**: let a parent keep the unreadable file aside and start a new one.
3. **Problems after start**: a store write that fails, a pane's web process that crashes.
