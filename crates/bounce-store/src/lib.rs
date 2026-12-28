//! The local store behind `window.bounce`: the household, this device, the
//! profiles, the apps and their entries, in one SQLite database the shell
//! owns. No Tauri and no webview: the app crate stamps who is calling and
//! carries values to and from pages.

mod categories;
mod json;
mod scope;
mod titles;

use std::fmt;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use unicode_segmentation::UnicodeSegmentation;

pub use categories::{Category, Choice};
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

/// The pilot profile's browsing-data identifier: the one profile a new
/// install has. Never change it, or the one below: each names browsing data
/// already on disk, and a new value loses every login and save made there.
pub const PILOT_BROWSING_ID: &str = "9b1d6a1e6c554a4e9b546c0b4e8f1a01";
/// The right pane's profile in a store from before profiles were chosen.
const LEGACY_RIGHT_BROWSING_ID: &str = "9b1d6a1e6c554a4e9b546c0b4e8f1a02";

/// What a new profile's avatar is picked from: emoji from Unicode 9 or
/// older, which Windows 10 and macOS 14 both draw.
pub const AVATARS: [&str; 8] = ["🦊", "🐸", "🐙", "🦉", "🐝", "🐢", "🦄", "🐧"];
/// What a new profile's color is picked from.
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
    NoSuchProfile,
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
    /// Kid safe cannot be turned off for a kid.
    KidStaysSafe,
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
            Error::NoSuchProfile => f.write_str("no such profile"),
            Error::BadAvatar => f.write_str("an avatar is exactly one character"),
            Error::BadColor => f.write_str("a color is #rrggbb"),
            Error::BadNickname => write!(f, "a nickname is 1 to {MAX_NICKNAME_CHARS} characters"),
            Error::BadTitle => write!(f, "a title ID is 1 to {MAX_TITLE_ID_BYTES} bytes and a name 1 to {MAX_TITLE_NAME_CHARS} characters"),
            Error::NoSuchTitle => f.write_str("no such title"),
            Error::BadLimit => f.write_str("a daily limit cannot be negative"),
            Error::KidStaysSafe => f.write_str("kid safe stays on for a kid"),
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

/// Whose entries: one profile's (`bounce.storage`) or the household's (`bounce.shared`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner<'a> {
    Profile(&'a str),
    Household,
}

/// One owner's entries in one app.
#[derive(Clone, Copy, Debug)]
pub struct Slot<'a> {
    pub app: &'a str,
    pub owner: Owner<'a>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Parent,
    Kid,
}

impl Role {
    fn as_str(self) -> &'static str {
        match self {
            Role::Parent => "parent",
            Role::Kid => "kid",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Profile {
    /// The household-wide ID. Never the browsing-data identifier.
    pub id: String,
    /// What names this profile's browsing data on this device.
    pub browsing_id: String,
    pub nickname: String,
    pub color: String,
    pub avatar: String,
    pub role: Role,
    /// Whether kid safe is on for it: always, for a kid.
    pub kid_safe: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct App {
    pub id: String,
    pub title: String,
    pub scope: UrlScope,
}

/// What to change of a profile; `None` leaves that part as it is.
#[derive(Clone, Copy, Debug, Default)]
pub struct ProfileEdit<'a> {
    pub nickname: Option<&'a str>,
    pub color: Option<&'a str>,
    pub avatar: Option<&'a str>,
}

/// A nickname as it is stored: trimmed, 1 to `MAX_NICKNAME_CHARS` characters.
pub fn normalize_nickname(nickname: &str) -> Result<&str> {
    let nickname = nickname.trim();
    if nickname.is_empty() || nickname.chars().count() > MAX_NICKNAME_CHARS { Err(Error::BadNickname) } else { Ok(nickname) }
}

/// The 16 bytes a browsing-data identifier names a webview profile by.
pub fn browsing_bytes(browsing_id: &str) -> Option<[u8; 16]> {
    if browsing_id.len() != 32 || !browsing_id.is_ascii() {
        return None;
    }
    let mut bytes = [0; 16];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&browsing_id[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(bytes)
}

/// The first of `choices` no profile has yet, or once all are taken, the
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

/// The ID an app knows a profile by: stable for that profile in that app,
/// unrelated in every other app, and made only of household-level IDs, so
/// every device of the household derives the same one.
pub fn player_id(household: &str, profile: &str, app: &str) -> String {
    let mut hash = Sha256::new();
    for part in ["bounce.player.v1", household, profile, app] {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    hash.finalize()[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// A new random ID: a version 4 UUID.
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

const SCHEMA: &str = "
CREATE TABLE household (id TEXT PRIMARY KEY);
CREATE TABLE device (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE profile (
    id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    color TEXT NOT NULL,
    avatar TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('parent', 'kid'))
);
-- This device's browsing data for each profile.
CREATE TABLE device_profile (
    browsing_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL UNIQUE REFERENCES profile (id)
);
CREATE TABLE app (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    origin TEXT NOT NULL,
    path TEXT NOT NULL,
    UNIQUE (origin, path)
);
-- scope 0: owner is a profile ID. scope 1: owner is the household ID.
-- A deletion stays as a row with no value.
CREATE TABLE entry (
    id INTEGER PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES app (id) ON DELETE CASCADE,
    scope INTEGER NOT NULL,
    owner TEXT NOT NULL,
    key TEXT NOT NULL,
    deleted INTEGER NOT NULL,
    kind INTEGER,
    value BLOB,
    size INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    UNIQUE (app_id, scope, owner, key)
);
CREATE TABLE prior (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id INTEGER NOT NULL REFERENCES entry (id) ON DELETE CASCADE,
    kind INTEGER NOT NULL,
    value BLOB NOT NULL,
    modified_ms INTEGER NOT NULL,
    device_id TEXT NOT NULL
);
CREATE INDEX prior_entry ON prior (entry_id, id);
";

/// Version 2: each pane's profile on this device. A version 1 store had one
/// fixed profile per pane, and each pane stays on the one it had.
const SCHEMA_2: &str = "
CREATE TABLE pane_profile (
    pane TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profile (id)
);
PRAGMA user_version = 2;
";
/// The panes a version 1 store had, and the browsing data each one's profile has.
const VERSION_1_PANES: [(&str, &str); 2] = [("left", PILOT_BROWSING_ID), ("right", LEGACY_RIGHT_BROWSING_ID)];

/// Version 3: titles a parent allowed, candy and veggies, and each
/// profile's daily play time.
const SCHEMA_3: &str = "
ALTER TABLE household ADD COLUMN default_category TEXT NOT NULL DEFAULT 'candy' CHECK (default_category IN ('candy', 'veggies'));
-- category: NULL inherits.
ALTER TABLE app ADD COLUMN category TEXT CHECK (category IN ('candy', 'veggies'));
-- A category with no row has no limit.
CREATE TABLE category_limit (
    category TEXT PRIMARY KEY CHECK (category IN ('candy', 'veggies')),
    daily_limit_ms INTEGER NOT NULL
);
CREATE TABLE title (
    app_id TEXT NOT NULL REFERENCES app (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT CHECK (category IN ('candy', 'veggies')),
    daily_limit_ms INTEGER,
    PRIMARY KEY (app_id, id)
);
-- day: the local date, YYYY-MM-DD.
CREATE TABLE play_time (
    app_id TEXT NOT NULL,
    title_id TEXT NOT NULL,
    profile_id TEXT NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    played_ms INTEGER NOT NULL,
    PRIMARY KEY (app_id, title_id, profile_id, day),
    FOREIGN KEY (app_id, title_id) REFERENCES title (app_id, id) ON DELETE CASCADE
);
-- Kept when what was played is disallowed or removed: the time was spent.
CREATE TABLE category_time (
    profile_id TEXT NOT NULL REFERENCES profile (id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('candy', 'veggies')),
    played_ms INTEGER NOT NULL,
    PRIMARY KEY (profile_id, day, category)
);
PRAGMA user_version = 3;
";

/// Version 4: how the window is split, by the name `bounce-core` gives it.
/// NULL until someone picks.
const SCHEMA_4: &str = "
ALTER TABLE device ADD COLUMN split TEXT;
PRAGMA user_version = 4;
";

/// Version 5: whether kid safe is on for an adult's profile. It is until
/// someone turns it off.
const SCHEMA_5: &str = "
ALTER TABLE profile ADD COLUMN kid_safe INTEGER NOT NULL DEFAULT 1;
PRAGMA user_version = 5;
";

pub struct Store {
    conn: Connection,
    household: String,
    device: String,
}

impl Store {
    /// Opens the database at `path`, creating it, its household and this
    /// device's record the first time.
    pub fn open(path: &Path, device_name: &str) -> Result<Store> {
        Store::init(Connection::open(path)?, device_name)
    }

    pub fn open_in_memory() -> Result<Store> {
        Store::init(Connection::open_in_memory()?, "test device")
    }

    fn init(conn: Connection, device_name: &str) -> Result<Store> {
        // A `set` answers only once its value would survive a power cut.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version == 0 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA} PRAGMA user_version = 1; COMMIT;"))?;
            conn.execute("INSERT INTO household (id) VALUES (?1)", [new_id()])?;
            conn.execute("INSERT INTO device (id, name) VALUES (?1, ?2)", [new_id().as_str(), device_name])?;
        }
        if version < 2 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(SCHEMA_2)?;
            for (pane, browsing_id) in VERSION_1_PANES {
                tx.execute(
                    "INSERT INTO pane_profile SELECT ?1, profile_id FROM device_profile WHERE browsing_id = ?2",
                    [pane, browsing_id],
                )?;
            }
            tx.commit()?;
        }
        if version < 3 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA_3} COMMIT;"))?;
        }
        if version < 4 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA_4} COMMIT;"))?;
        }
        if version < 5 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA_5} COMMIT;"))?;
        }
        let household = conn.query_row("SELECT id FROM household", [], |r| r.get(0))?;
        let device = conn.query_row("SELECT id FROM device", [], |r| r.get(0))?;
        let mut store = Store { conn, household, device };
        if !store.profiles()?.iter().any(|p| p.browsing_id == PILOT_BROWSING_ID) {
            store.insert_profile(PILOT_BROWSING_ID)?;
        }
        Ok(store)
    }

    pub fn household_id(&self) -> &str {
        &self.household
    }

    pub fn device_id(&self) -> &str {
        &self.device
    }

    /// A new profile, with browsing data of its own on this device.
    pub fn add_profile(&mut self) -> Result<Profile> {
        self.insert_profile(&new_id().replace('-', ""))
    }

    /// A profile whose nickname, color and avatar differ from those the
    /// profiles already here have, where there are any left to pick.
    fn insert_profile(&mut self, browsing_id: &str) -> Result<Profile> {
        let existing = self.profiles()?;
        let taken = |part: fn(&Profile) -> &str| existing.iter().map(part).collect::<Vec<_>>();
        let color = pick_default(&COLORS, &taken(|p| &p.color));
        let avatar = pick_default(&AVATARS, &taken(|p| &p.avatar));
        let nicknames = taken(|p| &p.nickname);
        let nickname = (existing.len() + 1..).map(|n| format!("Player {n}")).find(|name| !nicknames.contains(&name.as_str()));
        let nickname = nickname.expect("an unbounded range of names");
        let id = new_id();
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO profile (id, nickname, color, avatar, role) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, nickname, color, avatar, Role::Parent.as_str()],
        )?;
        tx.execute("INSERT INTO device_profile (browsing_id, profile_id) VALUES (?1, ?2)", [browsing_id, id.as_str()])?;
        tx.commit()?;
        Ok(Profile { id, browsing_id: browsing_id.into(), nickname, color: color.into(), avatar: avatar.into(), role: Role::Parent, kid_safe: true })
    }

    /// The pilot profile: the one a new install has, and the left pane's in
    /// a store from before profiles were chosen.
    pub fn pilot(&self) -> Result<Profile> {
        self.profiles()?.into_iter().find(|p| p.browsing_id == PILOT_BROWSING_ID).ok_or(Error::NoSuchProfile)
    }

    /// The profiles with browsing data on this device, oldest first.
    pub fn profiles(&self) -> Result<Vec<Profile>> {
        let mut query = self.conn.prepare(
            "SELECT p.id, d.browsing_id, p.nickname, p.color, p.avatar, p.role, p.kid_safe
             FROM profile p JOIN device_profile d ON d.profile_id = p.id ORDER BY p.rowid",
        )?;
        let rows = query.query_map([], |r| {
            let role: String = r.get(5)?;
            let role = if role == "kid" { Role::Kid } else { Role::Parent };
            Ok(Profile {
                id: r.get(0)?,
                browsing_id: r.get(1)?,
                nickname: r.get(2)?,
                color: r.get(3)?,
                avatar: r.get(4)?,
                role,
                kid_safe: role == Role::Kid || r.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Turns kid safe on or off for a profile. A kid's stays on.
    pub fn set_kid_safe(&mut self, profile: &str, on: bool) -> Result<()> {
        let profile = self.profiles()?.into_iter().find(|p| p.id == profile).ok_or(Error::NoSuchProfile)?;
        if !on && profile.role == Role::Kid {
            return Err(Error::KidStaysSafe);
        }
        self.conn.execute("UPDATE profile SET kid_safe = ?2 WHERE id = ?1", params![profile.id, on])?;
        Ok(())
    }

    /// The profile a pane is on: the one it was last put on, and the pilot
    /// profile for a pane that has never been put on one.
    pub fn pane_profile(&self, pane: &str) -> Result<Profile> {
        let id: Option<String> = self.conn.query_row("SELECT profile_id FROM pane_profile WHERE pane = ?1", [pane], |r| r.get(0)).optional()?;
        match id {
            Some(id) => self.profiles()?.into_iter().find(|p| p.id == id).ok_or(Error::NoSuchProfile),
            None => self.pilot(),
        }
    }

    /// Puts a pane on a profile, for this run and the ones after it.
    pub fn set_pane_profile(&mut self, pane: &str, profile: &str) -> Result<()> {
        if !self.profiles()?.iter().any(|p| p.id == profile) {
            return Err(Error::NoSuchProfile);
        }
        self.conn.execute(
            "INSERT INTO pane_profile (pane, profile_id) VALUES (?1, ?2) ON CONFLICT (pane) DO UPDATE SET profile_id = ?2",
            [pane, profile],
        )?;
        Ok(())
    }

    /// How this device's window was last split, if anyone picked.
    pub fn split(&self) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT split FROM device", [], |r| r.get(0))?)
    }

    /// Splits this device's window, for this run and the ones after it.
    pub fn set_split(&mut self, split: &str) -> Result<()> {
        self.conn.execute("UPDATE device SET split = ?1", [split])?;
        Ok(())
    }

    /// Changes a profile's nickname, color or avatar, or changes nothing.
    pub fn edit_profile(&mut self, id: &str, edit: ProfileEdit<'_>) -> Result<()> {
        let nickname = edit.nickname.map(normalize_nickname).transpose()?;
        let color = edit.color.map(normalize_color).transpose()?;
        if let Some(avatar) = edit.avatar {
            check_avatar(avatar)?;
        }
        let changed = self.conn.execute(
            "UPDATE profile SET nickname = COALESCE(?2, nickname), color = COALESCE(?3, color), avatar = COALESCE(?4, avatar) WHERE id = ?1",
            params![id, nickname, color, edit.avatar],
        )?;
        if changed == 0 { Err(Error::NoSuchProfile) } else { Ok(()) }
    }

    pub fn apps(&self) -> Result<Vec<App>> {
        let mut query = self.conn.prepare("SELECT id, title, origin, path FROM app ORDER BY origin, path")?;
        let rows = query.query_map([], |r| {
            Ok(App { id: r.get(0)?, title: r.get(1)?, scope: UrlScope { origin: r.get(2)?, path: r.get(3)? } })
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
        let app = App { id: new_id(), title: title.into(), scope };
        self.conn.execute(
            "INSERT INTO app (id, title, origin, path) VALUES (?1, ?2, ?3, ?4)",
            [&app.id, &app.title, &app.scope.origin, &app.scope.path],
        )?;
        Ok(app)
    }

    /// Removes an app and every entry it had: values, deletions and prior versions.
    pub fn remove_app(&mut self, id: &str) -> Result<()> {
        if self.conn.execute("DELETE FROM app WHERE id = ?1", [id])? == 0 { Err(Error::NoSuchApp) } else { Ok(()) }
    }

    fn owner<'a>(&'a self, owner: Owner<'a>) -> (i64, &'a str) {
        match owner {
            Owner::Profile(id) => (0, id),
            Owner::Household => (1, &self.household),
        }
    }

    pub fn get(&self, slot: Slot<'_>, key: &str) -> Result<Option<Value>> {
        check_key(key)?;
        let (scope, owner) = self.owner(slot.owner);
        let row = self
            .conn
            .query_row(
                "SELECT kind, value FROM entry WHERE app_id = ?1 AND scope = ?2 AND owner = ?3 AND key = ?4 AND deleted = 0",
                params![slot.app, scope, owner, key],
                |r| Ok(Value::from_row(r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row)
    }

    /// Stores a value, durably, or changes nothing: the key and value must be
    /// valid and the owner's entries in this app must still fit the quota.
    pub fn set(&mut self, slot: Slot<'_>, key: &str, value: &Value) -> Result<()> {
        check_key(key)?;
        check_value(value)?;
        let size = (key.len() + value.bytes().len()) as i64;
        let (scope, owner) = self.owner(slot.owner);
        let others: i64 = self.conn.query_row(
            "SELECT COALESCE(SUM(size), 0) FROM entry WHERE app_id = ?1 AND scope = ?2 AND owner = ?3 AND deleted = 0 AND key <> ?4",
            params![slot.app, scope, owner, key],
            |r| r.get(0),
        )?;
        if others + size > QUOTA_BYTES as i64 {
            return Err(Error::QuotaExceeded);
        }
        self.write(slot, key, Some(value), size).map(|_| ())
    }

    /// Deletes a key, leaving a deletion in its place. True if it had a value.
    pub fn delete(&mut self, slot: Slot<'_>, key: &str) -> Result<bool> {
        check_key(key)?;
        self.write(slot, key, None, 0)
    }

    /// Writes a value or a deletion over whatever the entry held, keeping what
    /// it replaced as a prior version. True if the entry held a value.
    fn write(&mut self, slot: Slot<'_>, key: &str, value: Option<&Value>, size: i64) -> Result<bool> {
        let (scope, owner) = match slot.owner {
            Owner::Profile(id) => (0, id.to_string()),
            Owner::Household => (1, self.household.clone()),
        };
        let tx = self.conn.transaction()?;
        let exists: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM app WHERE id = ?1)", [slot.app], |r| r.get(0))?;
        if !exists {
            return Err(Error::NoSuchApp);
        }
        let old: Option<(i64, bool)> = tx
            .query_row(
                "SELECT id, deleted FROM entry WHERE app_id = ?1 AND scope = ?2 AND owner = ?3 AND key = ?4",
                params![slot.app, scope, owner, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let had_value = matches!(old, Some((_, false)));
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
                    "UPDATE entry SET deleted = ?2, kind = ?3, value = ?4, size = ?5, modified_ms = ?6, device_id = ?7 WHERE id = ?1",
                    params![id, value.is_none(), kind, bytes, size, now_ms(), self.device],
                )?;
            }
            None => {
                tx.execute(
                    "INSERT INTO entry (app_id, scope, owner, key, deleted, kind, value, size, modified_ms, device_id)
                     VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9)",
                    params![slot.app, scope, owner, key, kind, bytes, size, now_ms(), self.device],
                )?;
            }
        }
        tx.commit()?;
        Ok(had_value)
    }

    /// The keys that have a value, in code point order, optionally only those
    /// starting with `prefix`.
    pub fn keys(&self, slot: Slot<'_>, prefix: Option<&str>) -> Result<Vec<String>> {
        let (scope, owner) = self.owner(slot.owner);
        let mut query = self
            .conn
            .prepare("SELECT key FROM entry WHERE app_id = ?1 AND scope = ?2 AND owner = ?3 AND deleted = 0 ORDER BY key")?;
        let rows = query.query_map(params![slot.app, scope, owner], |r| r.get::<_, String>(0))?;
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
    pub fn prior_versions(&self, slot: Slot<'_>, key: &str) -> Result<Vec<Value>> {
        let (scope, owner) = self.owner(slot.owner);
        let mut query = self.conn.prepare(
            "SELECT p.kind, p.value FROM prior p JOIN entry e ON e.id = p.entry_id
             WHERE e.app_id = ?1 AND e.scope = ?2 AND e.owner = ?3 AND e.key = ?4 ORDER BY p.id DESC",
        )?;
        let rows = query.query_map(params![slot.app, scope, owner, key], |r| Ok(Value::from_row(r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Value {
        Value::Json(text.into())
    }

    /// A store with one app and two profiles: the pilot and one added.
    fn store() -> (Store, App, Profile, Profile) {
        let mut store = Store::open_in_memory().unwrap();
        let app = store.add_app("Game", UrlScope::of_page("https://game.example/play/index.html").unwrap()).unwrap();
        let a = store.pilot().unwrap();
        let b = store.add_profile().unwrap();
        (store, app, a, b)
    }

    /// A store as version 1 left it: one profile per pane, made in pane
    /// order with these looks, and no record of which pane is on which.
    fn version_1(path: &Path) -> (String, String) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(&format!("{SCHEMA} PRAGMA user_version = 1;")).unwrap();
        conn.execute("INSERT INTO household (id) VALUES ('house')", []).unwrap();
        conn.execute("INSERT INTO device (id, name) VALUES ('device', 'Den PC')", []).unwrap();
        for (id, browsing, name, color, avatar) in [
            ("left-id", PILOT_BROWSING_ID, "Player 1", "#e2552d", "🦊"),
            ("right-id", LEGACY_RIGHT_BROWSING_ID, "Player 2", "#00ff7f", "🐸"),
        ] {
            conn.execute("INSERT INTO profile (id, nickname, color, avatar, role) VALUES (?1, ?2, ?3, ?4, 'parent')", [id, name, color, avatar]).unwrap();
            conn.execute("INSERT INTO device_profile (browsing_id, profile_id) VALUES (?1, ?2)", [browsing, id]).unwrap();
        }
        ("left-id".into(), "right-id".into())
    }

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bounce-store-test-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_new_store_has_the_pilot_profile_and_both_panes_on_it() {
        let store = Store::open_in_memory().unwrap();
        let pilot = store.pilot().unwrap();
        assert_eq!(store.profiles().unwrap(), vec![pilot.clone()]);
        assert_eq!(pilot.browsing_id, PILOT_BROWSING_ID);
        assert_eq!((pilot.nickname.as_str(), pilot.color.as_str(), pilot.avatar.as_str()), ("Player 1", COLORS[0], AVATARS[0]));
        assert_ne!(pilot.id.replace('-', ""), pilot.browsing_id);
        assert_eq!(store.pane_profile("left").unwrap(), pilot);
        assert_eq!(store.pane_profile("right").unwrap(), pilot);
    }

    #[test]
    fn an_added_profile_has_its_own_ids_and_a_look_no_other_has() {
        let (mut store, _, a, b) = store();
        assert_ne!(a.id, b.id);
        assert_ne!(a.browsing_id, b.browsing_id);
        assert_ne!(b.id.replace('-', ""), b.browsing_id);
        assert!(browsing_bytes(&b.browsing_id).is_some());
        assert_eq!((b.nickname.as_str(), b.color.as_str(), b.avatar.as_str()), ("Player 2", COLORS[1], AVATARS[1]));
        // A look someone already chose is skipped, and so is a name.
        store.edit_profile(&a.id, ProfileEdit { nickname: Some("Player 3"), color: Some(COLORS[2]), avatar: Some(AVATARS[3]) }).unwrap();
        let c = store.add_profile().unwrap();
        assert_eq!((c.nickname.as_str(), c.color.as_str(), c.avatar.as_str()), ("Player 4", COLORS[0], AVATARS[0]));
        assert_eq!(store.profiles().unwrap().iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), [&a.id, &b.id, &c.id]);
        // Past the built-in looks they come round again; every one is valid.
        for _ in 0..AVATARS.len() {
            let profile = store.add_profile().unwrap();
            assert!(check_avatar(&profile.avatar).is_ok() && normalize_color(&profile.color).is_ok());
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
    fn a_pane_stays_on_the_profile_it_was_put_on() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        let (a, b) = {
            let mut store = Store::open(&path, "Den PC").unwrap();
            let (a, b) = (store.pilot().unwrap(), store.add_profile().unwrap());
            store.set_pane_profile("right", &b.id).unwrap();
            assert!(matches!(store.set_pane_profile("left", "nobody"), Err(Error::NoSuchProfile)));
            // One profile may be open in both panes.
            store.set_pane_profile("left", &b.id).unwrap();
            store.set_pane_profile("left", &a.id).unwrap();
            (a, b)
        };
        let store = Store::open(&path, "Den PC").unwrap();
        assert_eq!(store.pane_profile("left").unwrap(), a);
        assert_eq!(store.pane_profile("right").unwrap(), b);
        assert_eq!(store.profiles().unwrap(), vec![a, b]);
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_version_1_store_keeps_both_profiles_and_each_pane_on_its_own() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        let (left, right) = version_1(&path);
        for _ in 0..2 {
            let store = Store::open(&path, "Den PC").unwrap();
            let profiles = store.profiles().unwrap();
            assert_eq!(profiles.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), [&left, &right]);
            assert_eq!(profiles[0].browsing_id, PILOT_BROWSING_ID);
            assert_eq!(profiles[1].browsing_id, LEGACY_RIGHT_BROWSING_ID);
            assert_eq!((profiles[1].color.as_str(), profiles[1].nickname.as_str()), ("#00ff7f", "Player 2"));
            // The left pane's profile is the pilot profile.
            assert_eq!(store.pilot().unwrap().id, left);
            assert_eq!(store.pane_profile("left").unwrap().id, left);
            assert_eq!(store.pane_profile("right").unwrap().id, right);
            assert_eq!(store.household_id(), "house");
        }
        drop(std::fs::remove_dir_all(&dir));
    }

    #[test]
    fn a_profile_changes_nickname_color_and_avatar() {
        let (mut store, _, a, b) = store();
        store.edit_profile(&a.id, ProfileEdit { color: Some("#00FF7f"), ..Default::default() }).unwrap();
        store.edit_profile(&a.id, ProfileEdit { avatar: Some("👩🏽‍🚀"), ..Default::default() }).unwrap();
        store.edit_profile(&a.id, ProfileEdit { nickname: Some("  Sam  "), ..Default::default() }).unwrap();
        let now = &store.profiles().unwrap()[0];
        assert_eq!((now.nickname.as_str(), now.color.as_str(), now.avatar.as_str()), ("Sam", "#00ff7f", "👩🏽‍🚀"));
        assert_eq!(now.browsing_id, a.browsing_id);
        assert_eq!(store.profiles().unwrap()[1], b);
        let edit = |store: &mut Store, edit| store.edit_profile(&a.id, edit);
        assert!(matches!(edit(&mut store, ProfileEdit { color: Some("red"), ..Default::default() }), Err(Error::BadColor)));
        assert!(matches!(edit(&mut store, ProfileEdit { avatar: Some("ab"), ..Default::default() }), Err(Error::BadAvatar)));
        assert!(matches!(edit(&mut store, ProfileEdit { nickname: Some("  "), ..Default::default() }), Err(Error::BadNickname)));
        let long = "x".repeat(MAX_NICKNAME_CHARS + 1);
        // A bad part changes nothing, the good parts beside it included.
        assert!(matches!(edit(&mut store, ProfileEdit { nickname: Some(&long), avatar: Some("a"), ..Default::default() }), Err(Error::BadNickname)));
        assert_eq!(store.profiles().unwrap()[0].avatar, "👩🏽‍🚀");
        assert!(matches!(store.edit_profile("nobody", ProfileEdit { avatar: Some("a"), ..Default::default() }), Err(Error::NoSuchProfile)));
    }

    #[test]
    fn a_browsing_id_is_sixteen_bytes_of_hex() {
        assert_eq!(browsing_bytes(PILOT_BROWSING_ID).unwrap()[..4], [0x9b, 0x1d, 0x6a, 0x1e]);
        assert_eq!(browsing_bytes(LEGACY_RIGHT_BROWSING_ID).unwrap()[15], 0x02);
        for bad in ["", "9b1d", "zz1d6a1e6c554a4e9b546c0b4e8f1a01", "9b1d6a1e-6c55-4a4e-9b54-6c0b4e8f1a01", "é".repeat(16).as_str()] {
            assert_eq!(browsing_bytes(bad), None, "{bad:?}");
        }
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
    fn player_ids_differ_by_app_and_profile_and_hide_the_profile() {
        let id = player_id("house", "profile", "app");
        assert_eq!(id, player_id("house", "profile", "app"));
        assert_eq!(id.len(), 32);
        assert_ne!(id, player_id("house", "profile", "other app"));
        assert_ne!(id, player_id("house", "other profile", "app"));
        assert_ne!(id, player_id("other house", "profile", "app"));
        // The parts are delimited, so they cannot run together.
        assert_ne!(player_id("h", "ab", "c"), player_id("h", "a", "bc"));
        assert!(!id.contains("profile"));
    }

    #[test]
    fn values_come_back_as_the_kind_they_went_in() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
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
        let mine = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
        let theirs = Slot { app: &app.id, owner: Owner::Profile(&b.id) };
        let shared = Slot { app: &app.id, owner: Owner::Household };
        store.set(mine, "k", &json("1")).unwrap();
        store.set(shared, "k", &json("2")).unwrap();
        assert_eq!(store.get(theirs, "k").unwrap(), None);
        assert_eq!(store.get(shared, "k").unwrap(), Some(json("2")));
        assert_eq!(store.get(Slot { app: &other.id, owner: Owner::Profile(&a.id) }, "k").unwrap(), None);
        assert_eq!(store.get(Slot { app: &other.id, owner: Owner::Household }, "k").unwrap(), None);
    }

    #[test]
    fn keys_are_sorted_by_code_point_and_filtered_by_prefix() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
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
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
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
            store.set(Slot { app: "gone", owner: Owner::Household }, "k", &json("1")),
            Err(Error::NoSuchApp)
        ));
    }

    #[test]
    fn a_value_over_a_megabyte_is_refused_and_writes_nothing() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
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
        let mine = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
        let megabyte = Value::Bytes(vec![0; MAX_VALUE_BYTES - 2]);
        for i in 0..5 {
            store.set(mine, &format!("k{i}"), &megabyte).unwrap();
        }
        // Exactly full: five keys of two bytes and five values.
        assert!(matches!(store.set(mine, "x", &Value::Bytes(vec![])), Err(Error::QuotaExceeded)));
        assert_eq!(store.get(mine, "x").unwrap(), None);
        // Replacing a value counts the new one, not both.
        store.set(mine, "k0", &megabyte).unwrap();
        // Another profile, and the household, have quotas of their own.
        store.set(Slot { app: &app.id, owner: Owner::Profile(&b.id) }, "x", &megabyte).unwrap();
        store.set(Slot { app: &app.id, owner: Owner::Household }, "x", &megabyte).unwrap();
        // Prior versions and deletions count for nothing.
        store.delete(mine, "k0").unwrap();
        store.set(mine, "k5", &megabyte).unwrap();
        assert_eq!(store.prior_versions(mine, "k0").unwrap().len(), 2);
    }

    #[test]
    fn a_deletion_stays_as_a_tombstone() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
        assert!(!store.delete(slot, "k").unwrap());
        store.set(slot, "k", &json("1")).unwrap();
        assert!(store.delete(slot, "k").unwrap());
        assert!(!store.delete(slot, "k").unwrap());
        assert_eq!(store.get(slot, "k").unwrap(), None);
        assert!(store.keys(slot, None).unwrap().is_empty());
        let (deleted, device): (bool, String) =
            store.conn.query_row("SELECT deleted, device_id FROM entry WHERE key = 'k'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert!(deleted);
        assert_eq!(device, store.device_id());
        // Deleting a key that never had a value leaves no row behind.
        assert_eq!(store.conn.query_row("SELECT COUNT(*) FROM entry", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        store.set(slot, "k", &json("2")).unwrap();
        assert_eq!(store.get(slot, "k").unwrap(), Some(json("2")));
    }

    #[test]
    fn the_last_five_prior_values_are_kept() {
        let (mut store, app, a, _) = store();
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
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
        let slot = Slot { app: &app.id, owner: Owner::Profile(&a.id) };
        let kept = Slot { app: &other.id, owner: Owner::Household };
        store.set(slot, "k", &json("1")).unwrap();
        store.set(slot, "k", &json("2")).unwrap();
        store.set(slot, "gone", &json("1")).unwrap();
        store.delete(slot, "gone").unwrap();
        store.set(kept, "k", &json("3")).unwrap();
        store.remove_app(&app.id).unwrap();
        let count = |table: &str| store.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((count("entry"), count("prior")), (1, 0));
        assert_eq!(store.get(kept, "k").unwrap(), Some(json("3")));
        assert!(matches!(store.remove_app(&app.id), Err(Error::NoSuchApp)));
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
    fn an_older_database_gains_titles_and_keeps_its_data() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        version_1(&path);
        Connection::open(&path).unwrap().execute("INSERT INTO app (id, title, origin, path) VALUES ('a', 'Game', 'https://game.example', '/')", []).unwrap();
        let mut store = Store::open(&path, "Den PC").unwrap();
        assert_eq!(store.household_id(), "house");
        assert_eq!(store.apps().unwrap().len(), 1);
        store.allow_title("a", "rom", "Game", None, None).unwrap();
        assert_eq!(store.app_category("a").unwrap(), Choice { own: None, inherited: Category::Candy });
        let version: i64 = store.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 5);
        assert!(store.profiles().unwrap().iter().all(|p| p.kid_safe));
        assert_eq!(store.split().unwrap(), None);
        store.set_split("rows2").unwrap();
        drop(store);
        // Opening again migrates nothing twice.
        let store = Store::open(&path, "Den PC").unwrap();
        assert_eq!(store.titles("a").unwrap().len(), 1);
        assert_eq!(store.split().unwrap().as_deref(), Some("rows2"));
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn kid_safe_is_on_until_an_adult_turns_it_off_and_always_on_for_a_kid() {
        let mut store = Store::open_in_memory().unwrap();
        let (adult, kid) = (store.pilot().unwrap(), store.add_profile().unwrap());
        assert!(adult.kid_safe && kid.kid_safe);
        for profile in [&adult, &kid] {
            store.set_kid_safe(&profile.id, false).unwrap();
        }
        // Off, then made a kid's: on, whatever was stored.
        store.conn.execute("UPDATE profile SET role = 'kid' WHERE id = ?1", [&kid.id]).unwrap();
        let on = |store: &Store| store.profiles().unwrap().iter().map(|p| p.kid_safe).collect::<Vec<_>>();
        assert_eq!(on(&store), [false, true]);
        assert!(matches!(store.set_kid_safe(&kid.id, false), Err(Error::KidStaysSafe)));
        assert!(matches!(store.set_kid_safe("nobody", false), Err(Error::NoSuchProfile)));
        store.set_kid_safe(&adult.id, true).unwrap();
        assert_eq!(on(&store), [true, true]);
    }

    #[test]
    fn the_database_reopens_with_the_same_household_and_data() {
        let dir = temp_dir();
        let path = dir.join("store.sqlite3");
        let (household, device, app, profile) = {
            let mut store = Store::open(&path, "Den PC").unwrap();
            let app = store.add_app("Game", UrlScope::of_page("https://game.example/").unwrap()).unwrap();
            let profile = store.add_profile().unwrap();
            store.set(Slot { app: &app.id, owner: Owner::Profile(&profile.id) }, "k", &json("1")).unwrap();
            (store.household_id().to_string(), store.device_id().to_string(), app, profile)
        };
        let store = Store::open(&path, "Renamed").unwrap();
        assert_eq!((store.household_id(), store.device_id()), (household.as_str(), device.as_str()));
        assert_eq!(store.profiles().unwrap()[1], profile);
        assert_eq!(store.get(Slot { app: &app.id, owner: Owner::Profile(&profile.id) }, "k").unwrap(), Some(json("1")));
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
