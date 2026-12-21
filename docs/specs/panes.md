# Panes

> Owns the window: the toolbar, the two panes, their browsing profiles, the address bar, and the boundary between trusted and untrusted webviews. Which pad a pane sees is `docs/specs/gamepad-routing.md`; what a page in a pane may store is `docs/specs/app-storage.md`.

## Window

One native window holds three child webviews: the **toolbar** across the top and two **panes** side by side below it, `left` and `right`. Each is its own webview, so a game is a top-level page in its own view, never a frame of the app's page.

- **Must lay out from `Layout::for_window` on every resize and scale change**: the toolbar spans the top at a fixed height, and the panes split the rest into equal halves, the left one taking the odd pixel.
- **Must pin Tauri to one minor version**: child webviews (`Window::add_child`) are behind its `unstable` feature, which may change in any minor release. Retest the panes after every Tauri or webview upgrade.

Source of truth: `open_window` in `app/src-tauri/src/lib.rs`; `Layout` in `crates/bounce-core/src/lib.rs`.

## Profiles

A **profile** is the persistent browsing data (cookies, storage, cache) a pane's webview opens with. Each pane has its own fixed profile, so two players stay signed in and save separately.

- **Never change a pane's profile identifier.** It names the on-disk WKWebsiteDataStore or WebView2 profile, so a new value silently loses every login and save made in the old one.
- **Never fall back to a shared or default profile** when a pane's profile cannot be opened.

| Platform | Mechanism |
|---|---|
| macOS 14+ | `WKWebsiteDataStore(forIdentifier:)` |
| Windows | A WebView2 profile named after the identifier, in the app's data directory; runtime 101+ |

A profile's color, avatar and other records are `docs/specs/app-storage.md` -> "Local store".

Source of truth: `Pane::profile_id` in `crates/bounce-core/src/lib.rs`.

## Address bar

Each pane has an address bar in the toolbar, with back and reload.

| Typed | Opens |
|---|---|
| An `http` or `https` URL | As typed |
| A host, with optional port and path (`poki.com/x`) | `https://` that |
| `localhost` or `127.0.0.1`, with optional port and path | `http://` that |
| Anything else, including other schemes | Nothing; the bar shows the error |

There is no search. A pane opens on the **controller check** (`app/padtest.html`), which draws what that pane's Gamepad API reports; its address bar shows empty.

Source of truth: `address_to_url` in `crates/bounce-core/src/lib.rs`; `navigate` in `app/src-tauri/src/lib.rs`.

## Trust boundary

The toolbar is the only trusted webview. Panes load arbitrary sites and get two things from the app and nothing else: the gamepad snapshots `docs/specs/gamepad-routing.md` defines, and the storage call `docs/specs/app-storage.md` -> "Bridge" defines.

- **Must grant app commands and events by webview label alone**: `app/src-tauri/capabilities/toolbar.json` lists the `toolbar` webview and no window, because a window grant reaches every pane in that window. `app/src-tauri/capabilities/panes.json` is the panes' only grant.
- **Must declare every app command in `app/src-tauri/build.rs`**, so each needs a permission and no webview a capability omits can call it.
- **Must send toolbar state to the `toolbar` webview only**, never as a broadcast a pane could hear.
- **Must never load the gamepad shim into the toolbar.**

## Future

**Scope: panes-next** — near-term, in order:

1. **Per-pane mute**, for two soundtracks at once.
2. **Popups and new windows.** A page's `window.open` currently follows the webview's default. Open it in the same pane instead.
3. **Pane focus indicator.** Show which pane has keyboard focus, since the keyboard reaches only that one.
4. **Remember each pane's last address** across restarts.
