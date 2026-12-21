# Panes: rationale

## Profiles

Everything measured here was measured on Windows 11 with WebView2 runtime 159.0.4402.72, Tauri 2.13.1 and wry 0.58.2, 2026-12, by driving the running app through WebView2's DevTools port with `app/storagetest.html` in both panes.

Neither engine lets a live webview change its browsing data: a WebView2 controller takes its profile name in the options it is created with, and a WKWebView takes its `WKWebsiteDataStore` in its configuration. So a pane that changes profile needs a new webview. Tauri builds a child webview's profile from `WebviewBuilder::profile_identifier`, and has no call to change it afterwards.

How the pane is replaced: `Webview::close` on the old one, then `Window::add_child` with a builder of the same label, at the rectangle the layout gives that pane now. Read in Tauri's source: `close` drops the native webview and removes the label from the manager at once, so the label is free for the next `add_child`; both are messages to the one event loop, handled in the order sent. Keeping the label means the capability that names the two panes, the lookups by label that push gamepad snapshots and storage changes, and the layout on resize all reach the new webview with no change. A fresh label for each replacement was weighed and dropped: the capability would need a pattern in place of two names, and every lookup a table from pane to label. Panes never overlap, so the new child window's place in the z-order shows nowhere.

The new webview opens on the start page and navigates afterwards because the storage script is installed on the native handle once the webview exists, and that install is asynchronous: a webview built directly on an app's address could create that document first, with no `bounce`. The cost is that the pane's history after a change is the start page and then the address, as it is for any pane after its first navigation. The gamepad shim is in the builder, so it has no such window.

Measured: a change took about 170 ms. The other pane kept a marker set on its `window` and its history length through each change of its neighbour. A cookie and a `localStorage` key set in one pane were absent in the other while the panes were on different profiles, and present once both were on one; a third profile started with neither. The app's data directory held one `WV2Profile_<identifier>` folder per profile. After a restart each pane was on the profile it was left on, with that profile's cookie. The app's snapshot call arrived in a replaced pane at the same rate as in the other (five in 2.6 s, counted by a debugger breakpoint on `__bouncehousePads`); no physical pad was connected, so no button was read in a replaced pane.

Measured, for an older store: the build before this one made a store with two profiles, a cookie and a saved entry in each pane, and a changed color on the right pane's profile. This build opened it with both profiles, each pane on its own, and every cookie, entry and player ID as it was.

A failed change is not silent because the pane that asked is the only thing that can tell a person their sign-ins are elsewhere. Not exercised: WebView2 refusing to create a webview for a profile. The paths that put the pane back were read, not run; a change to a profile ID the store does not have was run, and left the pane where it was with the error in the toolbar.

Not tested on macOS: all of it. Unverified there: that `close` followed by `add_child` under the same label works on WKWebView; that two live webviews on one `WKWebsiteDataStore` identifier share cookies and storage as they are written; that the script replaced on the native handle is in place before the navigation that follows it; and that `app/src-tauri/capabilities/panes.json` still matches the replaced webview.
