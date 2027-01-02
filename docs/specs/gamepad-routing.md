# Gamepad routing

> - Owns which pane each physical gamepad reaches, what a page in a pane sees through the Gamepad API, and the mouse pointer a gamepad moves in a pane. The panes themselves, and the toolbar that sets routes, are `docs/specs/panes.md`.
> - Read "What a page sees" before touching `app/src-tauri/shim/gamepad.js`.

A **pad** is a gamepad for this run. Its **route** is a pane, `all` or `off`.

## Routes

- **A new pad goes to the open pane with fewest pads**, the first on a tie, so the first pads split one per pane.
- **A pad that reconnects keeps the route it had** when it disconnected. Its buttons and axes start released.
- **`all` shows one pad in every pane at once**, the same input to each.
- **`off` hides a pad from every pane.**
- **Must send a pad whose pane is closed to an open one** (`docs/specs/panes.md` -> "Screens"), sharing such pads out between them, and back to its own pane when that opens. The toolbar shows the pane it reaches now.
- **Must spread pads that connected while fewer panes were open** over the ones that open later.
- **Must release everything a pad held in a pane when the pad leaves that pane**, by its disconnecting there. A pane it joins sees its current state, held buttons included.
- **Never change a route when a pane changes profile**: the pane's new webview (`docs/specs/panes.md` -> "Profiles") gets its snapshots.

The toolbar lists pads in connection order (`docs/specs/panes.md` -> "Window").

- **Must highlight presses even on off or pointing pads.**
- **Never expose appearance keys to pages.** Prefer slots unless a nonzero model uniquely matches across XInput and RawGameController, including USB aliases (rationale).

Source of truth: `Router` in `crates/bounce-input/src/lib.rs`; `identify` in `app/src-tauri/src/controller_identity.rs`.

## Indices

**Must number pads from zero per pane.** Only Controller Check receives toolbar numbers, families and colors by index.

- **Must keep a pad's index while it stays routed there.**
- **A pad joining a pane takes the lowest free index** in that pane.

## Device reader

A thread reads gilrs events, maps them to the W3C standard gamepad layout (17 buttons, 4 axes), and folds them into the router. Sticks report Y positive down; a D-pad reported as an axis becomes its four buttons. A button reads as pressed above `PRESSED_THRESHOLD`.

- **Must read pads through XInput on Windows**, never Windows.Gaming.Input: up to four pads, and only ones XInput recognizes (rationale).
- **Must push a pane its whole snapshot after any change it can see**, at most every few milliseconds, and **must resend every pane's snapshot at least twice a second**, so a page that loaded between changes catches up without asking (rationale).
- **Must release every pad in every pane when the reader can't start or stops**, from an error or a panic, and run on with no pads (`docs/specs/startup.md` -> "Degraded start").

Source of truth: `spawn` in `app/src-tauri/src/gamepad.rs`.

## Pointer mode

A pad in **pointer mode** is a mouse in the panes it is routed to: the left stick moves that pane's own pointer, A or the right trigger is the left button, and the right stick scrolls. Holding the left trigger is pointer mode for as long as it is held; the toolbar's arrow button on a pad, or clicking both sticks at once, sets it on until the same turns it off.

- **Must give each pane its own pointer**, which never leaves the pane and never moves the system's; pads pointing in one pane share its pointer.
- **Must keep a pad connected and at rest in its pages while its left trigger is held** (rationale), and **must never show them that trigger**. A button still down when pointer mode ends stays up to pages until it is let go.
- **Must hide a pad set to pointer mode from pages**, as though it were routed `off`. It keeps its route, still counts toward its pane for a new pad, and is in pointer mode again when it reconnects.
- **Must keep every pad connected and at rest in a pane that is covered** (`docs/specs/family-data.md` -> "When time runs out"), and point on its cover instead. A button held as the cover comes is let go without a click, and one still down as it leaves stays up to the page until let go.
- **Must release the button when no pad points in the pane any more.**
- **Must cancel every drag the browser starts in a pane while a pad points there**, in every frame, before the page hears of it (rationale); the page gets plain moves in its place. The snapshot's `pointing` tells each frame.
- **Must give the webview native input, never events a script makes** (rationale): a page sees trusted mouse events, in whichever frame is under the pointer.
- **Must send a pushed stick's moves no faster than a mouse reports, and a button at once** (rationale).
- **Must draw the pointer over the webview on macOS** (rationale). On Windows the page draws it: the app calls `window.__bouncehousePointer({x, y, held})` in the top frame, or passes `null` to take it away, and calls again with every resent snapshot.

Source of truth: `Pointer` in `crates/bounce-input/src/pointer.rs`; `drive_pointers` in `app/src-tauri/src/lib.rs`; `point` in `app/src-tauri/src/native.rs`; `app/src-tauri/shim/pointer.js`.

## What a page sees

Every pane runs `app/src-tauri/shim/gamepad.js` at document start in every frame. It replaces the page's Gamepad API with the pane's snapshot (rationale).

- **`navigator.getGamepads()` returns exactly the pane's routed pads**, each at its index and `null` in any gap, with `mapping` `"standard"`. The browser's own gamepads never appear.
- **Must fire `gamepadconnected` and `gamepaddisconnected` on `window`** when a pad joins or leaves the snapshot, or a different pad takes an index; **must stop the browser's own (trusted) connection events** before any page listener.
- **A pad's object stays identical across reads until it changes**, then a new frozen snapshot replaces it with a fresh `timestamp`.
- **Must install itself in every reachable same-origin child window lacking it** (a fresh `about:blank` frame): on DOM insertion, `contentWindow`/`contentDocument`, frame load, and `open`. An adopted frame gets snapshots directly from its parent.
- **Must tell each function given to `window.__bouncehouseAdopt` of every window it adopts**, those already adopted at once: the storage shim installs itself in such a frame this way (`docs/specs/app-storage.md` -> "Bridge").
- **The app pushes into the top frame only**, through `window.__bouncehousePads(snapshot)`. Each frame passes the snapshot to its child frames by `postMessage`; a child frame accepts it from its parent alone, and asks its parent for the latest when it loads.

The snapshot is `PaneSnapshot` in `crates/bounce-input/src/lib.rs`, serialized as JSON. Reserved: the shim's global names and the message keys it posts (`__bouncehousePads`, `__bouncehousePadsHello`, `__bouncehouseAdopt`, `__bouncehousePointer`) are the wire between the app and every frame of every page, and change only together with the shims (**routing-next**).

## Future

**Scope: routing-next** — near-term, in order:

1. **Press to claim.** Let a player press a button on an unrouted pad to claim the pane they are looking at, especially after reconnecting identical pads.
2. **Child frames only where the parent allows gamepads.** The snapshot currently goes to every child frame, ads included; follow the frame's `gamepad` permissions policy.
3. **Rumble.** `vibrationActuator` is `null`; route `playEffect` back to the pad through gilrs force feedback.
4. **Frames the engine skips.** If an engine gives a frame's new document (`srcdoc`, perhaps) no document-start script, that document's scripts run before the parent adopts it at load.
5. **Menus from the pointer.** A `<select>` list opens as a system menu, which only the real mouse or the keyboard can work.
6. **Drag and drop from the pointer.** A page built on HTML drag and drop hears no drag from a pad; synthesize one.
