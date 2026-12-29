# App storage

> - Owns `window.bounce`: the storage API a page in a pane calls, which pages have it, what an entry is, the local database behind it, and how a call crosses from a page to the app. The panes, and the trust boundary this is an exception to, are `docs/specs/panes.md`.
> - Read "Bridge" before touching `app/src-tauri/shim/bounce.js` or `app/src-tauri/capabilities/panes.json`.

## The bounce object

A document of an app (see "Apps") has `window.bounce`:

| Member | Contract |
|---|---|
| `version` | `1`. |
| `player.id` | 32 hex digits. Stable for one profile in one app, different in every other app, and never an ID the store keeps. |
| `player.color` | The profile's color, as `#rrggbb` in lowercase. |
| `player.avatar` | The profile's avatar: exactly one grapheme cluster. |
| `storage`, `shared` | This profile's entries for this app, and the household's. Each has the five methods below. |
| `get(key)` | Resolves to the value, or `undefined` when the key has none. |
| `set(key, value)` | Resolves once the value is durable on this device. Rejects, writing nothing, with a `DOMException` named `QuotaExceededError` over a size limit, or a `TypeError` for a bad key or value. |
| `delete(key)` | Resolves whether or not the key had a value. |
| `keys(prefix?)` | Resolves to the keys that have a value, in code point order, optionally only those starting with `prefix`. |
| `onChange(listener)` | Calls `listener(key, value)` for each write another document makes to an entry this one sees, with `undefined` for a delete. Returns a function that stops it. |
| `titles` | `docs/specs/titles.md`. |

- **Must define `bounce` at document start, complete and frozen, as a property the page can neither write nor reconfigure** (rationale).
- **Must define `bounce` only in a top-level document inside an app's URL scope, and in that document's same-origin frames.** Every other document has no `bounce` property at all. A frame's `bounce` belongs to the top document's app whatever the frame's own URL, and is made of the frame's own window's objects.
- **Never give an app the profile's nickname, or anything about the profile beyond the three `player` members.**
- **Never call `onChange` for a document's own writes.** A frame and its top document are two documents, and hear each other.
- **Must reload every pane on a profile that shows an app when that profile's color or avatar changes**, so `player` is never stale. A nickname change reloads nothing.
- **Never change what an existing member means.** A new capability is a new member; there are no transactions, queries or messaging.
- **Must reject every call with an `Error` once the document's URL is outside its app's scope**, as after `history.pushState`.
- **Must keep `sdk/bounce.js` to this table**: outside Bounce House it defines the same object over `localStorage` with one placeholder player, and where `bounce` already exists it does nothing. `sdk/README.md` describes the API to a page's author.

Reserved: `player.id` is derived from the household's ID, the profile's household-wide ID and the app's ID and from nothing kept per device, so that every device of a household gives an app the same player (**storage-next**).

Source of truth: `install` in `app/src-tauri/shim/bounce.js`; `player_id` in `crates/bounce-store/src/lib.rs`; `area` in `sdk/bounce.js`. `app/storagetest.html` exercises every member in a pane.

## Apps

An **app** is a page added to the household: a title, an app ID (a UUID) and a **URL scope**, which is an origin plus a path prefix that starts and ends with `/`. A URL is in a scope when its scheme, host and port are the origin's and its path starts with the prefix.

- **Must namespace storage by app ID, never by origin.** Removing an app and adding its page again makes a new app, with empty storage and new player IDs.
- **Never let two apps have the same URL scope.** Where scopes nest, the longest path prefix wins.
- **Must delete an app's entries when the app is removed**: values, deletions and prior versions.
- **Must apply an added or removed app without a restart**: every pane's next document sees it, and a pane showing a page in that app's scope reloads.
- Apps that share an origin share the browser's same-origin trust: a scope separates their entries, not their scripts.

A page becomes an app by an **offer**: a top-level document outside every app calls `window.__bouncehouseOffer()`, which `sdk/bounce.js` does for it, and the toolbar then warns beside that pane's address that the page is not saving, and asks a parent to allow it.

- **Must add an app only for a page that offered, in the pane it offered from, while that pane still shows a page in the offered scope.** Nothing else adds one: not a page, and not the toolbar by itself.
- **Must take the app's scope and title in Rust**, the scope from the origin and directory of the pane's URL and the title from its document; an offer carries nothing (rationale).
- **Must make allowing and stopping household-wide**: one answer covers every profile, and stopping removes the app.
- **Must say, wherever the toolbar asks, that the page will see each player's avatar and color and nothing else about them, and that the answer is a parent's.** Nothing checks that a parent answered (**storage-next**).
- **Never copy what `sdk/bounce.js` kept in `localStorage` into the app's entries** (rationale).

Source of truth: `resolve` in `crates/bounce-store/src/scope.rs`; `add_app` and `offered` in `app/src-tauri/src/storage.rs`; `SaveChip` in `app/src/Toolbar.tsx`.

## Entries

An **entry** is one stored value, addressed by app, scope (`storage` or `shared`), owner (a profile, or the household) and key.

| Part | Rule |
|---|---|
| Key | A string of 1 to 256 UTF-8 bytes, with no lone surrogate. |
| Value | Anything `JSON.stringify` writes, kept as that text, or a `Uint8Array`. It comes back as the same kind. Another typed array or an `ArrayBuffer` is a bad value. |
| Size | 1,048,576 bytes a value. 5 × 1,048,576 bytes per profile per app in `storage`, and per app in `shared`, counting the keys and values of entries that have a value. |
| Metadata | Modified time, the writing device's ID, and whether it is a deletion. |

- **Must check keys, values and sizes in the store**, whatever the shim already refused: a page can send a call without it.
- **Never count a deletion or a prior version against a quota.**
- **A `shared` entry is seen by every document of the app; a `storage` entry by the app's documents in panes on its profile.** Two panes on one profile share that profile's entries, and `onChange` carries each one's writes to the other.

Reserved: a deletion stays as a row, and every entry carries its modified time and writing device, so that devices can later merge their entries without a migration (**storage-next**).

Source of truth: `set` in `crates/bounce-store/src/lib.rs`; `push_change` in `app/src-tauri/src/storage.rs`.

## Local store

One SQLite database the app owns, `store/household.sqlite3` in its local data directory, beside the webview profiles and inside none.

| Record | Holds |
|---|---|
| Household | Its ID. Created at first launch. |
| Device | Its ID and name, each profile's browsing-data identifier, and each pane's profile. |
| Profile | Its household-wide ID, nickname, color, avatar, parent or kid role, and whether kid safe is on (`docs/specs/kid-safe.md` -> "Which profiles"). |
| App | Its ID, title and URL scope. |
| Entry | The current value or deletion, with its metadata. |
| Prior version | The last five values an entry had on this device. |
| Title, play time, categories | `docs/specs/titles.md` -> "Records". |

- **Must keep a profile's household-wide ID separate from its browsing-data identifier** (`docs/specs/panes.md` -> "Profiles"), which only this device's record holds.
- **Never store an entry in a webview profile.**
- **Never show an app a prior version.** Nothing reads them yet (**storage-next**).
- **Must accept any single grapheme cluster as an avatar**, including one this system cannot draw, and reject anything longer or empty.
- **Must create the pilot profile with the store, and any other profile only when a person adds one** (`docs/specs/panes.md` -> "Profiles").
- **Must give a new profile a nickname, a color and an avatar that no profile has yet, while the built-in ones last**: `Player N`, and the first unused of `COLORS` and of `AVATARS`, which are single emoji of Unicode 9 or older (rationale).
- **Must keep every profile of a store an older build made, with its browsing-data identifier, and each pane on the profile it had.** The left pane's profile there is the pilot profile.
- **Must run on a store in memory when the household store won't open, and leave the file as it was** (rationale): every pane on the pilot profile and no apps, so no page has `bounce` and `sdk/bounce.js` keeps its entries in `localStorage`; no page is offered, and adding an app or a profile or changing one is refused with an error that says saving is off. Nothing outlives the run. The toolbar says so (`docs/specs/startup.md` -> "Degraded start").
- **Must accept as a nickname 1 to 40 characters, trimmed.** The toolbar's profile bar edits a profile's nickname, color and avatar.

Reserved: the household's, the profiles' and the apps' IDs are random UUIDs made once and never derived from this device, so that they can be the same on every device of a household (**storage-next**).

Source of truth: `Store` in `crates/bounce-store/src/lib.rs`; `Storage` in `app/src-tauri/src/storage.rs`.

## Bridge

A page's call leaves through the webview's `postMessage` channel as one Tauri command, `bounce_call`. The answer, and other documents' changes, come back as script the app evaluates in the pane's top frame, which calls `window.__bouncehouseStore`.

- **Must give panes `bounce_call` and nothing else.** `app/src-tauri/capabilities/panes.json` names the pane webviews and that one permission, and no toolbar command ever joins it. An offer ("Apps") is a `bounce_call` too, the only one served outside an app.
- **Must stamp the app and the profile in Rust, from the pane's label and its top-level URL as the message arrives**, on the main thread before any other thread touches it, and never from anything the page sends (rationale).
- **Must refuse a call that does not carry the token issued to that pane for that app.** A token is random, made per run and again when the pane's webview is replaced, and narrows the stamp without replacing it: it keeps a document that was unloaded, or that moved its URL into another app's scope, from being taken for the app now showing (rationale).
- **Never depend on a request the page's Content-Security-Policy can veto**: no `fetch`, no custom protocol (rationale).
- **Must replace each pane's document-start script when an app or a profile changes**, through the webview's native handle; it runs in every frame, after the gamepad shim (rationale).
- **Must run store work on one thread, in the order calls arrived**, so a document's calls take effect in the order it made them.
- **Never load the storage shim into the toolbar.**

The shim reaches a same-origin frame no script ran in through the gamepad shim's adoption hook (`docs/specs/gamepad-routing.md` -> "What a page sees").

Source of truth: `call` in `app/src-tauri/src/storage.rs`; `DocumentScript` in `app/src-tauri/src/native.rs`; `app/test/bounce-shim.test.ts` pins that a page which patches `JSON` never sees the invoke key or a token.

## Future

**Scope: storage-next** — near-term, in order:

1. **Run it on macOS.** Nothing in "Bridge" has run on WKWebView; check it there with `app/storagetest.html` before a release.
2. **A parent gate**: a parent's approval on their phone, which the toolbar waits for before it allows or stops an app. It needs a joined computer, the first step of **family-data**.
3. **Parent settings** in place of the toolbar's profile bar: an app's title and scope, a profile's role, an avatar picker whose emoji Windows 10 and macOS 14 both draw.
4. **Prior versions for a parent**: restore and export.
5. **Sync** between the devices of a household ("Syncing entries"), with the third step of **family-data**.
6. **A window a page opens** is a top-level document of its own: decide whether it has `bounce` once `docs/specs/panes.md` settles where it opens.
7. **A catalog of apps we host**, each with an ID we assign, the same in every household, and added without a page's offer.

### Syncing entries

- **Must keep the later of two writes to one entry**, by modified time and then device ID, lowering a time ahead of the server's clock to the server's. The other becomes a prior version on the device that wrote it.
- **Must send the latest value of an entry, not every write.**
- **Must make a document's first read wait for one sync** when the device is online, giving up after a short time. A new device would otherwise show no save, and the app's fresh start would replace the real one.
- **Must keep a deletion as long as its app**, so a device back from a long absence cannot restore the key.
- **Never stop the API when sync stops.** Calls work on the local store, and writes are sent when sync resumes.
- **Never sync browsing data, prior versions or gamepad routes.**

Undecided: whether to ask a kid which save to keep when two computers changed it since they last synced; whether devices encrypt values before sending them; and saves of 1–100 MB, which native emulators would need.
