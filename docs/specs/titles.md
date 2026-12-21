# Titles

> - Owns `bounce.titles`: the titles in an app that a parent allows one by one, each profile's daily play time with each, and how the app stops a page whose time is up. Its calls cross by `docs/specs/app-storage.md` -> "Bridge".
> - The first app that uses it is the retro player, `docs/specs/retro.md`.

## The titles object

A **title** is one thing inside an app that a parent allows by itself, such as one game file in an emulator. The app names it with an ID (1 to 128 UTF-8 bytes, no control characters) and a name a parent reads (1 to 200 characters).

| Member | Contract |
|---|---|
| `titles.get(id)` | Resolves to the title's status. |
| `titles.request({ id, name })` | Resolves to its status. When it is not allowed, the toolbar asks a parent for it ("Toolbar"). |
| `titles.play(id)` | Starts counting this profile's play time with an allowed title and resolves to its status. Rejects with an `Error` when it is not allowed or has no time left today. `play(null)` stops counting and resolves to `undefined`. |
| `titles.onChange(listener)` | Calls `listener(status)` when a title is allowed or disallowed, gets a new limit, or runs out of time, in every document of the app in each pane that shows it. Returns a function that stops it. |
| Status | A frozen `{ id, approved, remainingMs }`. `remainingMs` is what this profile has left of the title today, or `null` when there is no limit or it is not allowed. |

- **Must check title IDs and names in the store**, whatever the shim already refused; a bad one rejects with a `TypeError`.
- **Must make allowing household-wide**: one answer covers every profile, and its daily limit applies to each profile separately.
- **Must count play time per profile, per title and per local day, only from `play(id)` until the next `play`, the pane loading another document, or the time running out.**
- **Must tell a page when its title runs out of time or is disallowed, and reload its pane 20 seconds later if it still shows that app and has not called `play` since.** The page is to stop by itself before then, saving first.
- **Never show a page anything about another profile's play time, or about titles it did not name.**
- **Must allow every title, with no limit, in `sdk/bounce.js`**, where no parent can be asked.

Source of truth: `Titles` in `app/src-tauri/src/titles.rs`; `titleOf` in `app/src-tauri/shim/bounce.js`; `titles` in `sdk/bounce.js`.

## Toolbar

A page's request shows as a warning beside its pane's address. A parent answers with a daily limit or none, or declines for now. While a pane plays a title the toolbar shows the time left, and a parent changes the limit or stops allowing the title there.

- **Must ask about a request only while its pane shows the app that made it.** A request lasts until the pane loads another document, and the newest one in a pane replaces the last.
- **Must say, wherever the toolbar asks, that the answer is a parent's.** Nothing checks that a parent answered (**titles-next**).

Source of truth: `TitleChip` in `app/src/Toolbar.tsx`; `allow` in `app/src-tauri/src/titles.rs`.

## Records

Two records join the local store (`docs/specs/app-storage.md` -> "Local store"):

| Record | Holds |
|---|---|
| Title | Its app, ID, name, and daily limit or none. |
| Play time | Its app, title, profile, local day, and milliseconds played. |

- **Must forget a title's play time when it is disallowed, and both when their app is removed.**
- **Never count play time for a title that is not allowed.**

Source of truth: `SCHEMA_2` in `crates/bounce-store/src/lib.rs`; `allow_title` in `crates/bounce-store/src/titles.rs`.

## Future

**Scope: titles-next** — near-term, in order:

1. **Run it on macOS**, with `app/storagetest.html` and the retro player.
2. **The parent gate** that storage-next brings, checked before allowing, changing or disallowing a title.
3. **Titles in parent settings**: allow one ahead of time, and change or disallow one nobody is playing.
4. **A limit per profile**, for kids of different ages.
