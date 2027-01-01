# Family data

> - Families, joining and syncing people are built, on the server and on computers. History and limits are under `## Future`.
> - Owns what a family's computers and server store about its people, devices, history and limits, and how that syncs. What else a computer stores is `docs/specs/app-storage.md` -> "Local store" and `docs/specs/titles.md` -> "Records".
> - How an adult signs in is `docs/specs/accounts.md`. How saves sync is `docs/specs/app-storage.md` -> "Syncing entries".

## Families

A **family** is its adults, its children, and the computers they share. Until an adult joins a computer to one, the app is an ordinary browser with no account. Postgres says which adult is in which family. Each family's Durable Object holds its people, its computers, and what waits for an adult.

| Word | What it is | Where it is |
|---|---|---|
| **Person** | Someone in the family: their name, look, card, kid safe, saves, limits and history | The server and every computer |
| **Profile** | One person's browser on one computer: its cookies, site storage and sign-ins (`docs/specs/panes.md` -> "Profiles") | That computer, and never sent anywhere |
| **User** | A sign-in, which only an adult has (`docs/specs/accounts.md`) | Postgres |
| **Player** | What a page is told of a person (`docs/specs/app-storage.md` -> "The bounce object") | The page |

A person has at most one profile on each computer. Until a computer joins, nobody has said who its people are, so it calls them `Player N`.

- **Must key and reference rows by integers, never text.** Text is for what a person or a site wrote. The one exception is `user_id`, which points at the sign-in tables pgstencil owns.
- **Must let only the server number what a family shares**, and never use a number twice, so that a computer that was away cannot take a new child for a removed one (rationale).
- **Never treat a number as a secret.** What must not be guessed is random bytes in a column of its own.
- **Must write to Postgres first, and make what follows safe to repeat.** No transaction covers both databases. A computer that lost an answer asks again; an adult only Postgres lists is added when any adult's page loads.
- **Never let a child log a computer out of the family.** That takes an adult, on their phone.
- **Never use a PIN.** Children guess them and adults forget them. An adult approves on a phone that is signed in.

Source of truth: `server/migrations/001_family.sql`; `Family` in `server/worker/family.ts`; `familyRoutes` in `server/worker/family-routes.ts`; `FamilyPages` in `server/src/Family.tsx`.

## Joining a computer

| Step | What is sent | What is stored |
|---|---|---|
| The computer shows a QR code | It makes a random 32-byte token, and sends it with its name; the QR code holds the token's SHA-256 hash | `pairing` |
| An adult scans it and signs in | Two random digits, to the phone | The digits, and whose phone it is |
| The computer asks for the digits | The digits; back comes who is in the family | That they were right |
| The adult matches the profiles, on the computer | Who is new, whom the adult changed or invites, with the OS and version; back come the family's number, the computer's and everyone | A family for an adult who has none, the computer, the new people |

- **Must end the pairing at the first wrong number.** Two digits are enough only because there is one try (rationale).
- **Must take a press before a phone that is already signed in shows digits**, so that opening a link starts nothing.
- **Must keep a pairing for the first adult whose phone shows its digits**, and refuse anyone else who scans it.
- **Never tell the computer the digits**, only that a phone shows them.
- **Must end a pairing after 10 minutes**, which begin again when the digits are right and whenever a finish finds the family changed, to match again.
- **Never make a family before the adult finishes**, so that giving up leaves an adult free to join another.
- **Must answer a computer that finishes twice as the first time**, adding nothing, for 30 days: the answer it lost has the family's number.
- **Must refuse to finish unless the family is exactly the one the adult was shown**, so that they match again. Two computers set up side by side would otherwise add each child twice.
- **Must give a person new to the family the `player_key`, avatar and color sent for them.** One the family already has keeps their own, except a name, avatar or color the adult changed on the way.
- **Never let an invitation that can't be sent stop a computer joining**: the answer names who to invite again. Asked twice, the server emails nobody twice.
- **Never name an adult after their email address.** Without a name from their provider, they are asked for one.
- **Must limit how many pairings one address starts**, since that needs no sign-in.

Source of truth: `server/test/family.test.ts`; `start_joining` in `app/src-tauri/src/family/mod.rs`; the flows, step by step, in `app/stories/Family.stories.tsx`.

### Matching the profiles

The adult says whose each profile already on the computer was, and the rest are deleted (rationale).

- **Must give a person at most one of them**, with its saves and sign-ins, a child's too. A new family's adult starts with the oldest profile; every other one starts as to be deleted.
- **Must tell people and profiles apart by number, never by name**, since two may share one.
- **Must offer to add a child or invite an adult only to an admin**, which the answer to the digits says.
- **Must let the adult change anyone's name, avatar and color before finishing.** Someone new looks like the profile they are given until a look is picked for them.
- **Must send the `player_key` of the profile a new person is given as theirs**, and a new one for a person given none: they stay the same player to every page. Someone the family already has keeps the family's.
- **Must keep the choices, and the `player_key` of each new person, until the server has answered**, across a restart too, so that a second try sends the same ones. A failure of the computer's own, such as its keychain's, forgets them and is shown: **never ask again for anything but a lost answer.**
- **Never change or delete anything before the answer**, then do it all in one transaction, and send every pane to "Who's playing?" (`docs/specs/panes.md` -> "Profiles").
- **Must warn that a child given a profile gets its sign-ins.**
- **Must keep the saves of a profile given to someone the family already has** as theirs on this computer. They meet the family's when saves sync.
- **Never send anywhere the tally of time by site**, which tells the profiles apart, and must delete it when the computer joins. It holds adults' browsing too.

Source of truth: `join` in `crates/bounce-store/src/family.rs`; `MatchProfiles` in `app/src/family/MatchProfiles.tsx`.

## Syncing people

The computer sends the family's number and its token, its OS, its version, and each avatar and color with its `last_changed_ms`. The server answers with everyone and the computer's name, from the Durable Object alone.

- **Must let the later `last_changed_ms` win for the avatar and color**, which a child may change offline, and lower one ahead of the server's clock to the server's. A tie keeps the server's.
- **Must take everything else from the server**, so an old computer never brings back what an adult changed.
- **Must tell a computer an adult removed so, however late it asks**, and give one it does not know another answer: only the first erases what is there.
- **Must write only what differs**, so that a sync with no news costs no write.

On the computer, which syncs at start, after a change, when someone signs in or out of a pane, when its window comes to the front, and every minute:

- **Must sync before a profile opens, and wait at most two seconds for it**: a card an adult has just made or replaced counts at once, and with no internet what is here decides.
- **Must have one sync under way at a time**, and apply only its whole answer: an older answer arriving late would delete a new child's saves.
- **Must take the server's answer as it is**, except a look changed while it was on its way, and remove a person it does not list, with their profile. A computer in a family never adds one.
- **Must erase the family only when the server says `removed`**, never for an error, a missing token or no internet: every person, profile, app, `shared` entry and limit. It takes back the system's name for itself, and starts again with a new person, whose profile has a new identifier, since the old one may still be on disk.
- **Must keep trying to erase a profile that was in use** (rationale).
- **Must keep the computer's token in the system's keychain**, under the bundle identifier (`docs/specs/build.md` -> "Identifiers").
- **Must keep a development server's families apart from the real one's**: `BOUNCEHOUSE_SERVER` names one, in development builds only, and with it the store and the token go by other names.

Source of truth: `spawn` and `check` in `app/src-tauri/src/family/mod.rs`; `take_people` in `crates/bounce-store/src/family.rs`; `Server` in `app/src-tauri/src/family/server.rs`.

## Adults and new people

- **Must take an adult's own phone to open their profile** on a computer of the family: they scan a QR code and approve, without digits (rationale). An approval works once, within 10 minutes of asking.
- **Must let only an admin add or delete people**: invite or remove an adult, add or remove a child, and answer a request. A computer another adult joins may match profiles to people, but adds nobody.
- **Must refuse to add anyone past 100 people**, adults and children together, and let a computer that adds nobody still join. The lists a computer sends must hold them all.
- **Must keep an admin in every family.** An admin removes any adult but themselves.
- **Must delete a removed adult everywhere**, as a child is, and never let a list of adults read before the removal bring them back. They keep their sign-in, and may join another family. **Never remove the computers they joined.**
- **Must invite an adult by email.** The adult who starts a family is its admin. An invitation is an emailed link that works once, for 7 days, with any sign-in; a newer one to the same address replaces it, and it is refused for someone who is in a family.
- **Must show which account will join** before an invitation is accepted.
- **Must let anyone at a computer of the family ask to add someone**, a child with a name or an adult with a name and an email address. The admins are emailed, and nothing is added or sent to that address before one says yes: then a child is added, and an adult is invited, not as an admin. A request ends after 7 days.
- **Must let the first admin's answer stand.**
- **Must limit a family's waiting requests, and its emails in a day**, so that a child asking again and again cannot fill an inbox.
- **Must let the adult choose whether a child clicks their name or shows a card.** A card is a QR code, printed or shown on the adult's phone. It is not a secret: it works only on a computer of the family. A new one stops the old on each computer at its next sync.

## Future

**Scope: family-data** — in order. These are the direction, and change as each is designed.

1. **History**: the event log, sites, visits, time on every site, a child's view of their own history, and an adult's on their phone.
2. **Activities**, with the retro player as their first user, and saves kept by site.
3. **Limits**: allowed sites, daily limits, candy and veggies, and asking to visit.
4. **Supervised sessions**, started from an adult's phone.
5. **A yearly summary** of what each child played.
6. **The key to a child's history held by the family**, and not by us.

In these tables a category is 1 for candy and 2 for veggies, a `day` is days since 1970-01-01 in the family's time zone, and a color is `0xRRGGBB`. Each step starts from an empty store (`AGENTS.md` -> "Compatibility").

### Sites and activities

A **site** is what an adult allows, limits and sees time on. Every device names it by its domain.

- **Must group subdomains under one site by the [Public Suffix List](https://publicsuffix.org/)**, private section included: on `github.io`, each person's subdomain is its own site.
- **May allow one path of a site**, for hosts that put everyone under one address. Its time still counts toward the site.
- **Must keep saves apart by origin and path inside a site.** Grouping never lets one subdomain read another's.

An **activity** is one thing inside a site, such as a game or a lesson, that the site may declare. It takes the place of a title, and any site can use it:

```js
const activity = await bounce.activity.start({ id: "tetris", name: "Tetris" });
activity.allowed;       // whether an adult allows it
activity.remainingMs;   // what is left of today, or null for no limit
activity.onChange(listener);
activity.stop();
```

- **Must count a site's time whether or not it declares an activity**, so declaring falsely mislabels only the site's own time.
- **Must give the API only to a site an adult has allowed to use it.** Any other page could learn from it that a child may be there.
- **Never tell a site more than whether an activity is allowed and how long is left.**
- **Must show an activity's name as the site's own words.**
- **Must allow everything, with no limit, in `sdk/bounce.js`.**

### The event log

**Never send a number the server did not give to another device.** Sites, activities, pages and visits are numbered separately in each copy; an event names a site by its domain and the rest by 16 random or hashed bytes. A computer keeps its own number for a person beside the family's, and sends only that one.

What children do is recorded as **events**, which the family's Durable Object numbers. A device asks for everything after the last number it has.

| Written by | Events |
|---|---|
| A child's device | `visit.recorded`, `together.recorded` (two children playing at once), `visit.asked` |
| An adult | `site.allowed`, `site.disallowed`, `limit.set`, `limit.removed`, `category.set`, `visit.answered`, `pass.given`, `pass.ended` (more time, one visit or a supervised session), `family.changed` (time zone) |

- **Must give each event a random ID, and accept the same one twice as one.**
- **Must name the person in each event**, so that removing a child deletes their events and everything built from them, everywhere.
- **Must refuse an event its writer may not write.** A child's device reports time and asks; only an adult makes a rule.
- **Must build the tables below with one Rust implementation**, in the app and, as WebAssembly, in the Worker. Two would drift, and time left would differ between devices.
- **Must keep an event of a type this version does not know**, and apply it once updated.
- **Must start a new device from a snapshot**, not from the first event.
- **Never store an adult's history off their computer**, or show it to another adult.

What is playing right now is sent live, to share one allowance between devices, and never stored.

### History

A **visit** is a child on one page. Its event is written when the page or activity changes, the pane closes, the day ends or ten minutes pass; the events of one visit share its ID.

- **Must keep the full URL and title**, so that an adult can see patterns inside a site and give a child room to explore.
- **Must start a new visit when a page changes its address without loading.**
- **Must remove secrets from a URL before storing it**: everything after `#`, sign-in parameters and tracking tags. Searches and video IDs stay. Of a sign-in page, only the site is kept.
- **Must count time while a page is on screen, and pause after 1 minute with no input and no sound.** A stick resting off center is not input.
- **Must delete visits and daily totals after 13 months**, on devices and the server.
- **Must show a child their own history**, the same pages and times an adult sees, and tell them there that an adult can see it. They cannot delete it, and looking at it uses none of their time.
- **Must warn an adult who picks clicking a name** that a sibling can then see that child's history.

```sql
CREATE TABLE site (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE,
  category INTEGER CHECK (category IN (1, 2))    -- NULL: the family's default
);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES site (id),
  digest BLOB NOT NULL UNIQUE,
  name BLOB NOT NULL, key_id INTEGER NOT NULL,   -- sealed, and the key that did it
  category INTEGER CHECK (category IN (1, 2))    -- NULL: the site's
);
CREATE TABLE page (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES site (id),
  digest BLOB NOT NULL UNIQUE,
  url BLOB NOT NULL, title BLOB, key_id INTEGER NOT NULL
);
CREATE TABLE visit (
  id INTEGER PRIMARY KEY,
  uid BLOB NOT NULL UNIQUE,                      -- 16 random bytes, in each of its events
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL,                    -- which may since have been removed
  site_id INTEGER NOT NULL REFERENCES site (id),
  page_id INTEGER REFERENCES page (id),          -- NULL: a sign-in page
  activity_id INTEGER REFERENCES activity (id),
  category INTEGER NOT NULL CHECK (category IN (1, 2)),  -- as it was then
  day INTEGER NOT NULL, started_ms INTEGER NOT NULL, active_ms INTEGER NOT NULL
);
CREATE INDEX visit_time ON visit (person_id, started_ms);
CREATE INDEX visit_site ON visit (person_id, site_id, started_ms);

-- Totals, one row per device. A child in two panes counts once in each table's
-- row, so the sites of a day can add up to more than the day.
CREATE TABLE day_time (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, device_id INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (person_id, day, device_id)
) WITHOUT ROWID;
CREATE TABLE category_time (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, category INTEGER NOT NULL, device_id INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (person_id, day, category, device_id)
) WITHOUT ROWID;
CREATE TABLE site_time (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, site_id INTEGER NOT NULL REFERENCES site (id),
  device_id INTEGER NOT NULL, ms INTEGER NOT NULL, opens INTEGER NOT NULL,
  PRIMARY KEY (person_id, day, site_id, device_id)
) WITHOUT ROWID;
CREATE TABLE activity_time (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, activity_id INTEGER NOT NULL REFERENCES activity (id),
  device_id INTEGER NOT NULL, ms INTEGER NOT NULL, opens INTEGER NOT NULL,
  PRIMARY KEY (person_id, day, activity_id, device_id)
) WITHOUT ROWID;
CREATE TABLE together_time (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  other_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, site_id INTEGER NOT NULL REFERENCES site (id),
  device_id INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (person_id, other_id, day, site_id, device_id)
) WITHOUT ROWID;
CREATE TABLE year_summary (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  year INTEGER NOT NULL, result TEXT NOT NULL,   -- JSON
  PRIMARY KEY (person_id, year)
) WITHOUT ROWID;
```

- **Never delete time or saves because a site is no longer allowed.** The time was spent, and the saves return if it is allowed again.

### Who can read it

Adults look mostly from a phone's browser, where a key is easily lost: Safari [deletes a site's data](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) after seven days of use without a visit. So at first **we hold the key**: one for each family, kept in Postgres apart from the history and locked with a secret of the Worker's. The server seals URLs, titles and activity names with it. The goal is that the family's devices hold it and we cannot read them, likely through a passkey.

- **Must mark every sealed value with its key**, so that old and new can exist during the move.
- **Never build a server feature that needs a sealed value**, other than showing it to a signed-in adult. It would stop working the day we give up the key.
- **Must make a page's `digest` from its URL and the family's key**, and an activity's from the key, the family, the site and the site's own ID, so neither can be guessed and checked.
- **Must destroy the key when a family deletes its account.**
- **Never say that we cannot read a child's history** until that is so.

### Limits

```sql
-- In both, a NULL person is every child.
CREATE TABLE allowed (
  id INTEGER PRIMARY KEY,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES site (id),
  path TEXT,                                     -- NULL: the whole site
  activity_id INTEGER REFERENCES activity (id)   -- NULL: every activity
);
CREATE UNIQUE INDEX allowed_once
  ON allowed (site_id, ifnull(person_id, 0), ifnull(path, ''), ifnull(activity_id, 0));
CREATE TABLE day_limit (
  id INTEGER PRIMARY KEY,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE,
  -- What it limits: one of these, or the whole day when all are NULL.
  category INTEGER CHECK (category IN (1, 2)),
  site_id INTEGER REFERENCES site (id),
  activity_id INTEGER REFERENCES activity (id),
  ms INTEGER NOT NULL,
  CHECK ((category IS NOT NULL) + (site_id IS NOT NULL) + (activity_id IS NOT NULL) <= 1)
);
CREATE UNIQUE INDEX day_limit_once
  ON day_limit (ifnull(person_id, 0), ifnull(category, 0), ifnull(site_id, 0), ifnull(activity_id, 0));
CREATE TABLE request (
  id INTEGER PRIMARY KEY,
  uid BLOB NOT NULL UNIQUE,                      -- 16 random bytes, in its events
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL,
  page_id INTEGER NOT NULL REFERENCES page (id),
  asked_ms INTEGER NOT NULL,
  granted INTEGER CHECK (granted IN (0, 1))      -- NULL: not answered
);
CREATE TABLE pass (
  id INTEGER PRIMARY KEY,
  uid BLOB NOT NULL UNIQUE,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  until_ms INTEGER NOT NULL,
  -- One of these, or a supervised session when both are NULL.
  extra_ms INTEGER,                              -- more time
  page_id INTEGER REFERENCES page (id),          -- one visit
  CHECK (extra_ms IS NULL OR page_id IS NULL)
);
```

- **Must share one daily limit across a child's devices**, and apply the strictest of the day's, the category's, the site's and the activity's.
- **Must keep applying the last synced rules offline**, and add the time when the device reconnects.
- **Must count a site nobody has labeled as the family's default category**, candy at first.
- **Must take the day from the family's time zone, and the time from the server when online**, so that changing a computer's clock starts no new day.

### Undecided

- **How an adult leaves a family by themselves, or becomes an admin** after they have joined.
- **Billing**, whose details only an admin changes.
- **Whether rules go in the event log**, as the table there assumes, or sync whole, as people do.
- **How rules for every child and for one child combine.** Proposed: allowed sites add up, and a child's own limit replaces the shared one.
- **A computer with no camera**, for a child with a card. Proposed: the adult's phone scans the computer's screen, and the adult taps who is playing.
- **How adult settings open offline**, when no adult is signed in on a child's computer.
- **A video watched with its sound off**, which has no input and no sound. Proposed: a playing video counts as sound.
