# Gamepad routing: rationale

## Device reader

Snapshots are pushed whole, not as diffs, so a lost or reordered push leaves nothing out of step: the next one is complete. The periodic resend covers the gap between a page's document start, when the shim installs with no pads, and the next change: a page that loads while nobody touches a pad would otherwise see no pads until someone does. The app also pushes on each page-load event, but a frame that loads later than its page is caught only by the resend or by asking its parent.

## What a page sees

Reading pads natively does not stop a page seeing them through the browser's own Gamepad API, and both WKWebView and WebView2 expose every connected pad to whichever page has focus. Without the shim the focused pane would see both players' pads, and the other pane none. Replacing `Navigator.prototype.getGamepads` and dropping trusted connection events hides the browser's view entirely, so a pane sees only what the router gives it.

The trusted-event guard is not covered by `app/test/gamepad-shim.test.ts`: jsdom cannot construct a trusted event, and its `isTrusted` cannot be redefined. It was checked by reading only (2026-12).

The snapshot reaches child frames by `postMessage` because the app can evaluate script only in a webview's top frame, and games are often embedded cross-origin (itch.io serves each game from its own origin in an iframe).

A page can always reach a same-origin child window, and that window's own `navigator.getGamepads` shows the browser's pads unless the shim runs there. Whether WKWebView and WebView2 run document-start scripts in `about:blank` and `srcdoc` frames was not tested, so the shim does not depend on it: it installs from the parent wherever a page could reach the child. Nothing can intercept `frames[i]`, so the shim adopts new frames when any DOM insertion method returns, and a page can never index a frame before that point. A frame built by the HTML parser is caught by the initial sweep, by `contentWindow`, or by the capture-phase `load` listener. Adopted frames get snapshots by direct call, not by message. That makes delivery synchronous, and it works where `event.source` is not set (jsdom). Each entry is keyed to the child's `Navigator` constructor, because a frame's WindowProxy survives navigation while its realm does not.
