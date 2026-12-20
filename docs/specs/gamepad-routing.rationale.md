# Gamepad routing: rationale

## Device reader

Snapshots are pushed whole, not as diffs, so a lost or reordered push leaves nothing out of step: the next one is complete. The periodic resend covers the gap between a page's document start, when the shim installs with no pads, and the next change: a page that loads while nobody touches a pad would otherwise see no pads until someone does. The app also pushes on each page-load event, but a frame that loads later than its page is caught only by the resend or by asking its parent.

## What a page sees

Reading pads natively does not stop a page seeing them through the browser's own Gamepad API, and both WKWebView and WebView2 expose every connected pad to whichever page has focus. Without the shim the focused pane would see both players' pads, and the other pane none. Replacing `Navigator.prototype.getGamepads` and dropping trusted connection events hides the browser's view entirely, so a pane sees only what the router gives it.

The trusted-event guard is not covered by `app/test/gamepad-shim.test.ts`: jsdom cannot construct a trusted event, and its `isTrusted` cannot be redefined. It was checked by reading only (2026-12).

The snapshot reaches child frames by `postMessage` because the app can evaluate script only in a webview's top frame, and games are often embedded cross-origin (itch.io serves each game from its own origin in an iframe).
