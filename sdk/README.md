# `bounce`: storage for a page running in Bounce House

Include [`bounce.js`](bounce.js) with a script tag ahead of your own scripts, and `window.bounce` is there for them everywhere. In any browser it is the same object over `localStorage`, with one placeholder player. In Bounce House the script also offers your page to the household: the toolbar warns that the page is not saving, a parent allows it, and the page reloads with the real `bounce`, defined before its first script runs. Types are in [`bounce.d.ts`](bounce.d.ts).

```js
bounce.version            // 1
bounce.player             // { id, color, avatar }: who is playing in this pane
bounce.storage            // this player's data for this app
bounce.shared             // data every player of this app in the household shares

// bounce.storage and bounce.shared have the same five methods
await bounce.storage.get("progress")           // the value, or undefined
await bounce.storage.set("progress", { level: 4 })
await bounce.storage.delete("progress")
await bounce.storage.keys("levels/")           // sorted; the prefix is optional
const stop = bounce.storage.onChange((key, value) => {})
```

| Member | What it does |
|---|---|
| `player.id` | A string that is stable for this player in this app, and different in every other app. |
| `player.color` | The player's color, as `#rrggbb`. |
| `player.avatar` | One character to show for the player. Usually an emoji; it can be several code points, so never index or slice it. |
| `get(key)` | Resolves to the value, or `undefined` when the key has none. |
| `set(key, value)` | Resolves once the value is saved. Rejects with an error named `QuotaExceededError` over a size limit, or a `TypeError` for a bad key or value; either way nothing is written. |
| `delete(key)` | Resolves whether or not the key had a value. |
| `keys(prefix?)` | Resolves to an array of the keys that have a value, sorted by code point, optionally only those starting with `prefix`. |
| `onChange(fn)` | Calls `fn(key, value)` when another document writes a key this one can read, with `undefined` for a delete. Never called for this document's own writes. Returns a function that stops it. |

- **Keys** are strings of 1 to 256 UTF-8 bytes. Use `/` to group them and `keys("group/")` to list a group.
- **Values** are anything `JSON.stringify` accepts, or a `Uint8Array`. A JSON value comes back as `JSON.parse` of its text, so a `Date` returns as a string and `undefined` properties are dropped; a `Uint8Array` comes back as a `Uint8Array`. Other typed arrays and `ArrayBuffer` are refused: wrap them in a `Uint8Array`.
- **Limits**: 1 MB (1,048,576 bytes) per value; 5 MB per player in `bounce.storage` and 5 MB in `bounce.shared`, counting keys and values.
- **There are no transactions.** Two players writing the same `shared` key overwrite each other, last write wins; give each player their own key (`"scores/" + bounce.player.id`) and combine on read.
- **`bounce` cannot be replaced**, so a classic script must not declare a top-level `let bounce` or `const bounce`: that is a `SyntaxError`, and a top-level `var bounce = …` does not replace it. Use `window.bounce` directly, or declare inside a module or a function.
- **Saves do not move by themselves.** Until a parent allows your page, a player's progress is in the fallback's `localStorage`; afterwards `bounce.storage` starts empty. To carry progress over, read the old keys from `localStorage` on the first run where `bounce.player.id` is not `"local-player"` and `set` them.
- **Check `bounce.version`** before relying on a member this page does not list. Existing members never change meaning.

## Titles

An app with many things inside it, such as game files, can ask a parent to allow each one, and keep to the daily limits a parent sets: one for the title, if any, and one for its category, candy or veggies. `remainingMs` is the lesser. Check `bounce.titles` before using it.

```js
let t = await bounce.titles.request({ id: gameHash, name: "Concentration Room" })
// { id, approved, remainingMs }: remainingMs is null when there is no limit
if (t.approved) t = await bounce.titles.play(gameHash)   // rejects when not allowed or out of time
bounce.titles.onChange(t => { if (!t.approved || t.remainingMs === 0) saveAndStop() })
await bounce.titles.play(null)                           // stopped playing
```

- **`request`** shows a parent the name, and resolves at once; `onChange` hears the answer.
- **Stop by yourself** when time runs out: Bounce House reloads the pane 20 seconds later.
- The fallback allows every title, with no limit.

The fallback keeps everything in this browser's `localStorage` for the page's origin, under keys starting `bounce:1:`, with a `Uint8Array` held as base64. There `onChange` hears other tabs of the same origin.
