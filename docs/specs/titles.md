# Titles

> - Owns `bounce.titles`: the titles in an app that a parent allows one by one; candy and veggies, the categories every app and title is in; each person's daily play time; and how the app stops a page whose time is up. Its calls cross by `docs/specs/app-storage.md` -> "Bridge".
> - The first app that uses it is the retro player, `docs/specs/retro.md`.

## The titles object

A **title** is one thing inside an app that a parent allows by itself, such as one game file in an emulator. The app names it with an ID (1 to 128 UTF-8 bytes, no control characters) and a name a parent reads (1 to 200 characters).

| Member | Contract |
|---|---|
| `titles.get(id)` | Resolves to the title's status. |
| `titles.request({ id, name })` | Resolves to its status. When it is not allowed, the toolbar asks a parent for it ("Toolbar"). |
| `titles.play(id)` | Starts counting this person's play time with an allowed title and resolves to its status. Rejects with an `Error` when it is not allowed or has no time left today. `play(null)` stops counting and resolves to `undefined`. |
| `titles.onChange(listener)` | Calls `listener(status)` when a title is allowed or disallowed, gets a new limit, or runs out of time, in every document of the app in each pane that shows it. Returns a function that stops it. |
| Status | A frozen `{ id, approved, remainingMs }`. `remainingMs` is what this person has left of the title today, the lesser of its own limit and its category's, or `null` when neither has one or it is not allowed. |

- **Must check title IDs and names in the store**, whatever the shim already refused; a bad one rejects with a `TypeError`.
- **Must make allowing computer-wide**: one answer covers everyone, and each limit applies to each person separately.
- **Must count play time per person, per day (`docs/specs/family-data.md` -> "Time"), toward the title and toward its category, only from `play(id)` until the next `play`, the pane loading another document, or the time running out.**
- **Must count a person playing in several panes once toward a category**, and once toward a title it plays in several.
- **Must tell a page when its title runs out of time or is disallowed, and reload its pane 20 seconds later unless it has called `play` or the pane has loaded another document since.** A `history.pushState` out of the app's scope does not spare it. The page is to stop by itself before then, saving first.
- **Never show a page anything about another person's play time, or about titles it did not name.**
- **Must allow every title, with no limit, in `sdk/bounce.js`**, where no parent can be asked.
- **Never apply a limit, or count play time, while saving is off** (`docs/specs/app-storage.md` -> "Local store"): the limits and today's time are in the store that would not open (`docs/specs/startup.rationale.md`). No page has `bounce` then, so a page on `sdk/bounce.js` plays every title, and every change to a title, a category or a limit is refused. The parent's notice says limits are off.
- **Must keep pages playing when the play-time counter can't start or stops**, with limits off for the rest of the run and the toolbar saying so (`docs/specs/startup.md` -> "Degraded start"). A pane told to stop still reloads after the counter stops; if it never started, none reloads.

Source of truth: `Titles` in `app/src-tauri/src/titles.rs`; `titleOf` in `app/src-tauri/shim/bounce.js`; `titles` in `sdk/bounce.js`.

## Categories

Every app is **candy** or **veggies**, and so is every title. A parent picks one for each, or leaves it on **Default**, where a title inherits its app's category and an app inherits the computer's default, which starts as candy. Each category has a daily limit per person, or none.

- **Must show an inherited category as inherited**, wherever the toolbar shows a category: "Default: 🍬 Candy" in a picker, a dimmed mark on a chip. It never reads as a parent's pick.
- **Must apply a change of category or limit to a title being played at once**: time counted so far stays with the category it was counted under.
- **Never show a page its category**, or its category's limit.

Source of truth: `Choice` in `crates/bounce-store/src/categories.rs`; `CategorySelect` in `app/src/Toolbar.tsx`.

## Toolbar

A page's request shows as a warning beside its pane's address. A parent allows it in a category, with a daily limit of its own or none, or declines for now. While a pane plays a title the toolbar shows its category and the time left; there a parent changes the title's category, its own limit and its category's, or stops allowing it. The "Saving" chip of an app shows its category; there a parent changes the app's category, the default, and the category's limit.

- **Must ask about a request only while its pane shows the app that made it.** A request lasts until the pane loads another document, and the newest one in a pane replaces the last.
- **Must say, wherever the toolbar asks, that the answer is a parent's.** Nothing checks that a parent answered (**titles-next**).

Source of truth: `TitleChip` in `app/src/Toolbar.tsx`; `allow` in `app/src-tauri/src/titles.rs`.

## Records

These records join the local store (`docs/specs/app-storage.md` -> "Local store"):

| Record | Holds |
|---|---|
| Title | Its app, ID, name, own category or none, and own daily limit or none. |
| Play time | Its app, title, person, day, and milliseconds played. |
| Category limit | A category's daily limit; none when absent. |
| Category time | Its person, day, category, and milliseconds played. |

The computer also keeps its default category, and an app its own category or none.

- **Must forget a title's play time when it is disallowed, and both when their app is removed.** Category time stays: it was spent.
- **Never count play time for a title that is not allowed.**

Source of truth: `SCHEMA` in `crates/bounce-store/src/lib.rs`; `allow_title` in `crates/bounce-store/src/titles.rs`; `add_category_time` in `crates/bounce-store/src/categories.rs`.

## Future

**Scope: titles-next** — near-term, in order:

1. **Run it on macOS**, with `app/storagetest.html` and the retro player.
2. **The parent gate** that storage-next brings, checked before allowing, changing or disallowing a title, or changing a category or a limit.
3. **Titles and categories in parent settings**: allow a title ahead of time, and change one nobody is playing.
4. **Time on an app with no titles**, counted toward its category while a pane shows it, and the pane stopped when it runs out.
5. **A limit per person**, for kids of different ages.
6. **Activities and sites in place of titles and apps**, from the second step of **family-data**.
