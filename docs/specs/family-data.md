# Family data

> - Status: design — nothing here is implemented yet.
> - Owns what a family's computers and server store about its profiles, devices, history and limits, and how that syncs. What the app stores today is `docs/specs/app-storage.md` -> "Local store" and `docs/specs/titles.md` -> "Records".
> - How a parent signs in is `docs/specs/accounts.md`. How saves sync is `docs/specs/app-storage.md` -> "Syncing entries".

## Future

**Scope: family-data** — in order. "Profiles and devices" is ready to build; the steps after it are the direction, and change as each is designed.

1. **Profiles and devices**, synced: family setup, parent sign-in by phone, locked kid profiles, joining a computer.
2. **History**: the event log, sites, visits, time on every site, a kid's view of their own history, and a parent's on their phone.
3. **Activities**, with the retro player as their first user, and saves kept by site.
4. **Limits**: allowed sites, daily limits, candy and veggies, and asking to visit.
5. **Supervised sessions**, started from a parent's phone.
6. **A yearly summary** of what each kid played.
7. **The key to a kid's history held by the family**, and not by us.

### Family setup

A **family** is what the app now calls a household. A button in the title bar starts one; until then the app is an ordinary browser with no account.

- **Must turn every profile that exists before setup into an adult's.** An adult may have signed in to something in any of them. The pilot profile becomes the founding parent's.
- **Must create every kid's profile new**, and only for a signed-in parent.
- **Must send every pane to "Who's playing?" when setup completes.**
- **Must take a parent's approval to open an adult's profile** on a joined computer.
- **Never let a kid log a computer out of the family.** That takes a parent, on their phone.
- **Must let the parent choose whether a kid clicks their name or shows a card.** A card is a QR code, printed at trading-card size or shown on the parent's phone. It is not a secret: it works only on a joined computer, and a new one revokes the old.
- **May let a parent copy a site's saves from an adult's profile to a kid's**, for a kid who played before setup. Browsing data never moves between profiles.
- **Never use a PIN.** Kids guess them and parents forget them. A parent approves on a phone that is signed in.

### Profiles and devices

Postgres finds the family:

```sql
CREATE TABLE family (id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL);
CREATE TABLE family_member (
  family_id TEXT NOT NULL REFERENCES family (id),
  user_id TEXT NOT NULL,        -- the parent's sign-in
  profile_id TEXT NOT NULL,     -- who they are in the family
  PRIMARY KEY (family_id, user_id)
);
-- A computer waiting for a parent's phone. Gone after 10 minutes.
CREATE TABLE pairing (
  id TEXT PRIMARY KEY,          -- in the QR code
  secret_hash TEXT NOT NULL,    -- of a secret that is never in the QR code
  short_code TEXT NOT NULL,     -- shown on both screens
  device_id TEXT NOT NULL, device_name TEXT NOT NULL,
  os TEXT NOT NULL, app_version TEXT NOT NULL,
  own_family_id TEXT NOT NULL,  -- the ID the computer made for itself
  profiles TEXT NOT NULL,       -- JSON: the ones on it, which become adults'
  family_id TEXT,               -- set when a parent approves
  expires_at TIMESTAMPTZ NOT NULL
);
```

Each family has a Durable Object of its own:

```sql
CREATE TABLE profile (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('adult', 'kid')),
  nickname TEXT NOT NULL,
  sign_in TEXT CHECK (sign_in IN ('click', 'card')),  -- a kid's
  card TEXT UNIQUE,                                   -- the code on their card
  avatar TEXT NOT NULL, color TEXT NOT NULL,
  updated_ms INTEGER NOT NULL                         -- of the avatar and color
);
CREATE TABLE device (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  os TEXT NOT NULL, app_version TEXT NOT NULL,        -- as it last reported
  token_hash TEXT NOT NULL UNIQUE, seen_ms INTEGER    -- the server's own
);
```

A computer has the same `profile` table, and:

```sql
CREATE TABLE this_device (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  family_id TEXT NOT NULL,            -- made at first launch, replaced on joining another family
  device_id TEXT NOT NULL,            -- made at first launch
  joined INTEGER NOT NULL DEFAULT 0,  -- whether a parent has joined it
  name TEXT NOT NULL, split TEXT
);
CREATE TABLE browsing (               -- each profile's cookies and sign-ins here
  profile_id TEXT PRIMARY KEY REFERENCES profile (id) ON DELETE CASCADE,
  browsing_id TEXT NOT NULL UNIQUE
);
CREATE TABLE pane (
  pane TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES profile (id) ON DELETE SET NULL  -- NULL: "Who's playing?"
);
```

**Never write a migration from today's tables.** The app has no users yet, so each step starts empty.

**Joining a computer.** It shows a QR code and a short code. The parent scans, signs in, sees the computer's name and the same short code, and approves. The server adds the computer and its profiles to the family, making one if the parent has none. The computer, asking with its secret, then gets the family's ID and a token, once.

**A sync** is one exchange: at start, after a change, and every minute while the app is open. The computer sends its OS, its version, and each avatar and color with its `updated_ms`. The server answers with every profile and the computer's name.

- **Must make a new family with the ID its first computer already has.** `player.id` and `shared` entries both depend on it, so another ID would cut players off from their saves. An ID that is taken is refused.
- **Must move a computer's `shared` entries to the new ID when it joins a family that exists.** Its players' IDs do change then.
- **Must let the later `updated_ms` win for the avatar and color**, which a kid may change offline, and lower one ahead of the server's clock to the server's.
- **Must take everything else from the server**, so an old computer never brings back what a parent changed.
- **Must remove a profile the server no longer lists**, with its browsing data here. A joined computer never creates one.
- **Must erase the family from a computer a parent removed**: its profiles and the kids' browsing data.
- **Must keep a computer's token in the system's keychain**, and only a hash on the server.

### Sites and activities

A **site** is what a parent allows, limits and sees time on. Its ID is its domain, so every device names it the same way.

- **Must group subdomains under one site by the [Public Suffix List](https://publicsuffix.org/)**, private section included: on `github.io`, each person's subdomain is its own site.
- **May allow one path of a site**, for hosts that put everyone under one address. Its time still counts toward the site.
- **Must keep saves apart by origin and path inside a site.** Grouping never lets one subdomain read another's.

An **activity** is one thing inside a site, such as a game or a lesson, that the site may declare. It takes the place of a title, and any site can use it:

```js
const activity = await bounce.activity.start({ id: "tetris", name: "Tetris" });
activity.allowed;       // whether a parent allows it
activity.remainingMs;   // what is left of today, or null for no limit
activity.onChange(listener);
activity.stop();
```

- **Must count a site's time whether or not it declares an activity**, so declaring falsely mislabels only the site's own time.
- **Must give the API only to a site a parent has allowed to use it.** Any other page could learn from it that a kid may be there.
- **Never tell a site more than whether an activity is allowed and how long is left.**
- **Must show an activity's name as the site's own words.**
- **Must allow everything, with no limit, in `sdk/bounce.js`.**

### The event log

What kids do is recorded as **events**, which the family's Durable Object numbers. A device asks for everything after the last number it has.

| Written by | Events |
|---|---|
| A kid's device | `visit.recorded`, `together.recorded` (two kids playing at once), `visit.asked` |
| A parent | `site.allowed`, `site.disallowed`, `limit.set`, `limit.removed`, `category.set`, `visit.answered`, `pass.given`, `pass.ended` (more time, one visit or a supervised session), `family.changed` (time zone) |

- **Must give each event a random ID, and accept the same one twice as one.**
- **Must name the profile in each event**, so that removing a kid deletes their events and everything built from them, everywhere.
- **Must refuse an event its writer may not write.** A kid's device reports time and asks; only a parent makes a rule.
- **Must build the tables below with one Rust implementation**, in the app and, as WebAssembly, in the Worker. Two would drift, and time left would differ between devices.
- **Must keep an event of a type this version does not know**, and apply it once updated.
- **Must start a new device from a snapshot**, not from the first event.
- **Never store an adult's history off their computer**, or show it to another adult.

What is playing right now is sent live, to share one allowance between devices, and never stored.

### History

A **visit** is a kid on one page. Its event is written when the page or activity changes, the pane closes, the day ends or ten minutes pass; the events of one visit share its ID.

- **Must keep the full URL and title**, so that a parent can see patterns inside a site and give a kid room to explore.
- **Must start a new visit when a page changes its address without loading.**
- **Must remove secrets from a URL before storing it**: everything after `#`, sign-in parameters and tracking tags. Searches and video IDs stay. Of a sign-in page, only the site is kept.
- **Must count time while a page is on screen, and pause after 1 minute with no input and no sound.** A stick resting off center is not input.
- **Must delete visits and daily totals after 13 months**, on devices and the server.
- **Must show a kid their own history**, the same pages and times a parent sees, and tell them there that a parent can see it. They cannot delete it, and looking at it uses none of their time.
- **Must warn a parent who picks clicking a name** that a sibling can then see that kid's history.

```sql
CREATE TABLE page (id TEXT PRIMARY KEY, site TEXT, url BLOB, title BLOB, key_id INTEGER);
CREATE TABLE activity (site TEXT, id TEXT, name BLOB, key_id INTEGER, PRIMARY KEY (site, id));
CREATE TABLE visit (id TEXT PRIMARY KEY, profile_id TEXT, site TEXT, activity TEXT, page_id TEXT,
  device_id TEXT, day TEXT, category TEXT, started_ms INTEGER, active_ms INTEGER);
CREATE INDEX visit_time ON visit (profile_id, started_ms);
CREATE INDEX visit_site ON visit (profile_id, site, started_ms);

-- Totals. An empty activity is the site's, and an empty site the day's: a kid
-- in two panes counts once toward each, so the rows below can add up to more.
CREATE TABLE usage_day (profile_id TEXT, day TEXT, site TEXT, activity TEXT, device_id TEXT,
  ms INTEGER, opens INTEGER,
  PRIMARY KEY (profile_id, day, site, activity, device_id)) WITHOUT ROWID;
CREATE TABLE category_day (profile_id TEXT, day TEXT, category TEXT, device_id TEXT, ms INTEGER,
  PRIMARY KEY (profile_id, day, category, device_id)) WITHOUT ROWID;
CREATE TABLE together_day (profile_id TEXT, other_id TEXT, day TEXT, site TEXT, device_id TEXT, ms INTEGER,
  PRIMARY KEY (profile_id, other_id, day, site, device_id)) WITHOUT ROWID;
CREATE TABLE year_summary (profile_id TEXT, year INTEGER, result TEXT, PRIMARY KEY (profile_id, year));
```

- **Never delete time or saves because a site is no longer allowed.** The time was spent, and the saves return if it is allowed again.

### Who can read it

Parents look mostly from a phone's browser, where a key is easily lost: Safari [deletes a site's data](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) after seven days of use without a visit. So at first **we hold the key**: one for each family, kept in Postgres apart from the history and locked with a secret of the Worker's. The server seals URLs, titles and activity names with it. The goal is that the family's devices hold it and we cannot read them, likely through a passkey.

- **Must mark every sealed value with its key**, so that old and new can exist during the move.
- **Never build a server feature that needs a sealed value**, other than showing it to a signed-in parent. It would stop working the day we give up the key.
- **Must make a page's ID from its URL and the family's key**, and an activity's from the family, the site and the site's own ID, so neither can be guessed and checked.
- **Must destroy the key when a family deletes its account.**
- **Never say that we cannot read a kid's history** until that is so.

### Limits

```sql
-- who: a profile's ID, or 'kids' for every kid. '' is everything at that level.
CREATE TABLE allowed (who TEXT, site TEXT, path TEXT, activity TEXT,
  PRIMARY KEY (who, site, path, activity)) WITHOUT ROWID;
CREATE TABLE day_limit (who TEXT, category TEXT, site TEXT, activity TEXT, ms INTEGER,
  PRIMARY KEY (who, category, site, activity)) WITHOUT ROWID;
CREATE TABLE category (site TEXT, activity TEXT, category TEXT, PRIMARY KEY (site, activity)) WITHOUT ROWID;
CREATE TABLE request (id TEXT PRIMARY KEY, profile_id TEXT, device_id TEXT, url TEXT, state TEXT, asked_ms INTEGER);
CREATE TABLE pass (id TEXT PRIMARY KEY, profile_id TEXT, kind TEXT, detail TEXT, until_ms INTEGER);
```

- **Must share one daily limit across a kid's devices**, and apply the strictest of the day's, the category's, the site's and the activity's.
- **Must keep applying the last synced rules offline**, and add the time when the device reconnects.
- **Must count a site nobody has labeled as the family's default category**, candy at first.
- **Must take the day from the family's time zone, and the time from the server when online**, so that changing a computer's clock starts no new day.

### Undecided

- **Whether rules go in the event log**, or sync whole, as profiles do.
- **How rules for every kid and for one kid combine.** Proposed: allowed sites add up, and a kid's own limit replaces the shared one.
- **A computer with no camera**, for a kid with a card. Proposed: the parent's phone scans the computer's screen, and the parent taps who is playing.
- **How parent settings open offline**, when no parent is signed in on a kid's computer.
- **What removing a computer does to an adult's profile there**, which may be signed in to email or shopping.
- **A video watched with its sound off**, which has no input and no sound. Proposed: a playing video counts as sound.
