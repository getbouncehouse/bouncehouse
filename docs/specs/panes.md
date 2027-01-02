# Panes

> Owns the window: the toolbar and its title bar, the panes and how they split it, the profile each pane is on, the address bar, and the boundary between trusted and untrusted webviews. Which pad a pane sees is `docs/specs/gamepad-routing.md`; what a page in a pane may store is `docs/specs/app-storage.md`.

## Window

One window holds a full-window **toolbar** webview beneath up to four **panes**: `left`, `right`, `third` and `fourth`, in the order a split opens them. Each is its own webview, so a game is a top-level page in its own view, never a frame of the app's page.

- **Must lay out from `Layout::new` on every resize and scale change**: the panes split what is under the title bar ("Screens"), each with its **bar**, and move down while the toolbar shows a problem (`docs/specs/startup.md` -> "Telling a parent").
- **Must put a pane's bar on that pane's own edge**: along its top if the pane touches the top of the window, along its bottom if not. The bar has the pane's player, its address and the pads that reach it.
- **Must keep players and page questions in their own pane's bar.**
- **Must toggle Controllers globally** from the title bar or any pane. Each bar expands within its pane. The first lists unassigned pads too.
- **Must route manually only by dragging** to a pane, all screens or unassigned. Other drops preserve routes.
- **Must add the toolbar's webview before any pane's**: a webview added later covers it.
- **Must draw the title bar in the toolbar**, with its controls at the right. A Mac draws its own window buttons over the left; on Windows the window is undecorated and the title bar has the buttons.
- **Must give the window the system's title bar when the toolbar can't open**, so it can still be moved and closed.
- **Must run one copy of the app on Windows** (rationale): opening it again shows its window.
- The proxy a webview needs on Windows: `docs/specs/kid-safe.md` -> "One proxy on Windows".
- **Must pin Tauri to one minor version**: child webviews (`Window::add_child`) are behind its `unstable` feature, which may change in any minor release. Retest the panes after every Tauri or webview upgrade.
- **Must send from every pane the user agent of the platform's own browser**, Safari on macOS and Edge on Windows, at its installed version: sites turn away a browser they do not recognize.

Source of truth: `open_window` in `app/src-tauri/src/lib.rs`; `Layout` in `crates/bounce-core/src/lib.rs`; `Titlebar` in `app/src/Titlebar.tsx`; `PaneBar` in `app/src/Toolbar.tsx`.

## Screens

A **split** is how many panes are open and where. The title bar's button says how many; it opens the **screens panel**, which has a row for each number of screens.

| Splits | Panes |
|---|---|
| `one` | One |
| `cols2`, `rows2` | Two, side by side or stacked; `cols2` is the first launch's |
| `cols3` | Three strips |
| `big-left`, `big-right`, `big-top`, `big-bottom` | Three: one has that half, two share the other |
| `cols4`, `grid` | Four strips, or two by two |

- **Must open the first panes of the order, each at its place in reading order**: left to right, then down.
- **Never rename a pane or a split**: the local store keeps each pane's profile and the last split by name.
- **Must close the webview of a pane the split leaves out**, so its page makes no sound and counts no play time unseen. Opened again in the same run, it loads the address it was at, on its own profile.
- **Never reload a pane that stays open** when the split changes.
- **Must remember the split across restarts**, on this device.
- **Must call panes by where they are** wherever the toolbar names one: left and right, top and bottom when stacked, and by number in reading order past two.
- **Must open the panel as a webview of its own, built each time**: the one added last is the one over the panes.
- **Must close the panel when it loses the keyboard**, on Escape, and on a pick.

What a pad reaches when its pane is closed: `docs/specs/gamepad-routing.md` -> "Routes".

Source of truth: `change_split` and `open_panel` in `app/src-tauri/src/lib.rs`; `Split` in `crates/bounce-core/src/lib.rs`; `ScreensPanel` in `app/src/Screens.tsx`.

## Profiles

A **profile** is one person's browser on one computer: its cookies, site storage, sign-ins and cache. Each person on a computer has exactly one there, so a pane on a profile is that person's. Who a person is, on every computer, is `docs/specs/family-data.md` -> "Families". The **pilot profile** is the one profile a new install has.

- **Must open a pane never put on a profile on the pilot profile**, with nothing to set up.
- **A pane is on one profile, or on none, and one profile may be open in several panes at once.** Panes on one profile share cookies and site storage, like two windows of one browser.
- **Must put a pane on a new person's profile, or on any existing one, from the player chip in that pane's bar**, with nothing else to set up. In a family, the chip sends the pane to "Who's playing?" instead.
- **Must replace a pane's webview when its profile changes** (rationale): the new one has the same label and place, opens on the new profile's identifier, and loads the address the old one showed. The pane's history goes with the old webview; the other panes and the toolbar keep their documents and history.
- **Must install the storage script in a new webview before it loads that address** (`docs/specs/app-storage.md` -> "Bridge"): it opens on the start page and navigates once the script is in.
- **Never change a profile's identifier.** It names the on-disk WKWebsiteDataStore or WebView2 profile on this device, so a new value loses every login and save made in the old one. The pilot profile's is a constant; every other profile's is random.
- **Never open a pane on another profile when its own cannot be opened.** A change that fails puts the pane back on the profile it had, and the toolbar shows why.
- **Must open a pane whose own profile won't open on a temporary profile**, at launch or when it is put back: browsing data that keeps nothing past the run, while `window.bounce` in it is still its own person's. Its chip is marked, the toolbar says so (`docs/specs/startup.md` -> "Degraded start"), and picking the pane's own profile again tries it again.
- **Must remember each pane's profile across restarts**, but for a family's adult's.
- **Must show in each pane's bar whose it is**, by avatar, color and nickname, and mark the chips of panes that share one.

| Platform | Mechanism |
|---|---|
| macOS 14+ | `WKWebsiteDataStore(forIdentifier:)` |
| Windows | A WebView2 profile named after the identifier, in the app's data directory; runtime 101+ |
| Temporary, macOS | A non-persistent `WKWebsiteDataStore` |
| Temporary, Windows | A WebView2 profile named after the player's, InPrivate |

A pane's pads stay with the pane: `docs/specs/gamepad-routing.md` -> "Routes".

### Who's playing?

In a family (`docs/specs/family-data.md`), a pane with nobody in it is on no profile and has no webview: the toolbar's own page asks there who is playing.

| Whose profile | Opens with |
|---|---|
| An adult's | A QR code scanned and approved with that adult's phone |
| A child's with a card | The card, held up to the camera; this needs no internet |
| Another child's | A click |

- **Must lock an adult's profile again** when its pane changes player or the app closes, so a pane never starts on one.
- **Must refuse in Rust to switch to a locked profile**, whatever the toolbar shows.
- **Must open nothing for an answer that arrives after its pane moved on.**
- **Must keep the panes hidden while the screens for joining a family show**, as they have the whole window.
- **Must read a card in the toolbar**, and never keep or send what the camera sees.

Source of truth: `switch_pane` and `open_pane_or_temporary` in `app/src-tauri/src/lib.rs`; `pane_person` in `crates/bounce-store/src/lib.rs`; `ask_to_open` and `show_card` in `app/src-tauri/src/family/mod.rs`; `PlayerPanel` in `app/src/Toolbar.tsx`; `Empty` in `app/src/family/Family.tsx`.

## Address bar

Each pane's bar has its address, with back and reload.

| Typed | Opens |
|---|---|
| An `http` or `https` URL | As typed |
| A host, with optional port and path (`poki.com/x`) | `https://` that |
| `localhost` or `127.0.0.1`, with optional port and path | `http://` that |
| Anything else, including other schemes | Nothing; the bar shows the error |

- **Must follow the webview's address, `history.pushState` included** (rationale).
- **Never show another origin's address before its page shows.**

There is no search. A pane opens on the **controller check** (`app/padtest.html`), which draws what that pane's Gamepad API reports; its address bar shows empty. For a child of a family it shows more (`docs/specs/family-data.md` -> "A child's start page").

Source of truth: `address_to_url` in `crates/bounce-core/src/lib.rs`; `navigate` in `app/src-tauri/src/lib.rs`; `UrlWatch` in `app/src-tauri/src/native.rs`.

## Trust boundary

The toolbar and the screens panel are the only trusted webviews. Panes load arbitrary sites and get two things from the app and nothing else: the gamepad snapshots and pointer `docs/specs/gamepad-routing.md` defines, and the storage call `docs/specs/app-storage.md` -> "Bridge" defines.

- **Must grant app commands and events by webview label alone**: `app/src-tauri/capabilities/toolbar.json` lists the `toolbar` webview and no window, because a window grant reaches every pane in that window; `app/src-tauri/capabilities/screens.json` does the same for the panel. `app/src-tauri/capabilities/panes.json` is the only grant a site in a pane has, and `app/src-tauri/capabilities/own-pages.json` the app's own pages'. Both name them by the labels a pane's webview keeps when it is replaced. `app/src-tauri/capabilities/cover.json` is that of the pages over panes (`docs/specs/family-data.md` -> "When time runs out"), which act on the pane beneath alone, and **must never name a pane**: a page could uncover itself.
- **Must declare every app command in `app/src-tauri/build.rs`**, so each needs a permission and no webview a capability omits can call it.
- **Must send toolbar state to the `toolbar` webview only**, never as a broadcast a pane could hear.
- **Must never load the gamepad shim into a trusted webview.**
- **Must refuse every pane the camera and microphone on a Mac**, where the system asks once for the whole app and the toolbar needs the camera for cards.

## Future

**Scope: panes-next** — near-term, in order:

1. **Per-pane mute**, for two soundtracks at once.
2. **Popups and new windows.** A page's `window.open` currently follows the webview's default. Open it in the same pane instead.
3. **Pane focus indicator.** Show which pane has keyboard focus, since the keyboard reaches only that one.
4. **Remember each pane's last address** across restarts.
5. **Run a profile change on macOS.** Check on WKWebView that a replaced pane shows the new profile's data, that two panes on one identifier share it, and that a temporary profile keeps nothing.
6. **Delete a person** on a computer in no family, with their profile and their entries.
7. **Run the title bar and the screens panel on Windows**: the window buttons, resizing by every edge, the panes over the toolbar and the panel over the panes are type-checked only.
