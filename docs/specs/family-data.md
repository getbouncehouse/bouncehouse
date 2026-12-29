# Family data

> - Status: design — nothing here is implemented yet.
> - Owns what a family's computers and server store about its profiles, devices, history and limits, and how that syncs. What the app stores today is `docs/specs/app-storage.md` -> "Local store" and `docs/specs/titles.md` -> "Records".
> - How an adult signs in is `docs/specs/accounts.md`. How saves sync is `docs/specs/app-storage.md` -> "Syncing entries".

## Future

**Scope: family-data** — in order. "Profiles and devices" is ready to build; the steps after it are the direction, and change as each is designed.

1. **Profiles and devices**, synced: family setup, adult sign-in by phone, locked child profiles, joining a computer.
2. **History**: the event log, sites, visits, time on every site, a child's view of their own history, and an adult's on their phone.
3. **Activities**, with the retro player as their first user, and saves kept by site.
4. **Limits**: allowed sites, daily limits, candy and veggies, and asking to visit.
5. **Supervised sessions**, started from an adult's phone.
6. **A yearly summary** of what each child played.
7. **The key to a child's history held by the family**, and not by us.

### Family setup

A **family** is what the app now calls a household. A button in the title bar starts one; until then the app is an ordinary browser with no account.

- **Must send every pane to "Who's playing?" when setup completes.**
- **Must create a child's profile only for an adult**: on their phone, or on a computer while it joins.
- **Never let a child log a computer out of the family.** That takes an adult, on their phone.
- **Must let the adult choose whether a child clicks their name or shows a card.** A card is a QR code, printed or shown on the adult's phone. It is not a secret: it works only on a joined computer, and a new one revokes the old.
- **Never use a PIN.** Children guess them and adults forget them. An adult approves on a phone that is signed in.

### Adults and new profiles

- **Must take an adult's own phone to open their profile** on a joined computer: they scan a QR code and approve, without digits (rationale). The request goes through the family's Durable Object, lasts 10 minutes and is never stored.
- **Must let only an admin invite an adult.** The adult who starts a family is its admin, and may make others admins. An invitation is an emailed link that works once, for 7 days, with any sign-in; it is refused for someone who is in a family.
- **Must let anyone at a joined computer ask for a new profile**, a child's with a name or an adult's with a name and an email address. The admins are emailed, and nothing is added or sent to that address before one says yes: then a child's profile is made, and an adult is sent an invitation. A request ends after 7 days.
- **Must bound the requests waiting in a family**, so that a child asking again and again cannot fill an admin's inbox.

### Keys

- **Must key and reference rows by integers, never text.** Text is for what a person or a site wrote. The one exception is `user_id`, which points at the sign-in tables pgstencil owns.
- **Must let only the server number what a family shares**: families in Postgres; profiles, devices, requests and events in the family's Durable Object. A number is never used twice, so a computer that was away cannot take a new child for a removed one.
- **Never send any other number to another device.** A computer keeps a profile's own number beside the family's, `family_profile_id`, and sends only that one (rationale). Sites, activities, pages and visits are numbered separately in each copy; an event names a site by its domain and the rest by 16 random or hashed bytes.
- **Never treat a number as a secret.** What must not be guessed is random bytes in a column of its own.

In these tables a category is 1 for candy and 2 for veggies, a `day` is days since 1970-01-01 in the family's time zone, and a color is `0xRRGGBB`.

### Profiles and devices

Postgres finds the family:

```sql
CREATE TABLE family (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE adult (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES family (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL UNIQUE REFERENCES "user" (id) ON DELETE CASCADE,
  is_admin BOOLEAN NOT NULL          -- may invite adults
);
CREATE INDEX adult_family ON adult (family_id);
-- An adult an admin invited. Gone after 7 days.
CREATE TABLE invitation (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES family (id) ON DELETE CASCADE,
  invited_by INTEGER NOT NULL REFERENCES adult (id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL,
  makes_admin BOOLEAN NOT NULL,
  code_hash BYTEA NOT NULL UNIQUE,   -- of the code in the emailed link
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (family_id, email)
);
-- A computer joining a family. Gone after 10 minutes, or one wrong number.
CREATE TABLE pairing (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash BYTEA NOT NULL UNIQUE,  -- in the QR code; becomes the device's
  device_name TEXT NOT NULL,         -- shown on the phone
  user_id TEXT REFERENCES "user" (id) ON DELETE CASCADE,       -- whose phone shows the digits
  digits SMALLINT CHECK (digits BETWEEN 0 AND 99),
  family_id INTEGER REFERENCES family (id) ON DELETE CASCADE,  -- set once they are typed
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK ((user_id IS NULL) = (digits IS NULL)),
  CHECK (family_id IS NULL OR digits IS NOT NULL)
);
```

Each family has a Durable Object of its own, found by `family.id`:

```sql
CREATE TABLE profile (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_key BLOB NOT NULL UNIQUE,                    -- 16 random bytes, for player.id
  is_child INTEGER NOT NULL CHECK (is_child IN (0, 1)),
  adult_id INTEGER UNIQUE,                            -- whose sign-in this is, in Postgres; NULL: nobody's
  kid_safe INTEGER NOT NULL DEFAULT 1 CHECK (kid_safe IN (0, 1)),
  nickname TEXT NOT NULL,
  card_code BLOB UNIQUE,                              -- 16 random bytes, in the QR code on a child's card; NULL: they click their name
  avatar TEXT NOT NULL, color INTEGER NOT NULL,
  last_changed_ms INTEGER NOT NULL,                   -- when the avatar or color last changed
  CHECK (is_child = 0 OR kid_safe = 1),
  CHECK (is_child = 1 OR card_code IS NULL),
  CHECK (is_child = 0 OR adult_id IS NULL)
);
CREATE TABLE device (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash BLOB NOT NULL UNIQUE,                    -- SHA-256 of the token the computer keeps
  name TEXT NOT NULL,
  os TEXT NOT NULL, app_version TEXT NOT NULL,        -- as it last reported
  seen_ms INTEGER                                     -- to the hour
);
-- A profile asked for at a computer, until an admin answers.
CREATE TABLE profile_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT,                                         -- an adult's; NULL: a child
  asked_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX profile_request_once ON profile_request (ifnull(email, name));
```

A computer has the same `profile` table with one more column, `family_profile_id INTEGER UNIQUE`: the family's number for it, NULL until the computer joins. It also has:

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

**Never write a migration from today's tables.** The app has no users yet, so each step starts empty.

The flows below are drafted step by step in `app/stories/Family.stories.tsx`.

### Joining a computer

| Step | What is sent | What is stored |
|---|---|---|
| The computer shows a QR code | It makes a random 32-byte token, and sends the server the token's SHA-256 hash, which is also in the QR code | `pairing` |
| An adult scans it and signs in | Two random digits, to the phone | The digits, and whose phone it is |
| The computer asks for the digits | The digits, with the token | A family, for an adult who has none |
| The adult matches the profiles, on the computer | Who is new, and who keeps which profile, with the OS and version; back come the family's number, the computer's and every profile | The computer and the new profiles |

- **Must end the pairing at the first wrong number.** Two digits are enough only because there is one try (rationale).
- **Must take a press before a phone that is already signed in shows digits**, so that opening a link starts nothing.
- **Must keep a pairing for the first adult whose phone shows its digits**, and refuse anyone else who scans it.
- **Never tell the computer the digits**, only that a phone shows them.
- **Must start again from a new QR code when the pairing ends before the adult finishes.** Its 10 minutes begin again when the digits are right.

**Matching** says whose each profile already on the computer was, and deletes the rest (rationale).

- **Must give a person at most one of them**, with its saves and browsing data, a child's too. A new family's adult starts with the pilot profile; every other one starts as to be deleted.
- **Never change or delete anything before the adult finishes**, and say then what is deleted. All of it is one transaction, once the server has answered, and a second try after a lost answer adds nothing twice.
- **Must warn that a child given a profile gets its sign-ins.**
- **Must let the adult tell the profiles apart** by when each was last played and its saves, or with none, where its time went.
- **Must give a person new to the family the `player_key`, avatar and color of the profile they are given.** One who has a profile keeps their own, and the saves join it as in "Syncing entries" (`docs/specs/app-storage.md`).

### Syncing profiles

**A sync** is one exchange: at start, after a change, and every minute while the app is open. The computer sends the family's number and its token, so that the family's Durable Object answers without Postgres, its OS, its version, and each avatar and color with its `last_changed_ms`. The server answers with every profile and the computer's name.

- **Must make `player.id` from the profile's and the app's `player_key` alone** (rationale). `shared` entries name no family.
- **Must merge the avatar and color, which a child may change offline, by `last_changed_ms`**, under the rule for entries (`docs/specs/app-storage.md` -> "Syncing entries").
- **Must write only what differs**, on the computer and in the Durable Object, so that a sync with no news costs no write.
- **Must take everything else from the server**, so an old computer never brings back what an adult changed.
- **Must remove a profile the server no longer lists**, with its browsing data here. A computer that has joined never creates one.
- **Must erase the family from a computer an adult removed**: every profile, adults' too, with its saves and browsing data. It starts again with a new pilot profile.
- **Must keep a computer's token in the system's keychain**, and only a hash on the server.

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

- **Whether rules go in the event log**, as the table there assumes, or sync whole, as profiles do.
- **How rules for every child and for one child combine.** Proposed: allowed sites add up, and a child's own limit replaces the shared one.
- **A computer with no camera**, for a child with a card. Proposed: the adult's phone scans the computer's screen, and the adult taps who is playing.
- **How adult settings open offline**, when no adult is signed in on a child's computer.
- **A video watched with its sound off**, which has no input and no sound. Proposed: a playing video counts as sound.
