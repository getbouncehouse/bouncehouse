# Family data

> - The server's side of families is built, and nothing calls it yet: the computer's side, history and limits are under `## Future`.
> - Owns what a family's computers and server store about its profiles, devices, history and limits, and how that syncs. What the app stores today is `docs/specs/app-storage.md` -> "Local store" and `docs/specs/titles.md` -> "Records".
> - How an adult signs in is `docs/specs/accounts.md`. How saves sync is `docs/specs/app-storage.md` -> "Syncing entries".

## Families

A **family** is what the app now calls a household: its adults, its children, and the computers they share. Postgres says which adult is in which family. Each family's Durable Object holds everyone's profile, its computers, and what waits for an adult.

- **Must key and reference rows by integers, never text.** Text is for what a person or a site wrote. The one exception is `user_id`, which points at the sign-in tables pgstencil owns.
- **Must let only the server number what a family shares**, and never use a number twice, so that a computer that was away cannot take a new child for a removed one (rationale).
- **Never treat a number as a secret.** What must not be guessed is random bytes in a column of its own.
- **Must write to Postgres first, and make what follows safe to repeat.** No transaction covers both databases. A computer that lost an answer asks again; an adult Postgres lists without a profile gets one when any adult's page loads.
- **Never let a child log a computer out of the family.** That takes an adult, on their phone.
- **Never use a PIN.** Children guess them and adults forget them. An adult approves on a phone that is signed in.

Source of truth: `server/migrations/001_family.sql`; `Family` in `server/worker/family.ts`; `familyRoutes` in `server/worker/family-routes.ts`; `FamilyPages` in `server/src/Family.tsx`.

## Joining a computer

| Step | What is sent | What is stored |
|---|---|---|
| The computer shows a QR code | It makes a random 32-byte token, and sends it with its name; the QR code holds the token's SHA-256 hash | `pairing` |
| An adult scans it and signs in | Two random digits, to the phone | The digits, and whose phone it is |
| The computer asks for the digits | The digits; back comes who is in the family | That they were right |
| The adult matches the profiles, on the computer | Who is new, with the OS and version; back come the family's number, the computer's and every profile | A family for an adult who has none, the computer, the new profiles |

- **Must end the pairing at the first wrong number.** Two digits are enough only because there is one try (rationale).
- **Must take a press before a phone that is already signed in shows digits**, so that opening a link starts nothing.
- **Must keep a pairing for the first adult whose phone shows its digits**, and refuse anyone else who scans it.
- **Never tell the computer the digits**, only that a phone shows them.
- **Must end a pairing after 10 minutes**, which begin again once, when the digits are right.
- **Never make a family before the adult finishes**, so that giving up leaves an adult free to join another.
- **Must answer a computer that finishes twice as the first time**, adding nothing, for 30 days: the answer it lost has the family's number.
- **Must refuse to finish unless the family is exactly the one the adult was shown**, so that they match again. Two computers set up side by side would otherwise add each child twice.
- **Must give a person new to the family the `player_key`, avatar and color sent for them.** One who has a profile keeps their own.
- **Must limit how many pairings one address starts**, since that needs no sign-in.

Source of truth: `server/test/family.test.ts`.

## Syncing profiles

The computer sends the family's number and its token, its OS, its version, and each avatar and color with its `last_changed_ms`. The server answers with every profile and the computer's name, from the Durable Object alone.

- **Must let the later `last_changed_ms` win for the avatar and color**, which a child may change offline, and lower one ahead of the server's clock to the server's. A tie keeps the server's.
- **Must take everything else from the server**, so an old computer never brings back what an adult changed.
- **Must tell a computer an adult removed so, however late it asks**, and give one it does not know another answer: only the first erases what is there.
- **Must write only what differs**, so that a sync with no news costs no write.

## Adults and new profiles

- **Must take an adult's own phone to open their profile** on a computer of the family: they scan a QR code and approve, without digits (rationale). An approval works once, within 10 minutes of asking.
- **Must let only an admin add or delete people**: invite or remove an adult, add or remove a child, and answer a request. A computer another adult joins may match profiles to people, but adds nobody.
- **Must keep an admin in every family.** An admin removes any adult but themselves.
- **Must delete a removed adult's profile everywhere**, as a child's, and never let a list of adults read before the removal bring it back. They keep their sign-in, and may join another family. **Never remove the computers they joined.**
- **Must invite an adult by email.** The adult who starts a family is its admin. An invitation is an emailed link that works once, for 7 days, with any sign-in; a newer one to the same address replaces it, and it is refused for someone who is in a family.
- **Must show which account will join** before an invitation is accepted.
- **Must let anyone at a computer of the family ask for a new profile**, a child's with a name or an adult's with a name and an email address. The admins are emailed, and nothing is added or sent to that address before one says yes: then a child's profile is made, and an adult is invited, not as an admin. A request ends after 7 days.
- **Must let the first admin's answer stand.**
- **Must limit a family's waiting requests, and its emails in a day**, so that a child asking again and again cannot fill an inbox.
- **Must let the adult choose whether a child clicks their name or shows a card.** A card is a QR code, printed or shown on the adult's phone. It is not a secret: it works only on a computer of the family. A new one stops the old on each computer at its next sync.

## Future

**Scope: family-data** — in order. "The computer's side" is ready to build; the steps after it are the direction, and change as each is designed.

1. **The computer's side** of families: joining, matching, syncing, opening an adult's profile, cards.
2. **History**: the event log, sites, visits, time on every site, a child's view of their own history, and an adult's on their phone.
3. **Activities**, with the retro player as their first user, and saves kept by site.
4. **Limits**: allowed sites, daily limits, candy and veggies, and asking to visit.
5. **Supervised sessions**, started from an adult's phone.
6. **A yearly summary** of what each child played.
7. **The key to a child's history held by the family**, and not by us.

### The computer's side

A button in the title bar starts a family; until then the app is an ordinary browser with no account. The flows are drafted step by step in `app/stories/Family.stories.tsx`.

In these tables a category is 1 for candy and 2 for veggies, a `day` is days since 1970-01-01 in the family's time zone, and a color is `0xRRGGBB`.

A computer has the `profile` table of `server/worker/family.ts` with one more column, `family_profile_id INTEGER UNIQUE`: the family's number for it, NULL until the computer joins, when an adult's may have no `adult_id`. It also has:

```sql
CREATE TABLE this_device (
  id INTEGER PRIMARY KEY CHECK (id = 1),  -- one row
  family_id INTEGER, device_id INTEGER,   -- the server's; NULL until an adult joins it
  name TEXT NOT NULL, split TEXT,
  default_category INTEGER NOT NULL DEFAULT 1 CHECK (default_category IN (1, 2)),
  CHECK ((family_id IS NULL) = (device_id IS NULL))
);
CREATE TABLE browsing (                   -- cookies and sign-ins on this computer
  id INTEGER PRIMARY KEY,
  profile_id INTEGER UNIQUE REFERENCES profile (id) ON DELETE SET NULL,  -- NULL: to erase
  webview_id BLOB NOT NULL UNIQUE         -- the 16 bytes the webview knows it by
);
CREATE TABLE pane (
  id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 4),
  profile_id INTEGER REFERENCES profile (id) ON DELETE SET NULL  -- NULL: "Who's playing?"
);
```

Until a computer joins, it also tallies time by site, to tell its profiles apart:

```sql
CREATE TABLE site_tally (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  domain TEXT NOT NULL, ms INTEGER NOT NULL,
  last_ms INTEGER NOT NULL,
  UNIQUE (profile_id, domain)
);
```

- **Never send the tally anywhere, and must delete it when the computer joins.** It holds adults' browsing too.

Today's app and title tables point at a profile, so they change in the same step. They stay on one computer until sites and activities replace them:

```sql
CREATE TABLE app (
  id INTEGER PRIMARY KEY,
  player_key BLOB NOT NULL UNIQUE,        -- 16 random bytes, for player.id
  title TEXT NOT NULL, origin TEXT NOT NULL, path TEXT NOT NULL,
  category INTEGER CHECK (category IN (1, 2)),  -- NULL: the default
  UNIQUE (origin, path)
);
CREATE TABLE entry (
  id INTEGER PRIMARY KEY,
  app_id INTEGER NOT NULL REFERENCES app (id) ON DELETE CASCADE,
  profile_id INTEGER REFERENCES profile (id) ON DELETE CASCADE,  -- NULL: shared
  key TEXT NOT NULL,
  kind INTEGER, value BLOB,               -- both NULL: deleted
  modified_ms INTEGER NOT NULL,
  device_id INTEGER,                      -- NULL: this computer, before it joined
  CHECK ((kind IS NULL) = (value IS NULL))
);
CREATE UNIQUE INDEX entry_key ON entry (app_id, ifnull(profile_id, 0), key);
CREATE INDEX entry_profile ON entry (profile_id);  -- for removing a profile
CREATE TABLE prior (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entry (id) ON DELETE CASCADE,
  kind INTEGER NOT NULL, value BLOB NOT NULL,
  modified_ms INTEGER NOT NULL, device_id INTEGER
);
CREATE INDEX prior_entry ON prior (entry_id, id);
CREATE TABLE title (
  id INTEGER PRIMARY KEY,
  app_id INTEGER NOT NULL REFERENCES app (id) ON DELETE CASCADE,
  app_title_id TEXT NOT NULL,             -- the app's own ID for it
  name TEXT NOT NULL,
  category INTEGER CHECK (category IN (1, 2)),  -- NULL: the app's
  daily_limit_ms INTEGER,
  UNIQUE (app_id, app_title_id)
);
CREATE TABLE title_day (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  title_id INTEGER NOT NULL REFERENCES title (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (profile_id, title_id, day)
) WITHOUT ROWID;
CREATE INDEX title_day_title ON title_day (title_id);  -- for removing a title
CREATE TABLE category_day (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  category INTEGER NOT NULL CHECK (category IN (1, 2)),
  day INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (profile_id, category, day)
) WITHOUT ROWID;
CREATE TABLE category_limit (
  category INTEGER PRIMARY KEY CHECK (category IN (1, 2)),
  daily_limit_ms INTEGER NOT NULL
);
```

Each step starts from an empty store (`AGENTS.md` -> "Compatibility").

**Finishing the match** says whose each profile already on the computer was, and deletes the rest (rationale).

- **Must give a person at most one of them**, with its saves and browsing data, a child's too. A new family's adult starts with the pilot profile; every other one starts as to be deleted.
- **Must tell people and profiles apart by number, never by name**, since two may share one.
- **Must offer to add a child only to an admin**, which the answer to the digits says.
- **Must keep the choices, and the `player_key` made for each new person, until the server has answered**, so that a second try sends the same ones.
- **Never change or delete anything before the answer**, then do it all in one transaction, and send every pane to "Who's playing?".
- **Must warn that a child given a profile gets its sign-ins.**
- **Must let the adult tell the profiles apart** by when each was last played and its saves, or with none, where its time went.
- **Must keep the saves of a profile given to someone the family already has** as theirs on this computer. They meet the family's when saves sync.

**Syncing**, at start, after a change, and every minute while the app is open:

- **Must have one sync under way at a time**, and apply only its whole answer: an older answer arriving late would delete a new child's saves.
- **Must take the server's answer as it is**, avatar and color included, and remove a profile it does not list, with its browsing data here. A computer that has joined never creates one.
- **Must erase the family only when the server says `removed`**, never for an error, a missing token or no internet: every profile, with every app, `shared` entry, limit and all browsing data. It starts again with a new pilot profile, whose browsing data has a new identifier, since the old one's may still be on disk.
- **Must keep the computer's token in the system's keychain.**
- **Must ask whether the QR code was scanned every 2 seconds, only while it is on screen.**
- **Must lock an adult's profile again** when its pane changes player or the app closes, so a pane never starts on one.
- **Must make `player.id` from the profile's and the app's `player_key` alone** (rationale). `shared` entries name no family.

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

**Never send a number the server did not give to another device.** Sites, activities, pages and visits are numbered separately in each copy; an event names a site by its domain and the rest by 16 random or hashed bytes. A computer keeps a profile's own number beside the family's, and sends only that one.

What children do is recorded as **events**, which the family's Durable Object numbers. A device asks for everything after the last number it has.

| Written by | Events |
|---|---|
| A child's device | `visit.recorded`, `together.recorded` (two children playing at once), `visit.asked` |
| An adult | `site.allowed`, `site.disallowed`, `limit.set`, `limit.removed`, `category.set`, `visit.answered`, `pass.given`, `pass.ended` (more time, one visit or a supervised session), `family.changed` (time zone) |

- **Must give each event a random ID, and accept the same one twice as one.**
- **Must name the profile in each event**, so that removing a child deletes their events and everything built from them, everywhere.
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
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL,                    -- which may since have been removed
  site_id INTEGER NOT NULL REFERENCES site (id),
  page_id INTEGER REFERENCES page (id),          -- NULL: a sign-in page
  activity_id INTEGER REFERENCES activity (id),
  category INTEGER NOT NULL CHECK (category IN (1, 2)),  -- as it was then
  day INTEGER NOT NULL, started_ms INTEGER NOT NULL, active_ms INTEGER NOT NULL
);
CREATE INDEX visit_time ON visit (profile_id, started_ms);
CREATE INDEX visit_site ON visit (profile_id, site_id, started_ms);

-- Totals, one row per device. A child in two panes counts once in each table's
-- row, so the sites of a day can add up to more than the day.
CREATE TABLE day_time (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, device_id INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (profile_id, day, device_id)
) WITHOUT ROWID;
CREATE TABLE category_time (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, category INTEGER NOT NULL, device_id INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (profile_id, day, category, device_id)
) WITHOUT ROWID;
CREATE TABLE site_time (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, site_id INTEGER NOT NULL REFERENCES site (id),
  device_id INTEGER NOT NULL, ms INTEGER NOT NULL, opens INTEGER NOT NULL,
  PRIMARY KEY (profile_id, day, site_id, device_id)
) WITHOUT ROWID;
CREATE TABLE activity_time (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, activity_id INTEGER NOT NULL REFERENCES activity (id),
  device_id INTEGER NOT NULL, ms INTEGER NOT NULL, opens INTEGER NOT NULL,
  PRIMARY KEY (profile_id, day, activity_id, device_id)
) WITHOUT ROWID;
CREATE TABLE together_time (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  other_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, site_id INTEGER NOT NULL REFERENCES site (id),
  device_id INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (profile_id, other_id, day, site_id, device_id)
) WITHOUT ROWID;
CREATE TABLE year_summary (
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  year INTEGER NOT NULL, result TEXT NOT NULL,   -- JSON
  PRIMARY KEY (profile_id, year)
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
-- In both, a NULL profile is every child.
CREATE TABLE allowed (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER REFERENCES profile (id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES site (id),
  path TEXT,                                     -- NULL: the whole site
  activity_id INTEGER REFERENCES activity (id)   -- NULL: every activity
);
CREATE UNIQUE INDEX allowed_once
  ON allowed (site_id, ifnull(profile_id, 0), ifnull(path, ''), ifnull(activity_id, 0));
CREATE TABLE day_limit (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER REFERENCES profile (id) ON DELETE CASCADE,
  -- What it limits: one of these, or the whole day when all are NULL.
  category INTEGER CHECK (category IN (1, 2)),
  site_id INTEGER REFERENCES site (id),
  activity_id INTEGER REFERENCES activity (id),
  ms INTEGER NOT NULL,
  CHECK ((category IS NOT NULL) + (site_id IS NOT NULL) + (activity_id IS NOT NULL) <= 1)
);
CREATE UNIQUE INDEX day_limit_once
  ON day_limit (ifnull(profile_id, 0), ifnull(category, 0), ifnull(site_id, 0), ifnull(activity_id, 0));
CREATE TABLE request (
  id INTEGER PRIMARY KEY,
  uid BLOB NOT NULL UNIQUE,                      -- 16 random bytes, in its events
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL,
  page_id INTEGER NOT NULL REFERENCES page (id),
  asked_ms INTEGER NOT NULL,
  granted INTEGER CHECK (granted IN (0, 1))      -- NULL: not answered
);
CREATE TABLE pass (
  id INTEGER PRIMARY KEY,
  uid BLOB NOT NULL UNIQUE,
  profile_id INTEGER NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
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
- **Whether rules go in the event log**, as the table there assumes, or sync whole, as profiles do.
- **How rules for every child and for one child combine.** Proposed: allowed sites add up, and a child's own limit replaces the shared one.
- **A computer with no camera**, for a child with a card. Proposed: the adult's phone scans the computer's screen, and the adult taps who is playing.
- **How adult settings open offline**, when no adult is signed in on a child's computer.
- **A video watched with its sound off**, which has no input and no sound. Proposed: a playing video counts as sound.
