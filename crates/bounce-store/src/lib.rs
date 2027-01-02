//! The local store: this computer, its people, the family it may be in, and
//! the apps and entries behind `window.bounce`, in one SQLite database the
//! shell owns. No Tauri and no webview: the app crate stamps who is calling and
//! carries values to and from pages.

mod blocked;
mod categories;
mod family;
mod history;
mod json;
mod limits;
mod rules;
mod scope;
mod titles;

use std::fmt;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use bounce_rules::Mode;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use unicode_segmentation::UnicodeSegmentation;

pub use categories::{Category, Choice};
pub use family::{FamilyLook, FamilyPerson, Hint, Joined, Membership};
pub use blocked::{BlockedPage, KeptBlocked, Reason, UnsentBlocked};
pub use history::{KeptVisit, UnsentVisit};
pub use limits::{FamilyBedtime, FamilyLimit, TimeAsk};
pub use rules::{Ask, FamilyActivity, FamilyBlock, FamilyRules, Favorite};
pub use scope::{UrlScope, resolve};
pub use titles::{MAX_TITLE_ID_BYTES, MAX_TITLE_NAME_CHARS, Title, check_title_id, normalize_title_name};

/// The longest key, in UTF-8 bytes.
pub const MAX_KEY_BYTES: usize = 256;
/// The largest value: a megabyte of JSON text or of bytes.
pub const MAX_VALUE_BYTES: usize = 1 << 20;
/// What one owner's live entries in one app may add up to, keys and values.
pub const QUOTA_BYTES: usize = 5 << 20;
/// How many values an entry had before its current one are kept.
pub const PRIOR_VERSIONS: usize = 5;
/// The longest nickname, in characters.
pub const MAX_NICKNAME_CHARS: usize = 40;

/// What the webview knows the pilot profile by: the one profile a new
/// install has. Never change it: it names a profile already on disk, and
/// a new value loses every login and save made there.
pub const PILOT_WEBVIEW_ID: [u8; 16] = [0x9b, 0x1d, 0x6a, 0x1e, 0x6c, 0x55, 0x4a, 0x4e, 0x9b, 0x54, 0x6c, 0x0b, 0x4e, 0x8f, 0x1a, 0x01];

/// What a new person's avatar is picked from: emoji from Unicode 9 or
/// older, which Windows 10 and macOS 14 both draw.
pub const AVATARS: [&str; 8] = ["🦊", "🐸", "🐙", "🦉", "🐝", "🐢", "🦄", "🐧"];
/// What a new person's color is picked from.
pub const COLORS: [&str; 8] = ["#e2552d", "#2d7be2", "#2da84f", "#a24bd6", "#e2a52d", "#d6408c", "#1fa8a8", "#7a6a58"];

#[derive(Debug)]
pub enum Error {
    /// Not a string of 1 to `MAX_KEY_BYTES` bytes.
    BadKey,
    /// Not JSON text.
    BadValue,
    /// One value over `MAX_VALUE_BYTES`, or the owner's entries over `QUOTA_BYTES`.
    QuotaExceeded,
    /// Another app already has exactly this URL scope.
    ScopeTaken,
    NoSuchApp,
    NoSuchPerson,
    /// Not exactly one grapheme cluster.
    BadAvatar,
    /// Not `#rrggbb`.
    BadColor,
    /// Empty, or over `MAX_NICKNAME_CHARS`.
    BadNickname,
    /// A title ID, name or daily limit out of bounds.
    BadTitle,
    NoSuchTitle,
    BadLimit,
    /// Kid safe cannot be turned off for a child.
    KidStaysSafe,
    /// In a family, an adult's phone changes this, not a computer.
    OnThePhone,
    /// A store some other version of the app made.
    OtherVersion(i64),
    /// The server's answer is not one this app understands.
    BadAnswer,
    Db(rusqlite::Error),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::BadKey => write!(f, "a key is a string of 1 to {MAX_KEY_BYTES} UTF-8 bytes"),
            Error::BadValue => f.write_str("a value is anything JSON holds, or a Uint8Array"),
            Error::QuotaExceeded => f.write_str("over the storage limit: 1 MB a value, 5 MB in all"),
            Error::ScopeTaken => f.write_str("another app already has this URL scope"),
            Error::NoSuchApp => f.write_str("no such app"),
            Error::NoSuchPerson => f.write_str("no such person"),
            Error::BadAvatar => f.write_str("an avatar is exactly one character"),
            Error::BadColor => f.write_str("a color is #rrggbb"),
            Error::BadNickname => write!(f, "a nickname is 1 to {MAX_NICKNAME_CHARS} characters"),
            Error::BadTitle => write!(f, "a title ID is 1 to {MAX_TITLE_ID_BYTES} bytes and a name 1 to {MAX_TITLE_NAME_CHARS} characters"),
            Error::NoSuchTitle => f.write_str("no such title"),
            Error::BadLimit => f.write_str("a daily limit cannot be negative"),
            Error::KidStaysSafe => f.write_str("kid safe stays on for a child"),
            Error::OnThePhone => f.write_str("an adult changes this on their phone, at bouncehou.se"),
            Error::OtherVersion(version) => write!(f, "another version of Bounce House made this store (version {version})"),
            Error::BadAnswer => f.write_str("the server's answer made no sense"),
            Error::Db(e) => write!(f, "the store failed: {e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Error::Db(e)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// A stored value. It comes back as the kind it went in as.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Value {
    /// JSON text, exactly as it was stored.
    Json(String),
    Bytes(Vec<u8>),
}

impl Value {
    fn kind(&self) -> i64 {
        match self {
            Value::Json(_) => 0,
            Value::Bytes(_) => 1,
        }
    }

    fn bytes(&self) -> &[u8] {
        match self {
            Value::Json(text) => text.as_bytes(),
            Value::Bytes(bytes) => bytes,
        }
    }

    fn from_row(kind: i64, bytes: Vec<u8>) -> Value {
        match kind {
            0 => Value::Json(String::from_utf8_lossy(&bytes).into_owned()),
            _ => Value::Bytes(bytes),
        }
    }
}

/// Whose entries: one person's (`bounce.storage`) or everyone's on this computer (`bounce.shared`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Person(i64),
    Shared,
}

impl Owner {
    /// What `entry.person_id` holds, with 0 for the NULL of a shared entry.
    fn column(self) -> i64 {
        match self {
            Owner::Person(id) => id,
            Owner::Shared => 0,
        }
    }
}

/// One owner's entries in one app.
#[derive(Clone, Copy, Debug)]
pub struct Slot {
    pub app: i64,
    pub owner: Owner,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Person {
    /// This computer's number for it.
    pub id: i64,
    /// The family's number for it, once this computer has joined one.
    pub family_id: Option<i64>,
    /// What `player_id` is made from: the same on every computer of the family.
    pub player_key: [u8; 16],
    /// What the webview knows their profile on this computer by.
    pub webview_id: [u8; 16],
    pub nickname: String,
    pub color: String,
    pub avatar: String,
    pub is_child: bool,
    /// What a page no rule names does for a child of a family. `None`: not one.
    pub mode: Option<Mode>,
    /// Whether kid safe is on for it: always, for a child.
    pub kid_safe: bool,
    /// What a child's card holds. `None`: they click their name.
    pub card_code: Option<[u8; 16]>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct App {
    pub id: i64,
    pub player_key: [u8; 16],
    pub title: String,
    pub scope: UrlScope,
}

/// What to change of a person; `None` leaves that part as it is.
#[derive(Clone, Copy, Debug, Default)]
pub struct PersonEdit<'a> {
    pub nickname: Option<&'a str>,
    pub color: Option<&'a str>,
    pub avatar: Option<&'a str>,
}

/// A nickname as it is stored: trimmed, 1 to `MAX_NICKNAME_CHARS` characters.
pub fn normalize_nickname(nickname: &str) -> Result<&str> {
    let nickname = nickname.trim();
    if nickname.is_empty() || nickname.chars().count() > MAX_NICKNAME_CHARS { Err(Error::BadNickname) } else { Ok(nickname) }
}

/// The first of `choices` nobody has yet, or once all are taken, the
/// one that comes round next.
fn pick_default(choices: &[&'static str], taken: &[&str]) -> &'static str {
    choices.iter().copied().find(|choice| !taken.contains(choice)).unwrap_or(choices[taken.len() % choices.len()])
}

/// A key is a string of 1 to `MAX_KEY_BYTES` UTF-8 bytes.
pub fn check_key(key: &str) -> Result<()> {
    if key.is_empty() || key.len() > MAX_KEY_BYTES { Err(Error::BadKey) } else { Ok(()) }
}

/// A value is JSON text or bytes, of at most `MAX_VALUE_BYTES`.
pub fn check_value(value: &Value) -> Result<()> {
    if value.bytes().len() > MAX_VALUE_BYTES {
        return Err(Error::QuotaExceeded);
    }
    match value {
        Value::Json(text) if !json::is_json(text) => Err(Error::BadValue),
        _ => Ok(()),
    }
}

/// An avatar is exactly one extended grapheme cluster, whatever it is and
/// whether or not this system can draw it.
pub fn check_avatar(avatar: &str) -> Result<()> {
    if avatar.graphemes(true).count() == 1 { Ok(()) } else { Err(Error::BadAvatar) }
}

/// A color as the lowercase `#rrggbb` it is stored as.
pub fn normalize_color(color: &str) -> Result<String> {
    let hex = color.strip_prefix('#').ok_or(Error::BadColor)?;
    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(format!("#{}", hex.to_ascii_lowercase()))
    } else {
        Err(Error::BadColor)
    }
}

/// The ID an app knows a person by: stable for that person in that app, and
/// unrelated in every other app.
pub fn player_id(person: &[u8; 16], app: &[u8; 16]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"bounce.player.v2");
    hash.update(person);
    hash.update(app);
    hash.finalize()[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// 16 random bytes.
pub fn random_key() -> [u8; 16] {
    *uuid::Uuid::new_v4().as_bytes()
}

/// A `#rrggbb` color as the store and the server keep it: `0xRRGGBB`.
pub fn color_number(color: &str) -> Result<i64> {
    let color = normalize_color(color)?;
    i64::from_str_radix(&color[1..], 16).map_err(|_| Error::BadColor)
}

pub fn color_text(color: i64) -> String {
    format!("#{:06x}", color & 0xff_ffff)
}

/// A new random ID: a version 4 UUID.
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

const SCHEMA: &str = "
CREATE TABLE this_device (
  id INTEGER PRIMARY KEY CHECK (id = 1),  -- one row
  family_id INTEGER, device_id INTEGER,   -- the server's; NULL until an adult joins it
  name TEXT NOT NULL, split TEXT,
  default_category INTEGER NOT NULL DEFAULT 1 CHECK (default_category IN (1, 2)),
  joining TEXT,                           -- what an adult chose, until the server has answered
  clock_ahead_ms INTEGER NOT NULL DEFAULT 0,  -- the server's clock past this computer's, when last heard
  rules_version INTEGER NOT NULL DEFAULT 0,   -- the server's, of the activities and blocks here
  elsewhere_ms INTEGER NOT NULL DEFAULT 0,    -- a moment of the day that `elsewhere` is of
  CHECK ((family_id IS NULL) = (device_id IS NULL))
);
CREATE TABLE person (                     -- the same person on every computer of a family
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family_person_id INTEGER UNIQUE,        -- the family's number for them; NULL until joined
  player_key BLOB NOT NULL UNIQUE,
  is_child INTEGER NOT NULL CHECK (is_child IN (0, 1)),
  mode INTEGER CHECK (mode IN (1, 2)),    -- a child's: 1 for Playroom, 2 for Adventure
  kid_safe INTEGER NOT NULL DEFAULT 1 CHECK (kid_safe IN (0, 1)),
  nickname TEXT NOT NULL,
  card_code BLOB UNIQUE,
  avatar TEXT NOT NULL, color INTEGER NOT NULL,
  last_changed_ms INTEGER NOT NULL,       -- the avatar and color
  CHECK (is_child = (mode IS NOT NULL)),
  CHECK (is_child = 0 OR kid_safe = 1),
  CHECK (is_child = 1 OR card_code IS NULL)
);
CREATE TABLE profile (                    -- one person's cookies and sign-ins on this computer
  id INTEGER PRIMARY KEY,
  person_id INTEGER UNIQUE REFERENCES person (id) ON DELETE SET NULL,  -- NULL: to erase
  webview_id BLOB NOT NULL UNIQUE         -- the 16 bytes the webview knows it by
);
CREATE TABLE pane (
  id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 4),
  person_id INTEGER REFERENCES person (id) ON DELETE SET NULL  -- NULL: Who's playing?
);
CREATE TABLE site_tally (                 -- only until joined, to tell people apart
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  domain TEXT NOT NULL, ms INTEGER NOT NULL,
  last_ms INTEGER NOT NULL,
  UNIQUE (person_id, domain)
);
CREATE TABLE app (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_key BLOB NOT NULL UNIQUE,        -- 16 random bytes, for player.id
  title TEXT NOT NULL, origin TEXT NOT NULL, path TEXT NOT NULL,
  category INTEGER CHECK (category IN (1, 2)),  -- NULL: the default
  UNIQUE (origin, path)
);
CREATE TABLE entry (
  id INTEGER PRIMARY KEY,
  app_id INTEGER NOT NULL REFERENCES app (id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE,  -- NULL: shared
  key TEXT NOT NULL,
  kind INTEGER, value BLOB,               -- both NULL: deleted
  modified_ms INTEGER NOT NULL,
  device_id INTEGER,                      -- NULL: this computer, before it joined
  CHECK ((kind IS NULL) = (value IS NULL))
);
CREATE UNIQUE INDEX entry_key ON entry (app_id, ifnull(person_id, 0), key);
CREATE INDEX entry_person ON entry (person_id);  -- for removing a person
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
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  title_id INTEGER NOT NULL REFERENCES title (id) ON DELETE CASCADE,
  day INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (person_id, title_id, day)
) WITHOUT ROWID;
CREATE INDEX title_day_title ON title_day (title_id);  -- for removing a title
CREATE TABLE category_day (               -- kept when what was played is removed: the time was spent
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  category INTEGER NOT NULL CHECK (category IN (1, 2)),
  day INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (person_id, category, day)
) WITHOUT ROWID;
CREATE TABLE category_limit (
  category INTEGER PRIMARY KEY CHECK (category IN (1, 2)),
  daily_limit_ms INTEGER NOT NULL
);
CREATE TABLE time_zone (                  -- where the family was, from each moment until the next
  from_ms INTEGER PRIMARY KEY,            -- the first is 0
  name TEXT NOT NULL
);
CREATE TABLE site (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE
);
CREATE TABLE page (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES site (id),
  url TEXT, title TEXT                    -- a NULL url is the site's sign-in pages
);
CREATE UNIQUE INDEX page_once ON page (site_id, person_id, ifnull(url, ''));
CREATE INDEX page_person ON page (person_id);  -- for removing a person
CREATE TABLE visit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,   -- never used twice: the server knows a visit by it
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  started_ms INTEGER NOT NULL,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,  -- NULL: none covers it
  last_ms INTEGER NOT NULL, active_ms INTEGER NOT NULL, unshared_ms INTEGER NOT NULL,
  candy_ms INTEGER NOT NULL,              -- 0 for veggies
  activity_ms INTEGER NOT NULL,           -- 0 in no activity
  sent_ms INTEGER NOT NULL DEFAULT 0,     -- the active_ms the server has
  CHECK (unshared_ms BETWEEN 0 AND active_ms),
  CHECK (candy_ms BETWEEN 0 AND active_ms),
  CHECK (activity_ms BETWEEN 0 AND active_ms),
  CHECK (active_ms <= last_ms - started_ms)
);
CREATE INDEX visit_time ON visit (person_id, started_ms);
CREATE INDEX visit_page ON visit (page_id);
CREATE INDEX visit_activity ON visit (activity_id);
CREATE INDEX visit_unsent ON visit (id) WHERE active_ms > sent_ms;
CREATE TABLE activity (
  id INTEGER PRIMARY KEY,                 -- the family's number for it
  name TEXT NOT NULL, start_url TEXT NOT NULL,
  is_candy INTEGER NOT NULL CHECK (is_candy IN (0, 1))
);
CREATE TABLE activity_place (
  activity_id INTEGER NOT NULL REFERENCES activity (id) ON DELETE CASCADE,
  place TEXT NOT NULL,
  PRIMARY KEY (activity_id, place)
) WITHOUT ROWID;
CREATE TABLE activity_for (
  activity_id INTEGER NOT NULL REFERENCES activity (id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE  -- NULL: every child
);
CREATE UNIQUE INDEX activity_for_once ON activity_for (activity_id, ifnull(person_id, 0));
CREATE INDEX activity_for_person ON activity_for (person_id);
CREATE TABLE block (
  id INTEGER PRIMARY KEY,                 -- the family's number for it
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE,  -- NULL: every child
  place TEXT NOT NULL, message TEXT,
  said_by TEXT                            -- what the adult who blocked it is called
);
CREATE INDEX block_person ON block (person_id);
CREATE TABLE favorite (
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  PRIMARY KEY (person_id, page_id)
) WITHOUT ROWID;
CREATE INDEX favorite_page ON favorite (page_id);
CREATE TABLE blocked (
  id INTEGER PRIMARY KEY AUTOINCREMENT,   -- never used twice: the server knows it by this
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  blocked_ms INTEGER NOT NULL,            -- the first time
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activity (id) ON DELETE SET NULL,  -- NULL: in none
  reason INTEGER NOT NULL CHECK (reason IN (1, 2, 3)),  -- no rule names it, a block, kid safe
  block_id INTEGER REFERENCES block (id) ON DELETE SET NULL,  -- the one that won
  times INTEGER NOT NULL CHECK (times > 0),
  sent_times INTEGER NOT NULL DEFAULT 0   -- the times the server has
);
CREATE INDEX blocked_time ON blocked (person_id, blocked_ms);
CREATE INDEX blocked_page ON blocked (page_id);
CREATE INDEX blocked_activity ON blocked (activity_id);
CREATE INDEX blocked_block ON blocked (block_id);
CREATE INDEX blocked_unsent ON blocked (id) WHERE times > sent_times;
CREATE TABLE ask (
  id INTEGER PRIMARY KEY,                 -- the family's number for it
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  page_id INTEGER NOT NULL REFERENCES page (id) ON DELETE CASCADE,
  asked_ms INTEGER NOT NULL,
  is_allowed INTEGER CHECK (is_allowed IN (0, 1)),  -- NULL: waiting
  message TEXT,
  said_by TEXT                            -- what the adult who answered is called
);
CREATE INDEX ask_person ON ask (person_id);
CREATE INDEX ask_page ON ask (page_id);
CREATE TABLE time_limit (
  id INTEGER PRIMARY KEY,
  person_id INTEGER REFERENCES person (id) ON DELETE CASCADE,  -- NULL: every child
  kind INTEGER NOT NULL CHECK (kind IN (1, 2, 3)),  -- the day, candy, an activity
  activity_id INTEGER REFERENCES activity (id) ON DELETE CASCADE,
  school_ms INTEGER CHECK (school_ms >= 0),  -- NULL: no limit
  weekend_ms INTEGER CHECK (weekend_ms >= 0),
  CHECK ((kind = 3) = (activity_id IS NOT NULL))
);
CREATE UNIQUE INDEX time_limit_once ON time_limit (kind, ifnull(activity_id, 0), ifnull(person_id, 0));
CREATE INDEX time_limit_person ON time_limit (person_id);
CREATE INDEX time_limit_activity ON time_limit (activity_id);
CREATE TABLE bedtime (                    -- minutes after noon, until the next noon; both NULL: none
  id INTEGER PRIMARY KEY,
  person_id INTEGER UNIQUE REFERENCES person (id) ON DELETE CASCADE,  -- NULL: every child
  school_from INTEGER, school_until INTEGER,
  weekend_from INTEGER, weekend_until INTEGER,
  CHECK ((school_from IS NULL) = (school_until IS NULL)),
  CHECK ((weekend_from IS NULL) = (weekend_until IS NULL)),
  CHECK (school_from IS NULL OR (0 <= school_from AND school_from < school_until AND school_until <= 1440)),
  CHECK (weekend_from IS NULL OR (0 <= weekend_from AND weekend_from < weekend_until AND weekend_until <= 1440))
);
CREATE UNIQUE INDEX bedtime_shared ON bedtime (1) WHERE person_id IS NULL;
CREATE TABLE week (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  weekend INTEGER NOT NULL CHECK (weekend BETWEEN 0 AND 127)  -- 1 for Sunday, 2 for Monday, to 64
);
CREATE TABLE extra_time (
  person_id INTEGER PRIMARY KEY REFERENCES person (id) ON DELETE CASCADE,
  given_ms INTEGER NOT NULL, until_ms INTEGER NOT NULL,
  CHECK (given_ms < until_ms)
);
CREATE TABLE time_ask (                   -- a child's last ask for more time that day
  person_id INTEGER PRIMARY KEY REFERENCES person (id) ON DELETE CASCADE,
  asked_ms INTEGER NOT NULL,
  is_allowed INTEGER CHECK (is_allowed IN (0, 1)),  -- NULL: waiting
  message TEXT,
  said_by TEXT                            -- what the adult who answered is called
);
CREATE TABLE elsewhere (                  -- what the family's other computers counted in one day
  person_id INTEGER NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  kind INTEGER NOT NULL CHECK (kind IN (1, 2, 3)),  -- as of a time_limit
  activity_id INTEGER,                    -- the family's, which may not be here yet
  ms INTEGER NOT NULL
);
CREATE INDEX elsewhere_person ON elsewhere (person_id);
";
/// What `user_version` says of a store with these tables. Until 1.0 a store
/// of any other version is not opened, and none is migrated.
const VERSION: i64 = 8;
/// How many panes there are, numbered from 1 in the store.
const PANES: i64 = 4;

pub struct Store {
    conn: Connection,
    /// What the system calls this computer, for when it leaves a family.
    system_name: String,
}

impl Store {
    /// Opens the database at `path`, making it, with the pilot profile in
    /// every pane, the first time.
    pub fn open(path: &Path, device_name: &str) -> Result<Store> {
        Store::init(Connection::open(path)?, device_name)
    }

    pub fn open_in_memory() -> Result<Store> {
        Store::init(Connection::open_in_memory()?, "test device")
    }

    fn init(mut conn: Connection, device_name: &str) -> Result<Store> {
        // A `set` answers only once its value would survive a power cut.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version == 0 {
            let tx = conn.transaction()?;
            tx.execute_batch(SCHEMA)?;
            tx.execute("INSERT INTO this_device (id, name) VALUES (1, ?1)", [device_name])?;
            let pilot = insert_person(&tx, PILOT_WEBVIEW_ID)?;
            for pane in 1..=PANES {
                tx.execute("INSERT INTO pane (id, person_id) VALUES (?1, ?2)", [pane, pilot])?;
            }
            tx.pragma_update(None, "user_version", VERSION)?;
            tx.commit()?;
        } else if version != VERSION {
            return Err(Error::OtherVersion(version));
        }
        // In a family it is called what an adult's phone calls it.
        conn.execute("UPDATE this_device SET name = ?1 WHERE family_id IS NULL AND joining IS NULL", [device_name])?;
        Ok(Store { conn, system_name: device_name.to_owned() })
    }

    /// A new person, with a profile of their own. In a family only the
    /// server makes one.
    pub fn add_person(&mut self) -> Result<Person> {
        if self.membership()?.is_some() {
            return Err(Error::OnThePhone);
        }
        let tx = self.conn.transaction()?;
        let id = insert_person(&tx, random_key())?;
        tx.commit()?;
        self.person(id)
    }

    /// Everyone, oldest first.
    pub fn people(&self) -> Result<Vec<Person>> {
        people(&self.conn)
    }

    pub fn person(&self, id: i64) -> Result<Person> {
        self.people()?.into_iter().find(|p| p.id == id).ok_or(Error::NoSuchPerson)
    }

    /// Turns kid safe on or off for a person. A child's stays on, and in a
    /// family an adult's phone decides.
    pub fn set_kid_safe(&mut self, person: i64, on: bool) -> Result<()> {
        let person = self.person(person)?;
        if !on && person.is_child {
            return Err(Error::KidStaysSafe);
        }
        if person.family_id.is_some() {
            return Err(Error::OnThePhone);
        }
        self.conn.execute("UPDATE person SET kid_safe = ?2 WHERE id = ?1", params![person.id, on])?;
        Ok(())
    }

    /// Who is in a pane, numbered from 1. `None`: "Who's playing?".
    pub fn pane_person(&self, pane: i64) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT person_id FROM pane WHERE id = ?1", [pane], |r| r.get(0))?)
    }

    /// Puts someone in a pane, or puts it on "Who's playing?", for this run and the
    /// ones after it.
    pub fn set_pane_person(&mut self, pane: i64, person: Option<i64>) -> Result<()> {
        if let Some(person) = person {
            self.person(person)?;
        }
        self.conn.execute("UPDATE pane SET person_id = ?2 WHERE id = ?1", params![pane, person])?;
        Ok(())
    }

    /// How this device's window was last split, if anyone picked.
    pub fn split(&self) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT split FROM this_device", [], |r| r.get(0))?)
    }

    /// Splits this device's window, for this run and the ones after it.
    pub fn set_split(&mut self, split: &str) -> Result<()> {
        self.conn.execute("UPDATE this_device SET split = ?1", [split])?;
        Ok(())
    }

    /// Changes a person's nickname, color or avatar, or changes nothing. In a
    /// family an adult's phone changes the nickname. It is `now_ms`, by the
    /// family's clock.
    pub fn edit_person(&mut self, id: i64, edit: PersonEdit<'_>, now_ms: i64) -> Result<()> {
        let nickname = edit.nickname.map(normalize_nickname).transpose()?;
        let color = edit.color.map(color_number).transpose()?;
        if let Some(avatar) = edit.avatar {
            check_avatar(avatar)?;
        }
        if nickname.is_some() && self.person(id)?.family_id.is_some() {
            return Err(Error::OnThePhone);
        }
        let look = color.is_some() || edit.avatar.is_some();
        // Always later than the last change, though the clock went back.
        let changed = self.conn.execute(
            "UPDATE person SET nickname = COALESCE(?2, nickname), color = COALESCE(?3, color), avatar = COALESCE(?4, avatar),
               last_changed_ms = iif(?5, max(?6, last_changed_ms + 1), last_changed_ms) WHERE id = ?1",
            params![id, nickname, color, edit.avatar, look, now_ms],
        )?;
        if changed == 0 { Err(Error::NoSuchPerson) } else { Ok(()) }
    }

    pub fn apps(&self) -> Result<Vec<App>> {
        let mut query = self.conn.prepare("SELECT id, player_key, title, origin, path FROM app ORDER BY origin, path")?;
        let rows = query.query_map([], |r| {
            Ok(App { id: r.get(0)?, player_key: r.get(1)?, title: r.get(2)?, scope: UrlScope { origin: r.get(3)?, path: r.get(4)? } })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Adds an app. No two apps have the same scope; one may nest in another.
    pub fn add_app(&mut self, title: &str, scope: UrlScope) -> Result<App> {
        let taken: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM app WHERE origin = ?1 AND path = ?2)",
            [&scope.origin, &scope.path],
            |r| r.get(0),
        )?;
        if taken {
            return Err(Error::ScopeTaken);
        }
        let player_key = random_key();
        self.conn.execute(
            "INSERT INTO app (player_key, title, origin, path) VALUES (?1, ?2, ?3, ?4)",
            params![player_key, title, scope.origin, scope.path],
        )?;
        Ok(App { id: self.conn.last_insert_rowid(), player_key, title: title.into(), scope })
    }

    /// Removes an app and every entry it had: values, deletions and prior versions.
    pub fn remove_app(&mut self, id: i64) -> Result<()> {
        if self.conn.execute("DELETE FROM app WHERE id = ?1", [id])? == 0 { Err(Error::NoSuchApp) } else { Ok(()) }
    }

    pub fn get(&self, slot: Slot, key: &str) -> Result<Option<Value>> {
        check_key(key)?;
        let row = self
            .conn
            .query_row(
                "SELECT kind, value FROM entry WHERE app_id = ?1 AND ifnull(person_id, 0) = ?2 AND key = ?3 AND kind IS NOT NULL",
                params![slot.app, slot.owner.column(), key],
                |r| Ok(Value::from_row(r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row)
    }

    /// Stores a value, durably, or changes nothing: the key and value must be
    /// valid and the owner's entries in this app must still fit the quota.
    pub fn set(&mut self, slot: Slot, key: &str, value: &Value) -> Result<()> {
        check_key(key)?;
        check_value(value)?;
        let size = (key.len() + value.bytes().len()) as i64;
        let others: i64 = self.conn.query_row(
            "SELECT COALESCE(SUM(octet_length(key) + octet_length(value)), 0) FROM entry
             WHERE app_id = ?1 AND ifnull(person_id, 0) = ?2 AND kind IS NOT NULL AND key <> ?3",
            params![slot.app, slot.owner.column(), key],
            |r| r.get(0),
        )?;
        if others + size > QUOTA_BYTES as i64 {
            return Err(Error::QuotaExceeded);
        }
        self.write(slot, key, Some(value)).map(|_| ())
    }

    /// Deletes a key, leaving a deletion in its place. True if it had a value.
    pub fn delete(&mut self, slot: Slot, key: &str) -> Result<bool> {
        check_key(key)?;
        self.write(slot, key, None)
    }

    /// Writes a value or a deletion over whatever the entry held, keeping what
    /// it replaced as a prior version. True if the entry held a value.
    fn write(&mut self, slot: Slot, key: &str, value: Option<&Value>) -> Result<bool> {
        let tx = self.conn.transaction()?;
        let exists = |query: &str, id: i64| tx.query_row(query, [id], |r| r.get::<_, bool>(0));
        if !exists("SELECT EXISTS (SELECT 1 FROM app WHERE id = ?1)", slot.app)? {
            return Err(Error::NoSuchApp);
        }
        // A page's last write may arrive after its person was removed.
        if let Owner::Person(id) = slot.owner
            && !exists("SELECT EXISTS (SELECT 1 FROM person WHERE id = ?1)", id)?
        {
            return Err(Error::NoSuchPerson);
        }
        let old: Option<(i64, bool)> = tx
            .query_row(
                "SELECT id, kind IS NOT NULL FROM entry WHERE app_id = ?1 AND ifnull(person_id, 0) = ?2 AND key = ?3",
                params![slot.app, slot.owner.column(), key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let had_value = matches!(old, Some((_, true)));
        if value.is_none() && !had_value {
            return Ok(false);
        }
        let (kind, bytes) = (value.map(Value::kind), value.map(Value::bytes));
        match old {
            Some((id, _)) => {
                if had_value {
                    tx.execute(
                        "INSERT INTO prior (entry_id, kind, value, modified_ms, device_id)
                         SELECT id, kind, value, modified_ms, device_id FROM entry WHERE id = ?1",
                        [id],
                    )?;
                    tx.execute(
                        "DELETE FROM prior WHERE entry_id = ?1 AND id NOT IN
                         (SELECT id FROM prior WHERE entry_id = ?1 ORDER BY id DESC LIMIT ?2)",
                        params![id, PRIOR_VERSIONS as i64],
                    )?;
                }
                tx.execute(
                    "UPDATE entry SET kind = ?2, value = ?3, modified_ms = ?4, device_id = (SELECT device_id FROM this_device) WHERE id = ?1",
                    params![id, kind, bytes, now_ms()],
                )?;
            }
            None => {
                tx.execute(
                    "INSERT INTO entry (app_id, person_id, key, kind, value, modified_ms, device_id)
                     VALUES (?1, nullif(?2, 0), ?3, ?4, ?5, ?6, (SELECT device_id FROM this_device))",
                    params![slot.app, slot.owner.column(), key, kind, bytes, now_ms()],
                )?;
            }
        }
        tx.commit()?;
        Ok(had_value)
    }

    /// The keys that have a value, in code point order, optionally only those
    /// starting with `prefix`.
    pub fn keys(&self, slot: Slot, prefix: Option<&str>) -> Result<Vec<String>> {
        let mut query = self
            .conn
            .prepare("SELECT key FROM entry WHERE app_id = ?1 AND ifnull(person_id, 0) = ?2 AND kind IS NOT NULL ORDER BY key")?;
        let rows = query.query_map(params![slot.app, slot.owner.column()], |r| r.get::<_, String>(0))?;
        let mut keys = Vec::new();
        for key in rows {
            let key = key?;
            if prefix.is_none_or(|p| key.starts_with(p)) {
                keys.push(key);
            }
        }
        Ok(keys)
    }

    /// The values an entry had before its current one, newest first. Nothing
    /// shows these to an app.
    pub fn prior_versions(&self, slot: Slot, key: &str) -> Result<Vec<Value>> {
        let mut query = self.conn.prepare(
            "SELECT p.kind, p.value FROM prior p JOIN entry e ON e.id = p.entry_id
             WHERE e.app_id = ?1 AND ifnull(e.person_id, 0) = ?2 AND e.key = ?3 ORDER BY p.id DESC",
        )?;
        let rows = query.query_map(params![slot.app, slot.owner.column(), key], |r| Ok(Value::from_row(r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

fn people(conn: &Connection) -> Result<Vec<Person>> {
    let mut query = conn.prepare(
        "SELECT p.id, p.family_person_id, p.player_key, b.webview_id, p.nickname, p.color, p.avatar, p.is_child, p.kid_safe, p.card_code, p.mode
         FROM person p JOIN profile b ON b.person_id = p.id ORDER BY p.id",
    )?;
    let rows = query.query_map([], |r| {
        Ok(Person {
            id: r.get(0)?,
            family_id: r.get(1)?,
            player_key: r.get(2)?,
            webview_id: r.get(3)?,
            nickname: r.get(4)?,
            color: color_text(r.get(5)?),
            avatar: r.get(6)?,
            is_child: r.get(7)?,
            kid_safe: r.get(8)?,
            card_code: r.get(9)?,
            mode: r.get::<_, Option<i64>>(10)?.and_then(Mode::from_number),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Adds a person, with a profile, whose nickname, color and avatar differ
/// from those the people already here have, where there are any left to pick. Its number.
fn insert_person(conn: &Connection, webview_id: [u8; 16]) -> Result<i64> {
    let existing = people(conn)?;
    let taken = |part: fn(&Person) -> &str| existing.iter().map(part).collect::<Vec<_>>();
    let color = pick_default(&COLORS, &taken(|p| &p.color));
    let avatar = pick_default(&AVATARS, &taken(|p| &p.avatar));
    let nicknames = taken(|p| &p.nickname);
    let nickname = (existing.len() + 1..).map(|n| format!("Player {n}")).find(|name| !nicknames.contains(&name.as_str()));
    let nickname = nickname.expect("an unbounded range of names");
    conn.execute(
        "INSERT INTO person (player_key, is_child, nickname, color, avatar, last_changed_ms) VALUES (?1, 0, ?2, ?3, ?4, ?5)",
        params![random_key(), nickname, color_number(color)?, avatar, now_ms()],
    )?;
    let id = conn.last_insert_rowid();
    conn.execute("INSERT INTO profile (person_id, webview_id) VALUES (?1, ?2)", params![id, webview_id])?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Value {
        Value::Json(text.into())
    }

    /// A store with one app and two people: the first and one added.
    fn store() -> (Store, App, Person, Person) {
        let mut store = Store::open_in_memory().unwrap();
        let app = store.add_app("Game", UrlScope::of_page("https://game.example/play/index.html").unwrap()).unwrap();
        let a = pilot(&store);
        let b = store.add_person().unwrap();
        (store, app, a, b)
    }

    fn pilot(store: &Store) -> Person {
        store.people().unwrap().remove(0)
    }

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bounce-store-test-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_new_store_has_the_pilot_person_and_every_pane_on_it() {
        let store = Store::open_in_memory().unwrap();
        let pilot = pilot(&store);
        assert_eq!(store.people().unwrap(), vec![pilot.clone()]);
        assert_eq!(pilot.webview_id, PILOT_WEBVIEW_ID);
        assert_eq!((pilot.nickname.as_str(), pilot.color.as_str(), pilot.avatar.as_str()), ("Player 1", COLORS[0], AVATARS[0]));
        assert!(!pilot.is_child && pilot.kid_safe && pilot.family_id.is_none());
        for pane in 1..=PANES {
            assert_eq!(store.pane_person(pane).unwrap(), Some(pilot.id));
        }
    }

    #[test]
    fn an_added_person_has_its_own_ids_and_a_look_no_other_has() {
        let (mut store, _, a, b) = store();
        assert_ne!(a.id, b.id);
        assert_ne!(a.webview_id, b.webview_id);
        assert_ne!(a.player_key, b.player_key);
        assert_eq!((b.nickname.as_str(), b.color.as_str(), b.avatar.as_str()), ("Player 2", COLORS[1], AVATARS[1]));
        // A look someone already chose is skipped, and so is a name.
        store.edit_person(a.id, PersonEdit { nickname: Some("Player 3"), color: Some(COLORS[2]), avatar: Some(AVATARS[3]) }, now_ms()).unwrap();
        let c = store.add_person().unwrap();
        assert_eq!((c.nickname.as_str(), c.color.as_str(), c.avatar.as_str()), ("Player 4", COLORS[0], AVATARS[0]));
        assert_eq!(store.people().unwrap().iter().map(|p| p.id).collect::<Vec<_>>(), [a.id, b.id, c.id]);
        // Past the built-in looks they come round again; every one is valid.
        for _ in 0..AVATARS.len() {
            let person = store.add_person().unwrap();
            assert!(check_avatar(&person.avatar).is_ok() && normalize_color(&person.color).is_ok());
        }
    }

    #[test]
    fn the_built_in_looks_are_distinct_and_valid() {
        for (i, avatar) in AVATARS.iter().enumerate() {
            assert!(check_avatar(avatar).is_ok());
            assert!(!AVATARS[..i].contains(avatar));
            // One code point of Unicode 9 or older, with no variation selector.
            let code = avatar.chars().next().unwrap() as u32;
            assert!(avatar.chars().count() == 1 && code <= 0x1F991, "{avatar}");
        }
        for (i, color) in COLORS.iter().enumerate() {
            assert_eq!(normalize_color(color).unwrap(), *color);
            assert!(!COLORS[..i].contains(color));
        }
    }

    #[test]
    fn a_pane_stays_on_the_person_it_was_put_on() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        let (a, b) = {
            let mut store = Store::open(&path, "Den PC").unwrap();
            let (a, b) = (pilot(&store), store.add_person().unwrap());
            store.set_pane_person(2, Some(b.id)).unwrap();
            assert!(matches!(store.set_pane_person(1, Some(99)), Err(Error::NoSuchPerson)));
            // One person may be in several panes.
            store.set_pane_person(1, Some(b.id)).unwrap();
            store.set_pane_person(1, Some(a.id)).unwrap();
            store.set_pane_person(3, None).unwrap();
            (a, b)
        };
        let store = Store::open(&path, "Den PC").unwrap();
        assert_eq!(store.pane_person(1).unwrap(), Some(a.id));
        assert_eq!(store.pane_person(2).unwrap(), Some(b.id));
        assert_eq!(store.pane_person(3).unwrap(), None);
        assert_eq!(store.people().unwrap(), vec![a, b]);
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_person_changes_nickname_color_and_avatar() {
        let (mut store, _, a, b) = store();
        store.edit_person(a.id, PersonEdit { color: Some("#00FF7f"), ..Default::default() }, now_ms()).unwrap();
        store.edit_person(a.id, PersonEdit { avatar: Some("👩🏽‍🚀"), ..Default::default() }, now_ms()).unwrap();
        store.edit_person(a.id, PersonEdit { nickname: Some("  Sam  "), ..Default::default() }, now_ms()).unwrap();
        let now = &store.people().unwrap()[0];
        assert_eq!((now.nickname.as_str(), now.color.as_str(), now.avatar.as_str()), ("Sam", "#00ff7f", "👩🏽‍🚀"));
        assert_eq!(now.webview_id, a.webview_id);
        assert_eq!(store.people().unwrap()[1], b);
        let edit = |store: &mut Store, edit| store.edit_person(a.id, edit, now_ms());
        assert!(matches!(edit(&mut store, PersonEdit { color: Some("red"), ..Default::default() }), Err(Error::BadColor)));
        assert!(matches!(edit(&mut store, PersonEdit { avatar: Some("ab"), ..Default::default() }), Err(Error::BadAvatar)));
        assert!(matches!(edit(&mut store, PersonEdit { nickname: Some("  "), ..Default::default() }), Err(Error::BadNickname)));
        let long = "x".repeat(MAX_NICKNAME_CHARS + 1);
        // A bad part changes nothing, the good parts beside it included.
        assert!(matches!(edit(&mut store, PersonEdit { nickname: Some(&long), avatar: Some("a"), ..Default::default() }), Err(Error::BadNickname)));
        assert_eq!(store.people().unwrap()[0].avatar, "👩🏽‍🚀");
        assert!(matches!(store.edit_person(99, PersonEdit { avatar: Some("a"), ..Default::default() }, 1), Err(Error::NoSuchPerson)));
    }

    #[test]
    fn an_avatar_is_one_grapheme_cluster() {
        // A letter, a letter with combining marks, a flag, a family joined by
        // ZWJ, a skin-toned emoji, and a code point no font has yet.
        for ok in ["a", "é", "e\u{301}\u{323}", "🇯🇵", "👨‍👩‍👧‍👦", "👍🏿", "\u{10FFFD}", "\u{E000}"] {
            assert!(check_avatar(ok).is_ok(), "{ok:?}");
        }
        for bad in ["", "ab", "🦊🦊", "a🦊", "🇯🇵🇫🇷"] {
            assert!(check_avatar(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn player_ids_differ_by_app_and_by_person() {
        let (person, app, other) = (random_key(), random_key(), random_key());
        let id = player_id(&person, &app);
        assert_eq!(id, player_id(&person, &app));
        assert_eq!(id.len(), 32);
        assert_ne!(id, player_id(&person, &other));
        assert_ne!(id, player_id(&other, &app));
        assert_ne!(id, player_id(&app, &person));
    }

    #[test]
    fn values_come_back_as_the_kind_they_went_in() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        assert_eq!(store.get(slot, "progress").unwrap(), None);
        store.set(slot, "progress", &json(r#"{"level":4}"#)).unwrap();
        store.set(slot, "save", &Value::Bytes(vec![0, 255, 7])).unwrap();
        assert_eq!(store.get(slot, "progress").unwrap(), Some(json(r#"{"level":4}"#)));
        assert_eq!(store.get(slot, "save").unwrap(), Some(Value::Bytes(vec![0, 255, 7])));
        store.set(slot, "save", &json("null")).unwrap();
        assert_eq!(store.get(slot, "save").unwrap(), Some(json("null")));
    }

    #[test]
    fn entries_are_separate_per_owner_and_per_app() {
        let (mut store, app, a, b) = store();
        let other = store.add_app("Other", UrlScope::of_page("https://other.example/").unwrap()).unwrap();
        let mine = Slot { app: app.id, owner: Owner::Person(a.id) };
        let theirs = Slot { app: app.id, owner: Owner::Person(b.id) };
        let shared = Slot { app: app.id, owner: Owner::Shared };
        store.set(mine, "k", &json("1")).unwrap();
        store.set(shared, "k", &json("2")).unwrap();
        assert_eq!(store.get(theirs, "k").unwrap(), None);
        assert_eq!(store.get(shared, "k").unwrap(), Some(json("2")));
        assert_eq!(store.get(Slot { app: other.id, owner: Owner::Person(a.id) }, "k").unwrap(), None);
        assert_eq!(store.get(Slot { app: other.id, owner: Owner::Shared }, "k").unwrap(), None);
    }

    #[test]
    fn keys_are_sorted_by_code_point_and_filtered_by_prefix() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        // U+FF5E sorts before U+1F600 by code point, after it by UTF-16 unit.
        for key in ["levels/2", "b", "levels/10", "\u{1F600}", "\u{FF5E}", "a"] {
            store.set(slot, key, &json("0")).unwrap();
        }
        store.delete(slot, "b").unwrap();
        assert_eq!(store.keys(slot, None).unwrap(), ["a", "levels/10", "levels/2", "\u{FF5E}", "\u{1F600}"]);
        assert_eq!(store.keys(slot, Some("levels/")).unwrap(), ["levels/10", "levels/2"]);
        assert_eq!(store.keys(slot, Some("")).unwrap().len(), 5);
        assert!(store.keys(slot, Some("zzz")).unwrap().is_empty());
    }

    #[test]
    fn bad_keys_and_values_are_refused() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        assert!(matches!(store.set(slot, "", &json("1")), Err(Error::BadKey)));
        assert!(matches!(store.set(slot, &"k".repeat(257), &json("1")), Err(Error::BadKey)));
        // 256 bytes, not 256 characters.
        assert!(matches!(store.set(slot, &"é".repeat(129), &json("1")), Err(Error::BadKey)));
        store.set(slot, &"é".repeat(128), &json("1")).unwrap();
        assert!(matches!(store.get(slot, ""), Err(Error::BadKey)));
        for bad in ["", "undefined", "{", "[1,]", "{\"a\":1,}", "01", "'a'", "1 2", "NaN", "\"\n\""] {
            assert!(matches!(store.set(slot, "k", &json(bad)), Err(Error::BadValue)), "{bad:?}");
        }
        assert!(matches!(
            store.set(Slot { app: 99, owner: Owner::Shared }, "k", &json("1")),
            Err(Error::NoSuchApp)
        ));
    }

    #[test]
    fn a_value_over_a_megabyte_is_refused_and_writes_nothing() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        store.set(slot, "k", &json("1")).unwrap();
        store.set(slot, "big", &Value::Bytes(vec![1; MAX_VALUE_BYTES])).unwrap();
        assert!(matches!(store.set(slot, "k", &Value::Bytes(vec![1; MAX_VALUE_BYTES + 1])), Err(Error::QuotaExceeded)));
        let text = format!("\"{}\"", "x".repeat(MAX_VALUE_BYTES));
        assert!(matches!(store.set(slot, "k", &Value::Json(text)), Err(Error::QuotaExceeded)));
        assert_eq!(store.get(slot, "k").unwrap(), Some(json("1")));
    }

    #[test]
    fn the_quota_counts_keys_and_values_per_owner_per_app() {
        let (mut store, app, a, b) = store();
        let mine = Slot { app: app.id, owner: Owner::Person(a.id) };
        let megabyte = Value::Bytes(vec![0; MAX_VALUE_BYTES - 2]);
        for i in 0..5 {
            store.set(mine, &format!("k{i}"), &megabyte).unwrap();
        }
        // Exactly full: five keys of two bytes and five values.
        assert!(matches!(store.set(mine, "x", &Value::Bytes(vec![])), Err(Error::QuotaExceeded)));
        assert_eq!(store.get(mine, "x").unwrap(), None);
        // Replacing a value counts the new one, not both.
        store.set(mine, "k0", &megabyte).unwrap();
        // Another person, and the household, have quotas of their own.
        store.set(Slot { app: app.id, owner: Owner::Person(b.id) }, "x", &megabyte).unwrap();
        store.set(Slot { app: app.id, owner: Owner::Shared }, "x", &megabyte).unwrap();
        // Prior versions and deletions count for nothing.
        store.delete(mine, "k0").unwrap();
        store.set(mine, "k5", &megabyte).unwrap();
        assert_eq!(store.prior_versions(mine, "k0").unwrap().len(), 2);
    }

    #[test]
    fn a_deletion_stays_as_a_tombstone() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        assert!(!store.delete(slot, "k").unwrap());
        store.set(slot, "k", &json("1")).unwrap();
        assert!(store.delete(slot, "k").unwrap());
        assert!(!store.delete(slot, "k").unwrap());
        assert_eq!(store.get(slot, "k").unwrap(), None);
        assert!(store.keys(slot, None).unwrap().is_empty());
        assert!(store.conn.query_row("SELECT kind IS NULL AND device_id IS NULL FROM entry WHERE key = 'k'", [], |r| r.get::<_, bool>(0)).unwrap());
        // Deleting a key that never had a value leaves no row behind.
        assert_eq!(store.conn.query_row("SELECT COUNT(*) FROM entry", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        store.set(slot, "k", &json("2")).unwrap();
        assert_eq!(store.get(slot, "k").unwrap(), Some(json("2")));
    }

    #[test]
    fn the_last_five_prior_values_are_kept() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        for i in 0..8 {
            store.set(slot, "k", &json(&i.to_string())).unwrap();
        }
        let prior = store.prior_versions(slot, "k").unwrap();
        assert_eq!(prior, ["6", "5", "4", "3", "2"].map(json));
        store.delete(slot, "k").unwrap();
        store.set(slot, "k", &json("8")).unwrap();
        // The deletion itself is not a value, so it is not a prior version.
        assert_eq!(store.prior_versions(slot, "k").unwrap(), ["7", "6", "5", "4", "3"].map(json));
    }

    #[test]
    fn removing_an_app_removes_its_entries() {
        let (mut store, app, a, _) = store();
        let other = store.add_app("Other", UrlScope::of_page("https://other.example/").unwrap()).unwrap();
        let slot = Slot { app: app.id, owner: Owner::Person(a.id) };
        let kept = Slot { app: other.id, owner: Owner::Shared };
        store.set(slot, "k", &json("1")).unwrap();
        store.set(slot, "k", &json("2")).unwrap();
        store.set(slot, "gone", &json("1")).unwrap();
        store.delete(slot, "gone").unwrap();
        store.set(kept, "k", &json("3")).unwrap();
        store.remove_app(app.id).unwrap();
        let count = |table: &str| store.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((count("entry"), count("prior")), (1, 0));
        assert_eq!(store.get(kept, "k").unwrap(), Some(json("3")));
        assert!(matches!(store.remove_app(app.id), Err(Error::NoSuchApp)));
        assert_eq!(store.apps().unwrap(), vec![other]);
    }

    #[test]
    fn two_apps_never_share_a_scope() {
        let (mut store, _, _, _) = store();
        let same = UrlScope::of_page("https://game.example/play/other.html").unwrap();
        assert!(matches!(store.add_app("Again", same), Err(Error::ScopeTaken)));
        store.add_app("Nested", UrlScope::of_page("https://game.example/play/deep/").unwrap()).unwrap();
        store.add_app("Outer", UrlScope::of_page("https://game.example/").unwrap()).unwrap();
        assert_eq!(store.apps().unwrap().len(), 3);
    }

    #[test]
    fn a_store_another_version_made_is_left_as_it_was() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        Connection::open(&path).unwrap().execute_batch("CREATE TABLE household (id TEXT); PRAGMA user_version = 99;").unwrap();
        assert!(matches!(Store::open(&path, "Den PC"), Err(Error::OtherVersion(99))));
        let tables: i64 = Connection::open(&path).unwrap().query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get(0)).unwrap();
        assert_eq!(tables, 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn kid_safe_is_on_until_an_adult_turns_it_off_and_always_on_for_a_child() {
        let mut store = Store::open_in_memory().unwrap();
        let (adult, child) = (pilot(&store), store.add_person().unwrap());
        store.conn.execute("UPDATE person SET is_child = 1, mode = 2 WHERE id = ?1", [child.id]).unwrap();
        store.set_kid_safe(adult.id, false).unwrap();
        let on = |store: &Store| store.people().unwrap().iter().map(|p| p.kid_safe).collect::<Vec<_>>();
        assert_eq!(on(&store), [false, true]);
        assert!(matches!(store.set_kid_safe(child.id, false), Err(Error::KidStaysSafe)));
        assert!(matches!(store.set_kid_safe(99, false), Err(Error::NoSuchPerson)));
        store.set_kid_safe(adult.id, true).unwrap();
        assert_eq!(on(&store), [true, true]);
    }

    #[test]
    fn the_database_reopens_with_the_same_data() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        let (app, person) = {
            let mut store = Store::open(&path, "Den PC").unwrap();
            let app = store.add_app("Game", UrlScope::of_page("https://game.example/").unwrap()).unwrap();
            let person = store.add_person().unwrap();
            store.set(Slot { app: app.id, owner: Owner::Person(person.id) }, "k", &json("1")).unwrap();
            (app, person)
        };
        let store = Store::open(&path, "Renamed").unwrap();
        assert_eq!(store.people().unwrap()[1], person);
        assert_eq!(store.get(Slot { app: app.id, owner: Owner::Person(person.id) }, "k").unwrap(), Some(json("1")));
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
