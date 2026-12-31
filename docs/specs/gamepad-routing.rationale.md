# Gamepad routing: rationale

## Device reader

On Windows in December 2026, two Xbox controllers appeared in the toolbar but the controller check stayed still. During the same stick movements a separate gilrs Windows.Gaming.Input reader reported only connections while XInput returned changing positions for both pads. The player confirmed that both controllers worked in the XInput build. Microsoft documents that an app must have focus to receive Windows.Gaming.Input input (https://learn.microsoft.com/en-us/uwp/api/windows.gaming.input); focus sitting in a pane's WebView2 process is the suspected cause, not a confirmed one, and the probe itself ran in the background. XInput reads at most four controllers and does not recognize DirectInput-only devices (https://learn.microsoft.com/en-us/windows/win32/xinput/xinput-and-directinput). One reader was chosen over a build option so that every build is the one that was tested.

Snapshots are pushed whole, not as diffs, so a lost or reordered push leaves nothing out of step: the next one is complete. The periodic resend covers the gap between a page's document start, when the shim installs with no pads, and the next change: a page that loads while nobody touches a pad would otherwise see no pads until someone does. The app also pushes on each page-load event, but a frame that loads later than its page is caught only by the resend or by asking its parent.

In a Flatpak, gilrs-core 0.6.8 finds devices by watching `/dev/input`, with no udev to say which are joysticks, and takes any with a button and two axes. Steam Input gives a game a virtual pad (28de:11ff) for each real one, and tells SDL games which real ones to ignore. Both are read in source and documentation: no controller has been connected to the Linux app.

## Pointer mode

Script-made events were weighed and dropped: they are untrusted, so they give no user activation (sound, fullscreen, pop-ups) and no default actions a game may count on, and the app can run script only in the top frame, so they never reach a cross-origin game frame. Moving the system's pointer was dropped because there is only one.

Measured on macOS 27.3, 2026-12, with two WKWebViews in one window, then in the app with two simulated pads on a page with a cross-origin frame: `mouseDown:`, `mouseDragged:`, `mouseUp:` and `scrollWheel:` called on a webview give trusted events in the frame under them, in both panes at once. `mouseMoved:` gives none, as WebKit takes moves from its own tracking area; `mouseDragged:` with no button held gives a plain `mousemove`. A page's `event.buttons` comes from `NSEvent.pressedMouseButtons`, the real mouse's, so the app answers that call itself while it hands an event over. On Windows the app sends `Input.dispatchMouseEvent` through WebView2's DevTools protocol, since `SendMouseInput` belongs to composition hosting, which wry does not use; that path has been type-checked only.

Pressing on a link, an image or a `draggable` element and moving makes WebKit start the system's drag, which follows the real mouse and its button. Measured in the same run on macOS 27.3, 2026-12, in both panes and in a cross-origin frame: the page got `dragstart` and never `dragend`, and the app then did not quit when told to. Chromium's input through DevTools is reported to start the system's drag as well; that was not tested.

A hold is short and frequent, and a game may pause or ask for the controller each time one disconnects, so the pad stays connected through it. Only the left trigger is taken from games, so the right one still works in them.

The first build moved the pointer on every stick reading and drew it in the page on both platforms, and it lagged in a real game. Measured on macOS 27.3, 2026-12, with two simulated pads: at 1,000 readings a second a light page got about 1,500 moves a second, where a mouse sends about 125; and on a page busy for 25 ms a frame, the page's call to draw the arrow came 12 ms late at the median and 24 ms at the 95th percentile, before the wait for its frame. A view of the app's own over the webview moves in 0.2 ms at the median whatever the page does. Nothing of the app's can lie over a WebView2 hosted in a window without a window of its own, so Windows keeps the page's arrow.

On Linux the webview's widget is handed GDK events. In WebKitGTK 2.52.6 and 2.54.4 (2026-12) a page saw them as trusted, a drag kept `buttons` at 1, and two presses gave a `dblclick`. A smooth scroll by one moved a page by its webview's size in that direction to the power 2/3, which the deltas are divided by. Keeping the widget from taking the focus during a press did not keep the page from it: WebKit asks for it afterwards.

## What a page sees

Reading pads natively does not stop a page seeing them through the browser's own Gamepad API, and both WKWebView and WebView2 expose every connected pad to whichever page has focus. Without the shim the focused pane would see both players' pads, and the other pane none. Replacing `Navigator.prototype.getGamepads` and dropping trusted connection events hides the browser's view entirely, so a pane sees only what the router gives it.

The trusted-event guard is not covered by `app/test/gamepad-shim.test.ts`: jsdom cannot construct a trusted event, and its `isTrusted` cannot be redefined. It was checked by reading only (2026-12).

The snapshot reaches child frames by `postMessage` because the app can evaluate script only in a webview's top frame, and games are often embedded cross-origin (itch.io serves each game from its own origin in an iframe).

A page can always reach a same-origin child window, and that window's own `navigator.getGamepads` shows the browser's pads unless the shim runs there. Whether WKWebView and WebView2 run document-start scripts in `about:blank` and `srcdoc` frames was not tested, so the shim does not depend on it: it installs from the parent wherever a page could reach the child. Nothing can intercept `frames[i]`, so the shim adopts new frames when any DOM insertion method returns, and a page can never index a frame before that point. A frame built by the HTML parser is caught by the initial sweep, by `contentWindow`, or by the capture-phase `load` listener. Adopted frames get snapshots by direct call, not by message. That makes delivery synchronous, and it works where `event.source` is not set (jsdom). Each entry is keyed to the child's `Navigator` constructor, because a frame's WindowProxy survives navigation while its realm does not.
