# Family data

> - Families, joining and syncing people are built, on the server and on computers. Each computer records its children's history and sends it to the server, for the child and the family's adults to read. Each child's mode and rules are kept, synced and applied, and an adult's phone sets them and answers a child who asks. Limits are set on an adult's phone, synced and counted, and stop a child, who may ask for more time.
> - Owns what a family's computers and server store about its people, devices, rules, history and limits, and how that syncs. What else a computer stores is `docs/specs/app-storage.md` -> "Local store" and `docs/specs/titles.md` -> "Records".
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

## Time

Only moments and lengths are stored with what happened. Days and hours are worked out when they are asked for, from the family's time zones.

| Kind | What it is | Comes from |
|---|---|---|
| **A moment**, such as `started_ms` | Milliseconds since 1970-01-01 UTC | The server's clock, as the computer last learned it |
| **A length**, such as `active_ms` | Milliseconds | A timer that only runs forward, never two moments subtracted |
| **A day or an hour** | The date or hour it was for the family at a moment | The moment, and the time zone the family was in then |

```sql
CREATE TABLE time_zone (                         -- where the family was, from each moment until the next
  from_ms INTEGER PRIMARY KEY,                   -- the first is 0
  name TEXT NOT NULL                             -- such as America/Los_Angeles
);
```

- **Must take the family's time zone from the computer that starts it**, and never from one that joins later, or from a computer's own setting after that (rationale). A name the server doesn't know is UTC.
- **Must let only an adult change it after that**, on their phone, as one setting. A change replaces the name of the list's one row, so every day and hour shown changes, past ones too.
- Reserved: **must read the time zone from the list everywhere**, as if it had many rows, for the **family-data** scope under `## Future`: it has one. Nothing recorded is rewritten when it has more.
- **Never store a day or an hour with what happened.**
- **Must count a visit toward the day it started in.** One ends at the family's midnight, so only changing the time zone later can leave one across two days.
- **Must add up every moment with the same date as one day.** A family flying west just after midnight is back in the day before, and what was played in it still counts.
- **Must send the server's time and the whole list in each sync answer**, and in the one that finishes joining. A computer keeps both, and how far its own clock is from the server's, for when it has no internet.
- **Must measure a moment from the last server time by a timer that counts sleep**, while the app runs. A length never includes sleep. After a restart with no internet, the computer's clock is trusted until the next sync (rationale).
- **Never correct a moment already stored.**
- **Must use the computer's own clock and date outside a family**, for titles and looks. In one, they use the family's.

Source of truth: `Clock` and `Zones` in `crates/bounce-history/src/time.rs`; `Time` in `app/src-tauri/src/time.rs`; `time` in `server/worker/family.ts`.

## Sites

A **site** is what an adult allows, limits and sees time on. It is named by its root domain: `games.poki.com` is on `poki.com`.

- **Must group subdomains under one site by the [Public Suffix List](https://publicsuffix.org/)**, private section included: on `github.io`, each person's subdomain is its own site. A host with no root domain, such as an IP address, is its own.
- **Must keep a short list of exceptions in the app**: `scratch.mit.edu` and `classroom.google.com` are sites of their own, and `youtu.be` is `youtube.com`.
- **Must let the computer pick the site**, and send it with each page: the server will not always be able to read the URL.

Source of truth: `site_of` in `crates/bounce-history/src/site.rs`.

## History

Only a child of a family has history. A **visit** is a child on one page, from when its address shows until it changes. The computer it happened on is the only one that writes it, so nothing merges (rationale). Each is sent to the server ("Keeping history on the server").

- **Never record an adult**, on their computer either. Before a computer joins a family it records nobody, since nobody has said who is a child.
- **Must keep the full URL and title**, so that an adult can see patterns inside a site and give a child room to explore.
- **Must take the address and title from the webview**, never from a script in the page, and only of an `http` or `https` page.
- **Must remove secrets from a URL before storing it**: everything after `#`, sign-in parameters and tracking tags. Searches and video IDs stay. Of a sign-in page, only the site is kept, and no title.
- **Must count time while a page is on screen, and pause after 1 minute with no input and no sound.** While another window has focus, only sound counts. A stick resting off center is not input. An address that changes by itself is not either, but someone new in a pane, and the toolbar's address and arrows, are.
- **Must end a visit** when no pane shows its page to that child any more, what its time counts toward changes ("Counting toward a limit"), the day ends, the computer sleeps, or nothing has counted for 10 minutes. It ends at the moment it last counted, even if the app learns of the sleep only on waking. One under a second is not kept.
- **Must begin a new visit when time next counts on a page whose visit has ended**, not when the computer wakes: a lid opened and left alone is no visit.
- **Must count a child in two panes once.** A child may take both, one for a friend, each with a controller. An hour of that is an hour:

| The two panes show | What is recorded |
|---|---|
| The same page | One visit, which counts while either pane does |
| Two pages of one site | Two visits; of the panes that would count, only the one used last does |
| Two sites | Two visits, each counting its own time; `unshared_ms` goes to the one that has counted longest without a break |

- **Must delete a visit after 13 months**, then a page and a site that nothing names.
- **Must credit the mouse and the keyboard to the pane with the keyboard**: the system says only how long ago they were used. A controller counts for the panes it is routed to.
- **Never log a URL or a title.**

On each computer:

```sql
CREATE TABLE site (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE
);
CREATE TABLE page (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES site (id),
  url TEXT, title TEXT
);
CREATE UNIQUE INDEX page_once ON page (site_id, person_id, ifnull(url, ''));
CREATE TABLE visit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,          -- never used twice
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  started_ms INTEGER NOT NULL,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,  -- NULL: none covers it
  last_ms INTEGER NOT NULL, active_ms INTEGER NOT NULL, unshared_ms INTEGER NOT NULL,
  candy_ms INTEGER NOT NULL,                     -- 0 for veggies
  activity_ms INTEGER NOT NULL,                  -- 0 in no activity
  sent_ms INTEGER NOT NULL DEFAULT 0,            -- the active_ms the server has
  CHECK (unshared_ms BETWEEN 0 AND active_ms),
  CHECK (candy_ms BETWEEN 0 AND active_ms),
  CHECK (activity_ms BETWEEN 0 AND active_ms),
  CHECK (active_ms <= last_ms - started_ms)
);
CREATE INDEX visit_time ON visit (person_id, started_ms);
CREATE INDEX visit_page ON visit (page_id);
CREATE INDEX visit_activity ON visit (activity_id);
CREATE INDEX visit_unsent ON visit (id) WHERE active_ms > sent_ms;
```

Two visits of one child may start in the same millisecond, as in two panes at midnight, so the computer's number tells them apart. `last_ms` is `started_ms` and the length since.

Every total is a sum over visits: `active_ms` for a site, `unshared_ms` for a day. Two children playing together are visits that overlap.

Source of truth: `Recorder` in `crates/bounce-history/src/recorder.rs`, and its tests, which run each rule on a test clock; `Page` in `crates/bounce-history/src/page.rs`; `tick` in `app/src-tauri/src/history.rs`; `keep_visit` in `crates/bounce-store/src/history.rs`.

## Keeping history on the server

The computer keeps raising a visit's time, and the server keeps the larger.

| Call | What it does |
|---|---|
| `POST /api/computer/history` | Sends up to 500 visits whose time has grown, each with its number, person, site, URL, title and activity. A computer does so with its timed sync |

- **Must let the sync answer say whether the server keeps this family's history.** A computer records either way, and once it does sends everything it has.
- **Must make sending safe to repeat.** A computer marks as sent only the time it sent, and the server never lowers one.
- **Must accept and drop a visit the server won't keep**, so that it never blocks the rest: of someone removed or an adult, past 13 months, more than a day ahead, or one that makes no sense.
- **Must name a person by the family's number, a site by its domain and a page by its URL.** Each copy numbers sites and pages for itself.
- **Must page through visits by their whole key**, never by start time alone, which would skip one of two that started together.
- **Never keep on a computer what another one recorded.** With no internet a child sees what happened on this one.
- **Must delete a visit after 13 months there too**, then a page and a site that nothing names, by the Durable Object's alarm, for a family that has stopped syncing.
- **Must decide in one function whether a family's history is kept.** It says yes for every family.

```sql
CREATE TABLE history_key (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  locked BLOB NOT NULL,                          -- the family's key, locked with the Worker's secret
  made_ms INTEGER NOT NULL
);
CREATE TABLE site (
  id INTEGER PRIMARY KEY,
  digest BLOB NOT NULL UNIQUE,                   -- of the domain
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  domain BLOB NOT NULL                           -- sealed
);
CREATE TABLE page (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES site (id),
  digest BLOB NOT NULL,                          -- of the URL, or of the site alone
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  url BLOB, title BLOB,                          -- sealed; a NULL url is the site's sign-in pages
  UNIQUE (person_id, digest)
);
CREATE INDEX page_site ON page (site_id, person_id);
CREATE TABLE visit (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  started_ms INTEGER NOT NULL,
  device_id INTEGER NOT NULL REFERENCES device (id),
  device_visit_id INTEGER NOT NULL,              -- that computer's own number for it
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,  -- NULL: none covered it
  last_ms INTEGER NOT NULL,                      -- when it last counted
  active_ms INTEGER NOT NULL,                    -- the time that counted
  unshared_ms INTEGER NOT NULL,                  -- the part no other pane was already counting
  candy_ms INTEGER NOT NULL,                     -- the part none was already counting toward candy
  activity_ms INTEGER NOT NULL,                  -- the part none was already counting toward the activity
  PRIMARY KEY (person_id, started_ms, device_id, device_visit_id),
  CHECK (unshared_ms BETWEEN 0 AND active_ms),
  CHECK (candy_ms BETWEEN 0 AND active_ms),
  CHECK (activity_ms BETWEEN 0 AND active_ms),
  CHECK (active_ms <= last_ms - started_ms)
) WITHOUT ROWID;
CREATE INDEX visit_page ON visit (page_id);
CREATE INDEX visit_activity ON visit (activity_id);
```

A page keeps the site it was first sent with.

Source of truth: `History` in `server/worker/history.ts`; `keepsHistory` in `server/worker/family.ts`; `planForgetting` in `server/worker/family-object.ts`; `send_history` in `app/src-tauri/src/family/mod.rs`.

## Reading history

| Call | From | What it does |
|---|---|---|
| `POST /api/computer/history/read` | A computer | Pages of the child in a pane, as `visits` gives them, and with dates the same as `sites` |
| `GET /api/family/children/:id/sites?from&to` | An adult's phone | Time and visits for each site |
| `GET /api/family/children/:id/hours?from&to` | An adult's phone | Time for each hour of each day |
| `GET /api/family/children/:id/visits?site&before` | An adult's phone | Pages, newest first, of one site or all |

- **Must let a computer read only the child signed in to its pane**, which the computer enforces: the server knows the computer, not who is at it.
- **Must take `from` and `to` as the family's dates**, both included.
- **Must spread a visit's time evenly from its start to its last moment** in a report by hour.
- **Must show a child their own history**, the same pages and times an adult sees, and tell them there, in their pane's player panel, that an adult can see it. They cannot delete it, and looking at it uses none of their time.
- **Must warn an adult who picks clicking a name** that a sibling can then see that child's history.
- **Must show a child what this computer recorded while the server can't be reached**, and say so. A list begun from the server is never continued from here: the numbers in it are the server's.
- **Must take only an `http` or `https` URL from a computer**: an adult's page links to it.

Source of truth: `ChildHistory` in `server/src/History.tsx`; `History` in `app/src/History.tsx`; `read_history` in `app/src-tauri/src/family/mod.rs`; `spans` and `spread` in `server/worker/family-time.ts`.

## Who can read it

**We hold the key** to a family's history: one for each family, kept in its Durable Object and locked with `HISTORY_SECRET`, a secret of the Worker's (rationale). The server seals domains, URLs and titles with it. Without it, what is stored shows when each child was browsing, for how long, on how many sites, and the family's time zones.

- **Must mark every sealed value with its key**, so that old and new can exist when the key is replaced.
- **Never build a server feature that needs a sealed value**, other than showing it to a signed-in adult, or to a child on their computer. It would stop working the day we give up the key.
- **Must make a `digest` with the family's key**, from what it stands for and which kind of thing that is, so that nobody without the key can guess a site and check.
- **Never say that we cannot read a child's history**: we can.

Source of truth: `HistoryKey` in `server/worker/history-key.ts`.

## Playroom and Adventure

What each child may open, which any adult sets from their phone. Each child is in one of two modes, which differ only in what happens to a page no rule names:

| Mode | `person.mode` | A page no rule names |
|---|---|---|
| **Playroom** | 1 | Is blocked |
| **Adventure** | 2 | Opens |

An **activity** is a tile an adult made, such as "Minecraft": a name, the address it opens, every place it covers, and whether its time is candy or veggies ("Limits"). It is for one child, several, or every child. A **block** is a place a child may not open, with a message from the adult if they wrote one.

- **Must keep a child's activities, blocks and favorites in both modes**, so that changing the mode changes nothing else, and can be undone.
- **Must put a new child in Adventure unless the adult picks**, since a Playroom with no activities opens nothing.
- **Must offer, when an adult moves a child to Playroom, their favorites and their most used sites of the last 30 days**, and make an activity of each one the adult keeps, in the same change as the mode: `POST /api/family/children/:id/playroom`.
- **Never apply a rule to an adult**, or before a computer joins a family.
- **Must have one implementation of matching**, on the computer. The server and the phone never decide whether a page opens.

Source of truth: `Rules` in `crates/bounce-rules/src/lib.rs`; `ModePage` in `server/src/Rules.tsx`; `startPlayroom` in `server/worker/family.ts`.

### Places

Activities and blocks name **places**. A place covers itself and everything under it:

| Place | Covers |
|---|---|
| `poki.com`, a site's own domain | Every page of that site, as "Sites" draws it: `youtube.com` covers `youtu.be`, and `mit.edu` does not cover `scratch.mit.edu` |
| `kids.youtube.com`, any other host | That host and its subdomains, of the same site |
| `scratch.mit.edu/projects` | That path and what is under it, on every host the place would cover without it, and not `/projects-old` |
| `youtube.com/watch?v=abc` | The same, with that parameter, whatever others there are: `m.youtube.com/watch?v=abc` too |

- **Never add wildcards or patterns** (rationale).
- **Must ignore `http` or `https`, a leading `www.`, and everything after `#`.** A port other than the usual one is part of the host.
- **Must take any host as a place, one word such as `router` too**, as the computer does. The phone refuses a word alone only where an adult types it.
- **Must let the narrower place win.** A site's own domain is wider than any other host of the site, `youtu.be` included; of two others, the one with more parts is narrower. For the same host the longer path wins, then more parameters. So a page's own address, with its host, path and every parameter, is as narrow as a place gets. Of two rules for the same place, the child's own beats one for every child, and then a block beats an activity.

- **Must let an adult who answers an ask pick a place from buttons**: this page, everything under its path, its host, or the whole site.

Source of truth: `Place` in `crates/bounce-rules/src/place.rs`; `placeOf`, `typedPlaceOf` and `placesFor` in `server/worker/place.ts`, which only spell them.

### Rules on the server

| Call | From | What it does |
|---|---|---|
| `GET /api/family/rules` | An adult's phone | Every activity and block |
| `POST /api/family/activities`, `PUT` and `DELETE /api/family/activities/:id` | An adult's phone | Makes, changes or removes an activity |
| `PUT /api/family/blocks`, `DELETE /api/family/blocks/:id` | An adult's phone | Blocks a place, or changes its message, or removes it |
| `POST /api/computer/sync` | A computer | Sends its `rulesVersion`, and is given `rules`, or null when that is the family's |

- **Must sync rules whole, and only when they changed**: the answer holds everything when the computer's version is another. Only an adult's phone writes them, and any adult may.
- **Must keep an activity with no child**, so that it can be given again.
- **Must keep the number of an activity or a block that stays** when a computer takes new rules: what was blocked names it.
- **Must sync limits, favorites and the week's asks with them**, answers and messages included, under the same version. Each block and answer has its adult's name, so an adult's new name or leaving is a change of the rules too.

A computer has the same tables but `rules` and `ask_block`, with text in place of what is sealed, no `digest` or `key_id`, its own numbers for people, and the version in `this_device.rules_version`.

```sql
CREATE TABLE rules (
  id INTEGER PRIMARY KEY CHECK (id = 1),         -- one row, from the first change
  version INTEGER NOT NULL
);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  name BLOB NOT NULL, start_url BLOB NOT NULL,   -- sealed
  is_candy INTEGER NOT NULL CHECK (is_candy IN (0, 1))
);
CREATE TABLE activity_place (
  activity_id INTEGER NOT NULL REFERENCES activity (id) ON DELETE CASCADE,
  digest BLOB NOT NULL,                          -- of the place
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  place BLOB NOT NULL,                           -- sealed
  PRIMARY KEY (activity_id, digest)
) WITHOUT ROWID;
CREATE TABLE activity_for (
  activity_id INTEGER NOT NULL REFERENCES activity (id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE  -- NULL: every child
);
CREATE UNIQUE INDEX activity_for_once ON activity_for (activity_id, ifnull(person_id, 0));
CREATE INDEX activity_for_person ON activity_for (person_id);
CREATE TABLE block (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE, -- NULL: every child
  digest BLOB NOT NULL,                          -- of the place
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  place BLOB NOT NULL, message BLOB,             -- sealed
  said_by INTEGER REFERENCES person (id) ON DELETE SET NULL  -- the adult who wrote that, or blocked it
);
CREATE UNIQUE INDEX block_once ON block (digest, ifnull(person_id, 0));
CREATE INDEX block_person ON block (person_id);
```

Source of truth: `RulesPage` in `server/src/Rules.tsx`; `RuleBook` in `server/worker/rules.ts`; `take_rules` in `crates/bounce-store/src/rules.rs`.

### Blocked pages

- **Must check every address a pane itself goes to**: typed, linked, redirected to, gone back to, or changed in place by the page. **Never check what is embedded in a page**: many games are on a domain of their own.
- **Must watch the address on a Mac, and cancel nothing there** (rationale): it tells of a frame's navigation as it does of the pane's. Windows tells of the pane's alone, each step of a redirect too, and a blocked one is cancelled. A pane opens no new window on either.
- **Must apply a change of mode or rule at the computer's next sync, to the pages already open too.** One that was blocked and no longer is opens by itself.
- **Must go on applying the last rules with no internet.**
- **Never let a rule turn off kid safe**: an activity opens nothing that kid safe blocks.
- **Must show the child `app/blocked.html` in its place**, with the adult's message under their name, a way back, and in either mode a button that asks for it, gone while an adult has yet to answer. Kid safe's own reasons have no such button.
- **Must read what that page is about from the webview's address, and check it against the rules again**, for the message and for an ask: any site can open that page with anything in its address.
- **Must record each blocked page**, kid safe's included: the child, the moment, the page, the activity they were in, and why. The same page again within 10 minutes raises the count of the first. **Never record one because the filter can't be reached.**
- **Must keep the host of a blocked sign-in page as its URL**, such as `https://accounts.google.com/`, so that an adult can allow that host and not its whole site.
- **Must keep, seal, send and delete it as a visit is**, without secrets in its URL. `POST /api/computer/blocked` takes up to 500, each with its number and its count, and never lowers one.

The activity a child is in is the one a pane last had that covers its page: it stays until the pane goes to an address that only another one covers, or closes.

```sql
CREATE TABLE blocked (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  blocked_ms INTEGER NOT NULL,                   -- the first time
  device_id INTEGER NOT NULL REFERENCES device (id),
  device_blocked_id INTEGER NOT NULL,            -- that computer's own number for it
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,  -- NULL: in none
  reason INTEGER NOT NULL CHECK (reason IN (1, 2, 3)),  -- no rule names it, a block, kid safe
  block_id INTEGER REFERENCES block (id) ON DELETE SET NULL,  -- the one that won
  times INTEGER NOT NULL CHECK (times > 0),
  PRIMARY KEY (person_id, blocked_ms, device_id, device_blocked_id)
) WITHOUT ROWID;
CREATE INDEX blocked_page ON blocked (page_id);
CREATE INDEX blocked_activity ON blocked (activity_id);
CREATE INDEX blocked_block ON blocked (block_id);
```

- **Must keep a page while a visit, a favorite, a blocked page or an ask names it.**
- **Must show an adult kid safe's apart from the rest**, and never offer to allow one. `GET /api/family/children/:id/blocked?before` gives both, newest first.
- **Must show a child what was blocked for them as an adult sees it**, beside their history: `POST /api/computer/blocked/read`, or this computer's own while the server can't be reached.
- **Never notify an adult that a page was blocked.** Only asking does.

Source of truth: `instead_of` and `apply` in `app/src-tauri/src/blocked.rs`; `open_pane` in `app/src-tauri/src/lib.rs`; `keep_blocked` in `crates/bounce-store/src/blocked.rs`; `takeBlocked` in `server/worker/history.ts`; `showBlocked` in `app/src/blockedview.ts`; `BlockedPage` in `server/src/Rules.tsx`.

### Asks

`POST /api/computer/asks` sends the page, the activity the child is in and every block that covers the page, which the computer works out. An adult's phone lists what is waiting, and any adult answers with `POST /api/family/asks/:id`: the first answer stands.

- **Must limit how many pages a child has waiting**, to 10. Asking for the same one again adds nothing, and names the blocks there are now. Each ask is deleted after 7 days, and its page if nothing else names it, by the same alarm as a visit.
- **Must email every adult of the family when a child asks**, at most once an hour for each child, naming the site, outside the subject and preview line, and never the page (rationale).
- **Must offer, to a child in Playroom, the hosts lately blocked in the same activity**, to allow with the page: a site that signs in through another needs both.
- **Must make a yes open the page**, whatever rules cover it. When blocks do, the phone names them all, not only the winner, and offers two answers:
  - **This page alone**: an activity of the child's own, named after the site, gains it, and their own block on exactly this page is removed. Nothing is narrower, so it opens. **Never offer it for a blocked sign-in page that a block on a path covers**: only its host was kept, which is wider.
  - **Remove the blocks**, all of them, for whoever each is for. In Playroom the place the adult picks is added to an activity too, or no rule would name the page.
- **Must answer yes for this page alone when no block an ask met is left**, in Adventure: an ask does not hear of a block made after it, which may cover the page.
- **Must otherwise put what is allowed in an activity of its own**, named after the site, for that child unless the adult picks every child. Another page of the site, for the same children, joins it while it has room. **May add a place to the activity the child was in** only when the adult picks so (rationale).

```sql
CREATE TABLE ask (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,
  asked_ms INTEGER NOT NULL,
  emailed_ms INTEGER,                                         -- NULL: this one sent no email
  is_allowed INTEGER CHECK (is_allowed IN (0, 1)),            -- NULL: waiting
  key_id INTEGER REFERENCES history_key (id), message BLOB,   -- sealed
  said_by INTEGER REFERENCES person (id) ON DELETE SET NULL,  -- the adult who answered
  CHECK ((message IS NULL) = (key_id IS NULL))
);
CREATE UNIQUE INDEX ask_waiting ON ask (person_id, page_id) WHERE is_allowed IS NULL;
CREATE INDEX ask_page ON ask (page_id);
CREATE TABLE ask_block (                         -- every block that covered the page
  ask_id INTEGER NOT NULL REFERENCES ask (id) ON DELETE CASCADE,
  block_id INTEGER NOT NULL REFERENCES block (id) ON DELETE CASCADE,
  PRIMARY KEY (ask_id, block_id)
) WITHOUT ROWID;
CREATE INDEX ask_block_block ON ask_block (block_id);
```

Source of truth: `ask_for_page` in `app/src-tauri/src/family/mod.rs`; `Asks` in `server/worker/asks.ts`; `askEmail` in `server/worker/family-emails.ts`; `AskPage` in `server/src/Rules.tsx`.

### A child's start page

For a child of the family, a pane's start page (`docs/specs/panes.md` -> "Address bar") shows their activities above the controller check, in Adventure their favorites after them, and the last answer to each page they asked for this week. A blocked page shows its own. A **favorite** is a page a child starred.

- **Must work with a pad that is the pane's mouse**: a tile is a button or a link in the pane, and a blocked page has a way to the start page. The star and the way back from any other page are in the toolbar, which no pad reaches.
- **Must put the child in the activity whose tile they press.**
- **Must let a child star a page in Adventure alone**, and take the star away, with `POST /api/computer/favorites`. It needs internet: this computer shows a star only once the server has it. A sign-in page has no star, and a child has at most 100.
- **Never treat a favorite as allowed**: in Playroom it opens only if an activity covers it. A child could otherwise approve their own.
- **Must show what a sync changed on a page already open.** The app calls `window.__bouncehouseRefresh` on its own pages.

```sql
CREATE TABLE favorite (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  PRIMARY KEY (person_id, page_id)
) WITHOUT ROWID;
CREATE INDEX favorite_page ON favorite (page_id);
```

Source of truth: `app/src-tauri/src/start.rs`; `showStart` in `app/src/startview.ts`; `star` in `server/worker/history.ts`.

## Limits

How long each child may play, which any adult sets, for every child or for one. Limits hold in both modes:

| Limit | Example |
|---|---|
| **The day** | 2 hours a day |
| **Candy** | 1 hour of candy |
| **An activity** | 30 minutes of Minecraft |
| **Bedtime** | Nothing from 8 in the evening to 7 in the morning |

Each has an amount for school days and one for weekends. An activity is **candy** or **veggies**, as the adult marks it, and candy until they do. A page in no activity is candy.

- **Must stop play at whichever limit is reached first.** Veggies count toward the day too: an adult who wants them unlimited limits candy alone.
- **Must let a child's own limit replace the one for every child**, of the same kind and activity, "no limit" included.
- **Must have one set of weekend days for a family**, Saturday and Sunday until an adult changes it.
- **Must take a night's bedtime from the day it ends on**: with the usual weekend, Friday and Saturday nights are weekend nights, and Sunday's is a school night.
- **Must read a bedtime on the family's clock**, so that 8 in the evening stays 8 when the clocks change.
- **Never limit an adult**, or anyone before a computer joins a family.
- **Must have one implementation of when a child stops**, on the computer, as with matching.

Source of truth: `Limits` in `crates/bounce-limits/src/lib.rs`, and its tests, which run each rule on the family's clock.

### Counting toward a limit

What counts is what history counts ("History"), on the family's days ("Time"). A child in two panes counts once toward each limit, and the two may be in one activity, or both be candy, on two sites. So each visit says how much of its time was not already counted toward each.

- **Must sum `unshared_ms` for the day, `candy_ms` for candy and `activity_ms` for an activity.**
- **Must count a page toward an activity only if the activity covers it**, and when several do, toward the one the child is in ("Blocked pages"). A child stays in an activity on a page none covers, but that page is candy.
- **Must begin a new visit when the page's activity or its mark changes.** What was counted stays as it was.
- **Must share each limit between a child's computers**: the sync answer's `counted` says what the family's other computers have counted today for each child, toward the day, candy and each activity, and a computer adds its own visits. Two used at once may pass a limit by about the minute between syncs.
- **Never count a computer's own visits in its `counted`**, and take it as of the day it was at the answer's `nowMs`. So nothing is counted twice when an answer is lost, the app restarts, or midnight passes.
- **Must go on applying limits with no internet**, with what the others had counted when last heard, that day.

Source of truth: `toward` in `crates/bounce-rules/src/lib.rs`; `Recorder` in `crates/bounce-history/src/recorder.rs`; `used` and `take_elsewhere` in `crates/bounce-store/src/limits.rs`; `counted` in `server/worker/history.ts`.

### More time

An adult gives 15, 30 or 60 minutes.

- **Must measure extra time by the clock**, from when it is given (rationale).
- **Must let nothing but a later bedtime stop the child until then**: not the day's limit, candy's or an activity's, nor a bedtime that had begun when it was given.
- **Must go on counting meanwhile**, so that when it ends, a limit that was used up still is.
- **Must add to extra time that has not ended**, from its end, and take the later moment as when all of it was given: 30 minutes at 7:45 stop for a bedtime at 8:00, and 30 more at 8:05 last until 8:45.

Source of truth: `give` in `server/worker/limits.ts`; `Limits` in `crates/bounce-limits/src/lib.rs`.

### When time runs out

A **cover** is a page of the app's own over a pane whose child is out of time. What is beneath stays as it was.

- **Must warn in the child's own panes 5 minutes and 1 minute before**, for a bedtime too, and never take the keyboard from the page to do it.
- **Must cover the pane, and never close or reload its page**: unsaved play is still there when time is given. While covered the page gets no input, controllers included (`docs/specs/gamepad-routing.md` -> "Pointer mode"), makes no sound and counts no time, toward its titles' limits too.
- **Must freeze a covered page on Windows**, and silence it first, as a page may refuse to freeze (rationale). A video it was playing stays paused, where it was, until the child plays it.
- **Must cover only what is out of time.** Another child's pane plays on, and a child out of candy may leave for veggies. Out of the day's time, or at bedtime, all of their panes are covered, the start page too.
- **Must leave the toolbar working**, and decide again at once when the pane's address changes.
- **Must say on the cover what ran out and when there is more**, and offer to ask for more time, to go to the start page when something there may still open, and to let someone else play.
- **Must let a pad that is the pane's mouse press everything on the cover**, which the toolbar does not.
- **Must apply a changed limit at the next sync**, and uncover a pane that has time again.
- **Must let an app's own titles keep their limits on that computer** (`docs/specs/titles.md`). The stricter applies.
- **Must uncover every pane if the history recorder stops**, as nothing counts time then (`docs/specs/startup.md` -> "Degraded start").

Source of truth: `check` in `app/src-tauri/src/cover.rs`; `Warnings` in `crates/bounce-limits/src/lib.rs`; `silence` and `freeze` in `app/src-tauri/src/native.rs`; `showCover` in `app/src/coverview.ts`.

### Asking for more time

`POST /api/computer/time-asks` asks for a child, from a cover. Any adult answers with `POST /api/family/time-asks/:id`, how long or no, and the first answer stands.

- **Must email every adult of the family when a child asks**, for the first 3 asks a day of each child. A later one is still listed by `GET /api/family`.
- **Must let one ask wait at a time**, and end it with the family's day.
- **Must take time given unasked as a yes** to an ask that waits.
- **Must sync every 10 seconds while a child waits at a cover**, and show the answer there, with the adult's message under their name when it is no. The child may then ask again.

```sql
CREATE TABLE time_ask (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  asked_ms INTEGER NOT NULL,
  is_allowed INTEGER CHECK (is_allowed IN (0, 1)),            -- NULL: waiting
  key_id INTEGER REFERENCES history_key (id), message BLOB,   -- sealed
  said_by INTEGER REFERENCES person (id) ON DELETE SET NULL,  -- the adult who answered
  CHECK ((message IS NULL) = (key_id IS NULL))
);
CREATE UNIQUE INDEX time_ask_waiting ON time_ask (person_id) WHERE is_allowed IS NULL;
```

A computer has each child's last ask of the day, synced with the rules.

Source of truth: `TimeAsks` in `server/worker/time-asks.ts`; `timeAskEmail` in `server/worker/family-emails.ts`; `ask_for_time` in `app/src-tauri/src/family/mod.rs`.

### Limits on an adult's phone

Any adult sets each limit and bedtime, for every child or for one, and the weekend days, marks an activity, gives more time and answers an ask.

- **Must say until when extra time lasts**, on the family's page and the child's, and that a later bedtime may end it sooner.
- **Must show whether a child has a limit of their own or every child's**, and let an adult go back to every child's.
- **Must show what each child has used today** toward each limit, from every computer, as of its last sync.

Source of truth: `LimitsPage` and `TimeAskCard` in `server/src/Limits.tsx`; `ActivityForm` in `server/src/Rules.tsx`.

### Tables of limits

| Call, from an adult's phone | What it does |
|---|---|
| `GET /api/family/limits` | Every limit and bedtime, the weekend days, each child's last extra time, and what each has used today |
| `PUT /api/family/limits` | Sets one limit, or with null `amounts` takes it away: a child has the one for every child again |
| `PUT /api/family/bedtimes` | The same for a bedtime, with `nights` |
| `PUT /api/family/weekend` | Sets the weekend days |
| `POST /api/family/children/:id/time` | Gives a child more time, and answers until when |

They sync with the other rules ("Rules on the server"). A computer has the same tables, and `elsewhere`, the last `counted` it heard.

```sql
-- In both, a NULL person is every child.
CREATE TABLE time_limit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE,
  kind INTEGER NOT NULL CHECK (kind IN (1, 2, 3)),            -- the day, candy, an activity
  activity_id INTEGER REFERENCES activity (id) ON DELETE CASCADE,
  school_ms INTEGER CHECK (school_ms >= 0),                   -- NULL: no limit
  weekend_ms INTEGER CHECK (weekend_ms >= 0),
  CHECK ((kind = 3) = (activity_id IS NOT NULL))
);
CREATE UNIQUE INDEX time_limit_once ON time_limit (kind, ifnull(activity_id, 0), ifnull(person_id, 0));
CREATE INDEX time_limit_person ON time_limit (person_id);
CREATE INDEX time_limit_activity ON time_limit (activity_id);
CREATE TABLE bedtime (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER UNIQUE REFERENCES person (id) ON DELETE CASCADE,
  -- Minutes after noon, until the next noon: 480 is 8 in the evening. Both NULL: none.
  school_from INTEGER, school_until INTEGER,
  weekend_from INTEGER, weekend_until INTEGER,
  CHECK ((school_from IS NULL) = (school_until IS NULL)),
  CHECK ((weekend_from IS NULL) = (weekend_until IS NULL)),
  CHECK (school_from IS NULL OR (0 <= school_from AND school_from < school_until AND school_until <= 1440)),
  CHECK (weekend_from IS NULL OR (0 <= weekend_from AND weekend_from < weekend_until AND weekend_until <= 1440))
);
CREATE UNIQUE INDEX bedtime_shared ON bedtime (1) WHERE person_id IS NULL;
CREATE TABLE week (                              -- one row, from the first change
  id INTEGER PRIMARY KEY CHECK (id = 1),
  weekend INTEGER NOT NULL CHECK (weekend BETWEEN 0 AND 127)  -- 1 for Sunday, 2 for Monday, to 64
);
CREATE TABLE extra_time (
  person_id INTEGER PRIMARY KEY REFERENCES person (id) ON DELETE CASCADE,
  given_ms INTEGER NOT NULL, until_ms INTEGER NOT NULL,       -- moments; given is the last time any was
  CHECK (given_ms < until_ms)
);
```

Source of truth: `LimitBook` in `server/worker/limits.ts`; `take` in `crates/bounce-store/src/limits.rs`.

## Future

**Scope: family-data** — in order. These are the direction, and change as each is designed.

1. **Titles on any site**, with the retro player as their first user, and saves kept by site.
2. **Supervised sessions**, started from an adult's phone.
3. **A yearly summary** of what each child played, made while its visits last.
4. **The key to a child's history held by the family**, and not by us ("The family's own key").
5. **Time zones that change over time**, for a family who travels ("Changing the time zone").

Each step starts from an empty store (`AGENTS.md` -> "Compatibility").

### Changing the time zone

- **Must let an adult say where the family was and when**, as a later step: the list then has more rows.

### Titles on any site

A **title** is one thing inside a site that the site names, such as a game or a lesson (`docs/specs/titles.md`). Today only an app's titles are allowed and timed, on one computer. Any site is to name them, and a family is to share them. How the API changes is not designed.

- **Must let an activity or a block name a title inside a place.**
- **Must count a site's time whether or not it names a title**, so that naming one falsely mislabels only the site's own time.
- **Must give the API only to a site an adult has allowed to use it.** Any other page could learn from it that a child may be there.
- **Never tell a site more than whether a title is allowed and how long is left.**
- **Must show a title's name as the site's own words.**
- **Must allow everything, with no limit, in `sdk/bounce.js`.**
- **Must start a new visit when the title changes.** A visit gains a `title_id`.
- **Must keep saves apart by origin and path inside a site.** Grouping never lets one subdomain read another's.
- **Never delete time or saves because a place is no longer allowed.** The time was spent, and the saves return if it is allowed again.

```sql
CREATE TABLE title (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES site (id),
  digest BLOB NOT NULL UNIQUE,                   -- of the site and the site's own ID for it
  key_id INTEGER NOT NULL REFERENCES history_key (id),
  name BLOB NOT NULL                             -- sealed
);
```

### The family's own key

Adults look mostly from a phone's browser, where a key is easily lost: Safari [deletes a site's data](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) after seven days of use without a visit. The goal is that the family's devices hold the key and we cannot read what it seals, likely through a passkey.

- **Must destroy the key when a family deletes its account.**

### Undecided

- **What a tile shows** besides its name. Proposed: the site's own icon.
- **Allowing one channel of YouTube**, whose videos' addresses don't name it. No place can cover it.
- **How an adult leaves a family by themselves, or becomes an admin** after they have joined.
- **Billing**, whose details only an admin changes.
- **How a day off on a school day is treated**, such as a holiday. At first an adult gives more time.
- **A computer with no camera**, for a child with a card. Proposed: the adult's phone scans the computer's screen, and the adult taps who is playing.
- **How adult settings open offline**, when no adult is signed in on a child's computer.
- **A video watched with its sound off**, which has no input and no sound. Proposed: a playing video counts as sound.
- **Whether macOS reports the sound a game makes itself**, with Web Audio, and not through a media element. `scripts/sound-check.swift` measures it. Until then the recorder takes what WebKit says.
