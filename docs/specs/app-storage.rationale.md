# App storage: rationale

Everything measured here was measured on Windows 11 with WebView2 runtime 159.0.4402.72, Tauri 2.13.1 and wry 0.58.2, 2026-12, by driving the running app through WebView2's DevTools port: a page served with `Content-Security-Policy: default-src 'self'; connect-src 'self'`, the same page in both panes, and `app/storagetest.html`.

## The bounce object

A page's first script must be able to read `bounce.player` without waiting, so the object cannot arrive by message after load. It arrives in the document-start script itself: the script carries, for every app, the scope, the pane's token and the pane's player, and picks the app by the document's own URL. Measured: a script tag at the top of the page's body saw `typeof bounce === "object"` and the right `player.id`, before and after a restart of the app.

A property that is neither writable nor configurable is the only kind a page cannot replace, and it has a cost a page's author meets: a classic script that declares a top-level `let bounce` or `const bounce` is a `SyntaxError`. `sdk/bounce.js` defines the same kind of property so the error shows up in any browser, and `sdk/README.md` says so.

A getter on `window` that decides lazily was considered, to let the script be fixed at webview creation, and dropped: it leaves `"bounce" in window` true on every page that is not an app.

Values cross the bridge as JSON text or base64, so a frame's values are built from that frame's own `JSON` and `Uint8Array`: an object from the top window would fail `instanceof` in the frame.

## Apps

The toolbar first added any page a pane showed, from a control beside the address. An offer replaced it so that the warning appears only where saving would do something: on a page written against `bounce`. A page that offers without being one gains a warning chip and nothing else, and a warning is the right thing to show beside it.

The offer has to be a message, because nothing else about a page tells the app it uses `bounce`. It carries no title or scope: both would be the page's word, shown to a parent as the app's. The app reads them itself, and checks the scope again when the parent answers, so an offer made by one page cannot be spent on the page a pane moved to.

The question is asked in the toolbar strip, which it takes over while open. A native dialog was tried first and dropped: Tauri's dialog plugin at 2.9.0 needs a newer Rust than this workspace's 1.92 and brings a file-system plugin with it, and the toolbar webview is too short to hold a dialog of its own.

Nothing checks that a parent answered: a profile has a role, but no pane knows who is holding the pad, and a check a kid passes by picking the other profile would say more than it does. The wording is the whole gate until a parent can approve on their phone.

Fallback saves stay where they are because `localStorage` is the page's, in a webview profile, and the app does not read a page's storage. Measured: after allowing, a key the fallback had saved was `undefined` in `bounce.storage` and still in `localStorage`, where the page can read it and copy it across.

Measured, in the left pane: a page that never offered could not be added (`add_app` refused); a page including `sdk/bounce.js` ran on the fallback and raised the warning; allowing reloaded it with the profile's player; stopping reloaded it onto the fallback, offering again.

## Entries

Measured with both panes on one profile and the storage check in each: a document in the left pane heard every `storage` and `shared` write the right pane's document made, a megabyte value included, and read the value back; both saw one `player.id`. With the right pane on a profile of its own, it heard the left pane's `shared` write and not its `storage` write, read `undefined` for the left profile's key, and had another `player.id`.

## Local store

When the store won't open, a store in memory was chosen over refusing every call: it opens both panes on the pilot profile, whose browsing data is a constant and so needs no store to find, and every path that reads the directory works unchanged. It has no apps, so no page is told its saves are durable when they are not: a game built on `sdk/bounce.js` falls back to `localStorage` as it would outside Bounce House, and those saves stay in the pilot profile's browsing data. A profile added to it would get browsing data on disk that no store remembers, so that is refused too.

The built-in avatars are single code points from Unicode 9 or older, with no variation selector or joiner, because those are what the emoji fonts of both Windows 10 and macOS 14 hold; a newer emoji draws as an empty box on Windows 10. Read from the Unicode version of each, not drawn on either system: the check ran on Windows 11 only.

The pilot profile's browsing-data identifier is the one the left pane had when each pane had a fixed profile, so the left pane's profile in such a store is the pilot profile without a rename, and a new install's first profile is the same one a migrated install has. The measurements of a migrated store are in `docs/specs/panes.rationale.md`.

## Bridge

A call the page made before its pane changed profile is stamped with the profile the pane was on when the message arrived, and its answer goes to a webview that no longer exists. Measured: 400 writes sent without waiting, and the pane changed 150 ms later; every one that was stored was the old profile's, the new profile's document saw none, and the app carried on.

The page-to-app direction did not exist before this: the gamepad snapshots only flow the other way.

What Tauri offers, and what each came to:

- **Tauri's own `invoke`, under a capability with remote URLs.** It works, including under the strict policy: its first attempt is a `fetch` to `http://ipc.localhost`, the policy blocks it (measured: `TypeError: Failed to fetch`), and it falls back to `postMessage` for the rest of the document. The cost is a console warning and a policy violation in every document, and, read in Tauri's source, results that are objects come back through a second `fetch` unless the message says the custom protocol is blocked. A page can also replace `window.__TAURI_INTERNALS__` before a call.
- **A custom protocol.** Not built. Every way a page can reach one (`fetch`, XHR, an image, a frame) is governed by a directive of the page's policy.
- **A native message handler of our own**, beside Tauri's (`WebMessageReceived`, `WKScriptMessageHandler`). Not built. It would give the sender's URL directly, but needs an Objective-C class this project cannot yet test, and on Windows Tauri's handler would still receive every message.
- **Chosen: the channel Tauri's fallback uses, called directly.** The shim posts Tauri's own invoke envelope through `chrome.webview.postMessage` (WebView2) or `webkit.messageHandlers.ipc.postMessage` (WKWebView), marked as custom-protocol-blocked, so nothing is ever fetched. Tauri checks the invoke key and the capability as for any command; the envelope needs the key, which `AppHandle::invoke_key` gives. The app answers by evaluating script, which no page policy governs, into a function the shim defined at document start; it does not use Tauri's response path, so a page that tampers with Tauri's globals breaks nothing.

The invoke key is in the shim's source in every document of a pane, exactly as it is in Tauri's own injected script, and a top-level page can already obtain it by patching `fetch` under Tauri's `invoke`. It gates frames that have no script of ours, not pages; what a page may do is decided by the capability and by the stamp.

The stamp reads `Webview::url`, which is WebView2's `Source`: the top-level document's URL at the moment the message is handled, not the sender's. Two consequences were measured. A document that unloads can still send: a page outside any app posted `set` calls from `pagehide`, `unload` and just before navigating to an app's page, and none was written, because none carried the app's token; without the token those calls would be stamped as the app. And `Source` trails `history.pushState` by a moment: a call made in the same task as a `pushState` back into scope was refused, and one made 300 ms later was served. The command is handled outside Tauri's generated handler for the same reason, so that the URL is read on the main thread as the message is delivered and not after a hop to a worker.

The token is secret from other documents, not from the app's own page: the shim takes `postMessage` and `JSON.stringify` at document start and builds the envelope from strings alone, so the page never sees it in passing, but nothing depends on that.

The document-start script cannot be Tauri's `initialization_script`, which is fixed when the webview is built, while apps are added later and a player's ID differs per app. Tried or weighed:

- **Rebuilding the pane's webview** with a new script. Not built: it discards the page and its history, in both panes, each time any app or profile changes.
- **Chosen: replacing the script on the native handle.** On WebView2, `AddScriptToExecuteOnDocumentCreated`, then `RemoveScriptToExecuteOnDocumentCreated` for the one it replaces; added first, so no document is created with neither, and the shim does nothing where `bounce` is already defined. Measured: adding an app made `bounce` appear in the adding pane after its reload and in the other pane's next document; removing it made both panes showing it reload without `bounce`.
- On WKWebView the controller removes user scripts only all at once, so the code reads `userScripts`, clears them, and adds back every script but its own, which it knows by a marker comment, with the new one last.

Not tested on macOS: the whole bridge. The macOS code type-checks against `aarch64-apple-darwin` and CI builds it, and that is all. Unverified there: that re-added user scripts keep running in order after `removeAllUserScripts`; that `webkit.messageHandlers.ipc` is present at document start and its messages reach Tauri with a URL the capability's patterns match (`tauri://localhost` for the bundled pages); that `WKWebView.title` is read correctly; that an offer arrives; and whether WebKit delivers a message from an unloading document.

Not tested on either engine: a pane showing a page with a sandboxed or `srcdoc` frame, and whether WebView2 delivers a frame's own `postMessage` to the app. A frame never posts: it calls through its top document.

Store work is off the main thread because a durable write waits on the disk, and the main thread also carries every gamepad snapshot to the panes.
