# Startup: rationale

## Degraded start

Measured on Windows 11 (10.0.26300) with WebView2 runtime 159.0.4402.72, 2026-12, on a debug build with its own identifier (`TAURI_CONFIG='{"identifier":"com.bouncehousebrowser.starttest"}'`) so no real household's data was used, driving the toolbar through WebView2's DevTools port. Each name in "Forcing a failure" was run: every one that the table says runs left the app running with the stated parts, and the toolbar's state listed the problem; `webview` and `window` exited with code 1 once the message box was closed, `crash` with Rust's panic code 101. A `pads-panic` run poisoned the router's lock, and the toolbar's commands that take it still answered.

Real failures run, not forced: a store file of 4,096 bytes of garbage gave `BH-STORE-OPEN` with "file is not a database", and the file's hash was the same afterwards, with no `-wal` or `-shm` beside it. A pane's WebView2 profile folder replaced by a file did not fail: WebView2 opened the pane on that profile anyway, so on Windows a damaged profile folder is not a way to reach `BH-PROFILE-OPEN`; a profile record whose browsing-data identifier is not 32 hex digits is.

With saving off, daily limits are off rather than applied from memory: the limits, the categories and the time each profile has played today are all in the file that would not open, so a store in memory knows none of them, and limits made up there would stop a game for a rule no parent set. Pages there have no `bounce` and play through `sdk/bounce.js`, which allows every title. Measured on the merge with the retro player (#4), 2026-12: a test runs the title calls against the store in memory, and none panics or counts time.

A panic in the gamepad thread is caught there rather than left to end that thread silently, so the toolbar can say controllers are off and the pads it held are released.

## Telling a parent

The toolbar copies through a command rather than `navigator.clipboard`: in the test run above, with the window not focused, WebView2 refused both `navigator.clipboard.writeText` and `execCommand('copy')`, and the native write worked. A parent clicking the button focuses the window, so the page's own copy may work there too; the native one does not depend on it.

The report grows the toolbar rather than opening a window: the toolbar cannot draw over the panes, and a second trusted webview would widen the trust boundary in `docs/specs/panes.md` for one page.

On Windows the box is `MessageBoxW`, which copies its whole text on Ctrl+C, so it needs no clipboard code of its own; it runs on a thread of its own so it never pumps the window's messages from inside a Tauri callback. On macOS it is `osascript`'s `display alert`, which needs neither the main thread nor an `NSApplication`, either of which may be what failed.
