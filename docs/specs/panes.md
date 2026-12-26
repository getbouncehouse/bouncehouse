# Panes

> Owns the window: the toolbar, the two panes, the profile each pane is on, the address bar, and the boundary between trusted and untrusted webviews. Which pad a pane sees is `docs/specs/gamepad-routing.md`; what a page in a pane may store is `docs/specs/app-storage.md`.

## Window

One native window holds three child webviews: the **toolbar** across the top and two **panes** side by side below it, `left` and `right`. Each is its own webview, so a game is a top-level page in its own view, never a frame of the app's page.

- **Must lay out from `Layout::with_toolbar` on every resize and scale change**: the toolbar spans the top at a fixed height, taller only while it shows a problem (`docs/specs/startup.md` -> "Telling a parent"), and the panes split the rest into equal halves, the left one taking the odd pixel.
- **Must pin Tauri to one minor version**: child webviews (`Window::add_child`) are behind its `unstable` feature, which may change in any minor release. Retest the panes after every Tauri or webview upgrade.
- **Must send from every pane the user agent of the platform's own browser**, Safari on macOS and Edge on Windows, at its installed version: sites turn away a browser they do not recognize.

Source of truth: `open_window` in `app/src-tauri/src/lib.rs`; `Layout` in `crates/bounce-core/src/lib.rs`.

## Profiles

A **profile** is one person's browser: its browsing data (cookies, storage, cache) and its record in the local store (`docs/specs/app-storage.md` -> "Local store"). The **pilot profile** is the one profile a new install has.

- **Must open both panes on the pilot profile at first launch**, with nothing to set up.
- **A pane is on exactly one profile, and one profile may be open in both panes at once.** Two panes on one profile share cookies and site storage, like two windows of one browser.
- **Must put a pane on a new profile, or on any existing one, from that pane's profile chip in the toolbar**, with nothing else to set up.
- **Must replace a pane's webview when its profile changes** (rationale): the new one has the same label and place, opens on the new profile's browsing-data identifier, and loads the address the old one showed. The pane's history goes with the old webview; the other pane and the toolbar keep their documents and history.
- **Must install the storage script in a new webview before it loads that address** (`docs/specs/app-storage.md` -> "Bridge"): it opens on the start page and navigates once the script is in.
- **Never change a profile's browsing-data identifier.** It names the on-disk WKWebsiteDataStore or WebView2 profile on this device, so a new value loses every login and save made in the old one. The pilot profile's is a constant; every other profile's is random.
- **Never open a pane on another profile when its own cannot be opened.** A change that fails puts the pane back on the profile it had, and the toolbar shows why.
- **Must open a pane whose own profile won't open on a temporary profile**, at launch or when it is put back: browsing data that keeps nothing past the run, while `window.bounce` in it is still its own profile's. Its chip is marked, the toolbar says so (`docs/specs/startup.md` -> "Degraded start"), and picking the pane's own profile again tries it again.
- **Must remember each pane's profile across restarts.**
- **Must show above each pane which profile it is on**, by avatar, color and nickname, and mark both chips when the panes share one.

| Platform | Mechanism |
|---|---|
| macOS 14+ | `WKWebsiteDataStore(forIdentifier:)` |
| Windows | A WebView2 profile named after the identifier, in the app's data directory; runtime 101+ |
| Temporary, macOS | A non-persistent `WKWebsiteDataStore` |
| Temporary, Windows | WebView2's default profile, InPrivate |

A pane's pads stay with the pane: `docs/specs/gamepad-routing.md` -> "Routes".

Source of truth: `switch_pane` and `open_pane_or_temporary` in `app/src-tauri/src/lib.rs`; `pane_profile` in `crates/bounce-store/src/lib.rs`; `ProfileBar` in `app/src/Toolbar.tsx`.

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

The toolbar is the only trusted webview. Panes load arbitrary sites and get two things from the app and nothing else: the gamepad snapshots and pointer `docs/specs/gamepad-routing.md` defines, and the storage call `docs/specs/app-storage.md` -> "Bridge" defines.

- **Must grant app commands and events by webview label alone**: `app/src-tauri/capabilities/toolbar.json` lists the `toolbar` webview and no window, because a window grant reaches every pane in that window. `app/src-tauri/capabilities/panes.json` is the panes' only grant, and names them by the two labels a pane's webview keeps when it is replaced.
- **Must declare every app command in `app/src-tauri/build.rs`**, so each needs a permission and no webview a capability omits can call it.
- **Must send toolbar state to the `toolbar` webview only**, never as a broadcast a pane could hear.
- **Must never load the gamepad shim into the toolbar.**

## Future

**Scope: panes-next** — near-term, in order:

1. **Per-pane mute**, for two soundtracks at once.
2. **Popups and new windows.** A page's `window.open` currently follows the webview's default. Open it in the same pane instead.
3. **Pane focus indicator.** Show which pane has keyboard focus, since the keyboard reaches only that one.
4. **Remember each pane's last address** across restarts.
5. **Run a profile change on macOS.** Nothing in "Profiles" has run on WKWebView; check there that a replaced pane shows the new profile's data, that two panes on one identifier share it, and that a temporary profile keeps nothing.
6. **Delete a profile**, with its browsing data on this device and its entries.
7. **Layouts other than side by side**, and more panes than two.
