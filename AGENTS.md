# Bounce House

A split-screen browser for playing together on one computer: one to four panes, each on a browsing profile chosen for it, and gamepads routed to one pane or all. Built with Tauri 2 (Rust) on the system webview, with a React and TypeScript toolbar built by Vite.

## Setup

```
pnpm install     # install deps; pnpm supplies the pinned Node
pnpm setup:git   # once per clone: merge markdown sentence by sentence
pnpm dev         # run the app with the toolbar on Vite's dev server
pnpm -C app storybook  # every notable screen, against stand-in data
pnpm build       # build an installer for this machine
```

**Tests.** `pnpm test` at the root runs the repo checks (`pnpm test:checks`), the toolbar's type check and tests, and `cargo test --workspace`. Always run through `pnpm`.

| Where | Not obvious |
|---|---|
| `app` | `pnpm test` is its only type check. The shim test loads `app/src-tauri/shim/gamepad.js` into jsdom. Each story in `app/stories/` also runs as a test; a new notable state of a screen gets a story. The toolbar's stories answer its commands from `app/stories/backend.ts`. |
| `app/src-tauri` | `pnpm dev` and `pnpm build` go through the Tauri CLI. On macOS 27 with Xcode's `ld-27200` they can fail to load proc macros (`docs/specs/build.md` -> "Targets", rationale); `cargo build -p bouncehouse --features tauri/custom-protocol` after `pnpm -C app build` gives a runnable `target/debug/bouncehouse`. |
| `scripts` | The release script's tests skip on Windows; run them on macOS or Linux. |
| `crates/*` | No Tauri; test with recorded input sequences, and the store against an in-memory database. |
| `server` | `pnpm -C server dev` serves sign-in at `http://localhost:8790` and prints the emailed codes; `BOUNCEHOUSE_SERVER=http://localhost:8790 pnpm dev` runs the app against it, and prints what each QR code opens. It and `pnpm -C server test` need Docker, for Postgres. The root `pnpm test` leaves it out. Every email it sends has a story in `app/stories/Emails.stories.tsx`. |
| `sdk` | Its tests are in `app/test`, which loads `sdk/bounce.js` into jsdom. |

## Architecture

- **`crates/bounce-core/`** — Panes, their layout, and what the address bar accepts. No platform code.
- **`crates/bounce-input/`** — The gamepad router: pad state, routes, per-pane indices and snapshots. Independent of Tauri and of the device reader.
- **`crates/bounce-kidsafe/`** — Kid safe: its rules, the family filter, and the proxy that applies them. No Tauri.
- **`crates/bounce-history/`** — History's rules, with no webview and no store: a page's site, what of its URL is kept, the family's time, and the recorder that turns what the panes show into visits. No Tauri.
- **`crates/bounce-limits/`** — When a child's play stops and when there is more: limits, bedtimes and extra time. No Tauri and no store.
- **`crates/bounce-rules/`** — What a child may open: their mode, activities and blocks, and the one matcher of places. No Tauri and no store.
- **`crates/bounce-store/`** — The local store behind `window.bounce`: the family it is in, its people and their profiles, who is in each pane, apps and their entries in SQLite, with their quotas and URL scopes, and the children's history, rules and limits. No Tauri.
- **`app/`** — The trusted toolbar and screens panel (`app/src/`), the start page panes open on, with the controller check (`app/padtest.html`), the page in place of a blocked site (`app/blocked.html`), the page over a pane out of time (`app/cover.html`) and its warning (`app/warning.html`), and the storage check (`app/storagetest.html`).
  - `app/src-tauri/` — The Tauri app: the window and its webviews, the commands, the gilrs device reader, the storage bridge, joining and syncing a family, the problem report and its native message box, the updater, kid safe's proxy, and the scripts panes run: `shim/gamepad.js`, `shim/pointer.js` and `shim/bounce.js`.
- **`retro/`** — The retro player: a static site that plays a player's own game files on emulator cores, which `pnpm -C retro cores` fetches.
- **`server/`** — Parent accounts and families: the pages an adult's phone opens (`server/src/`), and the Cloudflare Worker and per-family Durable Object behind them (`server/worker/`).
- **`sdk/`** — What a page's author takes: `bounce.js`, which defines `bounce` outside Bounce House, its types, and the API in half a page.
- **`scripts/`** — The spec and markdown lints, the markdown merge driver, and what makes a release: `sign-and-deploy.sh` and its helpers.

## Compatibility

**Never spend effort on migrating existing users' data until 1.0 is released.** There are no existing users. Change a local store, a database or a protocol to what it should be, with no conversion, fallback or compatibility rule for what came before, and let old installations start empty. Delete such code when you meet it in what you are changing.

## Specs

A spec is the accurate reference for the current code: it states the invariants and edge cases the code alone does not show, and its paired `<foo>.rationale.md` holds the evidence. To modify a feature, read its spec plus the rationale sections for the headings you touch.

**Must choose a `Files` / `Code Map` section or section-local `Source of truth:` pointers, never both.** Either way, name the entrypoint a reader starts from and follows through imports, not every file or symbol a rule touches.

- **`docs/specs/panes.md`** — The window, the toolbar and the panes, the profile each pane is on, the address bar, and the trust boundary between the toolbar and the panes.
- **`docs/specs/kid-safe.md`** — Kid safe, one switch for a person: locked search, blocked sites and the family filter, and the proxy that applies them.
- **`docs/specs/gamepad-routing.md`** — Routes, per-pane indices, the device reader, a pad as a pane's mouse, and the Gamepad API a page in a pane sees. Read before touching the shim.
- **`docs/specs/app-storage.md`** — `window.bounce`: which pages are apps, entries and their limits, the local store, and the bridge from a page to the app. Read before touching `shim/bounce.js` or a capability.
- **`docs/specs/startup.md`** — What runs when a part fails to start or stops, what a parent sees, the log, and forcing a failure.
- **`docs/specs/titles.md`** — `bounce.titles`: allowing an app's titles one by one, candy and veggies, daily play time, and stopping a page whose time is up.
- **`docs/specs/retro.md`** — The retro player: its cores and their licenses, games and saves, controllers.
- **`docs/specs/accounts.md`** — Parent sign-in at `bouncehou.se`: one account per address, what may share the address, and deploying. Read before adding a route.
- **`docs/specs/family-data.md`** — Families: who is in one, joining a computer, syncing people, adults and invitations, and what person, profile, user and player mean; the family's time, sites, and children's history, recorded, kept and read; Playroom and Adventure's modes, places, rules, blocked pages, asks and a child's start page; and limits, kept and counted. Read before changing the local store or the server's tables.
- **`docs/specs/build.md`** — Targets and minimum OS versions, what CI runs and produces, and the identifiers a release must keep.
- **`docs/specs/release.md`** — The release checklist, signing, the update manifest, and how an installed app updates itself.

When code covered by a spec changes, change the spec.

**What, not why.** A spec says what the code is: each rule once in the corpus, its own spec included, as a bolded imperative, in the spec that owns it. Every other mention is a bare pointer to the spec and heading: no restated clause, no bolded imperative. The why (evidence, measurements, dead approaches, history) goes to `docs/specs/<foo>.rationale.md` (required past 2,500 words), keyed by the spec's headings and marked `(rationale)` at the rule it backs. Keep the rationale concise too, and deleting or changing a rule deletes or rewrites its entry in the same edit.

- **Keying.** Each `## X` in `<foo>.rationale.md` is a heading in `<foo>.md`, at any level, including one under `## Future`. A rule whose evidence moved gets a trailing `(rationale)` marker, and the marker replaces the why-clause; a rule never carries both. Rationale files are informative, not normative: no `## Future`, no `Reserved:`, no bolded imperatives; date measurements (`measured on macOS 27.3, 2026-12`) so later pruning is safe.
- **Rule first.** Within a spec paragraph the normative statement leads and any remaining inline why follows.

**What stays.** A spec holds contracts, not mechanism:

- **Must pass two questions before keeping a rule:** would a reviewer reject a change that broke it, and could that change's author miss the break? What anyone sees by opening the page or file fails the second.
- **Keep** what crosses a module, process, or webview boundary; the semantics a user or page relies on, with their edge cases; what another spec defers to; and what no code shows — a human process, a repository setting, a compatibility bound.
- **Never keep** what one module alone carries: presentation (durations, sizes, styling, copy text) and mechanism (call order, locking, a caller list). It lives at that code as a comment, test, or story. **Never cite a spec from a comment that states its fact itself.**
- **Never copy a value the code computes**, unless a peer, another build, or an older version must agree with it.

**House form for rules.** A rule leads with a bolded imperative — **Never …**, **Must …**, **May …** — and at most one clause of why; the bold carries the emphasis, so scaffolding ("deliberately", "note that") is deleted. A rule list, precedence ladder, or flow renders as invariant bullets or a table, not prose. Consolidate `Source of truth:` pointers at the end of a section, as `` `symbol` in `path` `` with full repo paths. Cite a test file only where it pins a rule the code does not make obvious; never quote a test title. A table cell states the fact, the section the rule, the rationale the why. A coined term is defined at its heading, not in an intro.

**Front matter.** A spec opens with one blockquote under the title: what it owns, what it defers and to whom, and what to read first; one `> - ` bullet per entry, or a plain `> ` line for one entry.

### Spec lifecycle

The body of a spec describes the code as it is. Some longer-range product design is kept outside this repository until it is near.

- **The fold.** Everything above `## Future` describes the code as it is — present tense, anchored to the code by its pointers or map. Every unbuilt design in this repository lives under `## Future` in the spec that will own it, never in a separate folder: always the last section, and a spec with none has none.
- **Designs below the fold.** Each is a `###` heading under `## Future`, as detailed as it needs to be: schemas, rules in the house form, and an "Undecided" list for what is still open. Say which parts are ready to build and which are only a direction.
- **Design-stage specs.** A spec for a feature that does not exist yet opens with `> - Status: design — nothing here is implemented yet.`, and is indexed above like any other.
- **Named scopes.** `## Future` opens with a named scope (`**Scope: routing-next**`) listing what remains, in staged order where it has one. A scope is defined in exactly one spec; other specs link it by name and never restate it.
- **Reservations.** Unbuilt design that constrains present code — a reserved wire field, an additive-evolution guarantee — is stated in the body, marked `Reserved:`, naming the `## Future` scope it serves. Test: if deleting the sentence would let someone break future compatibility today, it belongs in the body.
- **Promotion is part of done.** A staged item is finished only when its text moves above the fold — "will" rewritten to "is", its pointer added — and the built portion is deleted from `## Future`. Never leave completed plan text below the fold; git keeps the record.

`scripts/spec-lint.mjs` (`pnpm lint:specs`, the first step of `pnpm test`) enforces the mechanically checkable conventions above — its header comment lists the checks — and ratchets size: every spec and this file carry a word budget in `scripts/spec-word-budgets.json`, its size rounded up to the nearest 50. Rationale files carry none. Over budget: cut to fit, or re-baseline with `node scripts/spec-lint.mjs --ratchet <spec>` in the same PR. A spec the change leaves alone gets 50 words of grace.

## Markdown

**Must write each markdown paragraph and list item on one source line**, in every tracked `*.md` and `*.mdx`: a newline is a block boundary, never a wrap, and never a hard line break. `scripts/md-unwrap.mjs` (`pnpm lint:md`, part of `pnpm test`) enforces it; `node scripts/md-unwrap.mjs --fix` joins wrapped paragraphs. `pnpm setup:git` makes `scripts/md-merge.mjs` this clone's merge driver for them, so edits to different sentences of one paragraph merge.

## Design

1. **The games are the content.** Keep the toolbar thin and out of the panes' way.
2. **Two players at a glance.** Which pad drives which pane must read in under a second from across a couch.
3. **Theme-adaptive.** Follow the system's light or dark appearance.
