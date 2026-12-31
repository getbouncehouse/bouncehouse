//! Titles: things inside an app that a parent allows one by one, such as a
//! game file in an emulator, and the play time each person has had with
//! each one, per day.

use rusqlite::{OptionalExtension, params};

use crate::categories::{Category, check_limit, from_column};
use crate::{Error, Result, Store};

/// The longest title ID, in UTF-8 bytes.
pub const MAX_TITLE_ID_BYTES: usize = 128;
/// The longest title name, in characters.
pub const MAX_TITLE_NAME_CHARS: usize = 200;

/// A title a parent has allowed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Title {
    /// What the app calls it: for an emulator, a hash of the game file.
    pub id: String,
    pub name: String,
    /// How long each person may play it a day. `None`: no limit.
    /// Its own category. `None`: its app's.
    pub category: Option<Category>,
    /// How long each person may play it a day, on top of its category's limit. `None`: no limit of its own.
    pub daily_limit_ms: Option<i64>,
}

/// A title ID is 1 to `MAX_TITLE_ID_BYTES` bytes with no control characters.
pub fn check_title_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > MAX_TITLE_ID_BYTES || id.chars().any(char::is_control) { Err(Error::BadTitle) } else { Ok(()) }
}

/// A title name as it is stored: trimmed, 1 to `MAX_TITLE_NAME_CHARS`
/// characters, with no control characters.
pub fn normalize_title_name(name: &str) -> Result<String> {
    let name = name.trim();
    let chars = name.chars().count();
    if chars == 0 || chars > MAX_TITLE_NAME_CHARS || name.chars().any(char::is_control) {
        Err(Error::BadTitle)
    } else {
        Ok(name.to_string())
    }
}

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Title> {
    Ok(Title { id: r.get(0)?, name: r.get(1)?, category: from_column(r.get(2)?), daily_limit_ms: r.get(3)? })
}

impl Store {
    /// The titles a parent has allowed in an app, by name.
    pub fn titles(&self, app: i64) -> Result<Vec<Title>> {
        let mut query = self.conn.prepare("SELECT app_title_id, name, category, daily_limit_ms FROM title WHERE app_id = ?1 ORDER BY name, app_title_id")?;
        let rows = query.query_map([app], row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The title, if a parent has allowed it.
    pub fn title(&self, app: i64, id: &str) -> Result<Option<Title>> {
        check_title_id(id)?;
        let row = self
            .conn
            .query_row("SELECT app_title_id, name, category, daily_limit_ms FROM title WHERE app_id = ?1 AND app_title_id = ?2", params![app, id], row)
            .optional()?;
        Ok(row)
    }

    /// Allows a title for everyone, in its own category or its app's,
    /// with a daily limit of its own or none. Allowing one that is already
    /// allowed changes its name, category and limit.
    pub fn allow_title(&mut self, app: i64, id: &str, name: &str, category: Option<Category>, daily_limit_ms: Option<i64>) -> Result<Title> {
        check_title_id(id)?;
        let name = normalize_title_name(name)?;
        check_limit(daily_limit_ms)?;
        let exists: bool = self.conn.query_row("SELECT EXISTS (SELECT 1 FROM app WHERE id = ?1)", [app], |r| r.get(0))?;
        if !exists {
            return Err(Error::NoSuchApp);
        }
        self.conn.execute(
            "INSERT INTO title (app_id, app_title_id, name, category, daily_limit_ms) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (app_id, app_title_id) DO UPDATE SET name = excluded.name, category = excluded.category, daily_limit_ms = excluded.daily_limit_ms",
            params![app, id, name, category.map(Category::number), daily_limit_ms],
        )?;
        Ok(Title { id: id.into(), name, category, daily_limit_ms })
    }

    /// Changes an allowed title's daily limit.
    pub fn set_title_limit(&mut self, app: i64, id: &str, daily_limit_ms: Option<i64>) -> Result<()> {
        check_limit(daily_limit_ms)?;
        let changed = self.conn.execute("UPDATE title SET daily_limit_ms = ?3 WHERE app_id = ?1 AND app_title_id = ?2", params![app, id, daily_limit_ms])?;
        if changed == 0 { Err(Error::NoSuchTitle) } else { Ok(()) }
    }

    /// Stops allowing a title, and forgets its play time. True if it was allowed.
    pub fn disallow_title(&mut self, app: i64, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM title WHERE app_id = ?1 AND app_title_id = ?2", params![app, id])? > 0)
    }

    /// How long a person has played a title on a day, counted in local days since 1970-01-01.
    pub fn played_ms(&self, app: i64, id: &str, person: i64, day: i64) -> Result<i64> {
        let ms = self
            .conn
            .query_row(
                "SELECT d.ms FROM title_day d JOIN title t ON t.id = d.title_id
                 WHERE t.app_id = ?1 AND t.app_title_id = ?2 AND d.person_id = ?3 AND d.day = ?4",
                params![app, id, person, day],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ms.unwrap_or(0))
    }

    /// Adds play time for a person on a day. Nothing for a title that is not
    /// allowed, or for a person a sync has just removed.
    pub fn add_play_time(&mut self, app: i64, id: &str, person: i64, day: i64, ms: i64) -> Result<()> {
        if ms <= 0 {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO title_day (title_id, person_id, day, ms)
             SELECT id, ?3, ?4, ?5 FROM title
             WHERE app_id = ?1 AND app_title_id = ?2 AND EXISTS (SELECT 1 FROM person WHERE id = ?3)
             ON CONFLICT (person_id, title_id, day) DO UPDATE SET ms = ms + excluded.ms",
            params![app, id, person, day, ms],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::{Store, UrlScope};

    use super::*;

    const DAY: i64 = 20_807;

    fn store() -> (Store, i64, i64) {
        let mut store = Store::open_in_memory().unwrap();
        let app = store.add_app("Retro", UrlScope::of_page("https://retro.example/").unwrap()).unwrap();
        let person = store.add_person().unwrap();
        (store, app.id, person.id)
    }

    #[test]
    fn a_title_is_allowed_with_a_limit_or_none() {
        let (mut store, app, _) = store();
        assert_eq!(store.title(app, "abc").unwrap(), None);
        let title = store.allow_title(app, "abc", "  Super Tilt Bro  ", None, Some(30 * 60_000)).unwrap();
        assert_eq!(title.name, "Super Tilt Bro");
        assert_eq!(store.title(app, "abc").unwrap(), Some(title));
        store.set_title_limit(app, "abc", None).unwrap();
        assert_eq!(store.title(app, "abc").unwrap().unwrap().daily_limit_ms, None);
        // Allowing again renames it and sets the limit.
        store.allow_title(app, "abc", "Tilt", None, Some(60_000)).unwrap();
        assert_eq!(store.titles(app).unwrap(), [Title { id: "abc".into(), name: "Tilt".into(), category: None, daily_limit_ms: Some(60_000) }]);
        assert!(matches!(store.set_title_limit(app, "nope", None), Err(Error::NoSuchTitle)));
        assert!(matches!(store.allow_title(99, "abc", "x", None, None), Err(Error::NoSuchApp)));
    }

    #[test]
    fn bad_ids_names_and_limits_are_refused() {
        let (mut store, app, _) = store();
        for id in ["", &"a".repeat(129), "a\nb"] {
            assert!(matches!(store.allow_title(app, id, "x", None, None), Err(Error::BadTitle)), "{id:?}");
        }
        for name in ["", "   ", &"é".repeat(201), "a\u{7}"] {
            assert!(matches!(store.allow_title(app, "id", name, None, None), Err(Error::BadTitle)), "{name:?}");
        }
        assert!(matches!(store.allow_title(app, "id", "x", None, Some(-1)), Err(Error::BadLimit)));
        store.allow_title(app, &"a".repeat(128), &"é".repeat(200), None, Some(0)).unwrap();
    }

    #[test]
    fn play_time_adds_up_per_person_per_day() {
        let (mut store, app, person) = store();
        store.allow_title(app, "abc", "Game", None, None).unwrap();
        store.add_play_time(app, "abc", person, DAY, 1_000).unwrap();
        store.add_play_time(app, "abc", person, DAY, 2_500).unwrap();
        store.add_play_time(app, "abc", person, DAY + 1, 7).unwrap();
        store.add_play_time(app, "abc", person, DAY, 0).unwrap();
        assert_eq!(store.played_ms(app, "abc", person, DAY).unwrap(), 3_500);
        assert_eq!(store.played_ms(app, "abc", person, DAY + 1).unwrap(), 7);
        assert_eq!(store.played_ms(app, "abc", 99, DAY).unwrap(), 0);
        // A title nobody allowed records nothing.
        store.add_play_time(app, "other", person, DAY, 5).unwrap();
        assert_eq!(store.played_ms(app, "other", person, DAY).unwrap(), 0);
    }

    #[test]
    fn disallowing_a_title_or_removing_its_app_forgets_it() {
        let (mut store, app, person) = store();
        store.allow_title(app, "abc", "Game", None, None).unwrap();
        store.add_play_time(app, "abc", person, DAY, 1_000).unwrap();
        assert!(store.disallow_title(app, "abc").unwrap());
        assert!(!store.disallow_title(app, "abc").unwrap());
        assert_eq!(store.played_ms(app, "abc", person, DAY).unwrap(), 0);

        store.allow_title(app, "abc", "Game", None, None).unwrap();
        store.add_play_time(app, "abc", person, DAY, 1_000).unwrap();
        store.remove_app(app).unwrap();
        let count = |table: &str| store.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((count("title"), count("title_day")), (0, 0));
    }

    #[test]
    fn time_played_by_someone_a_sync_just_removed_is_dropped() {
        // A pane's page is left only after the store has taken the family's
        // answer, so its last play time arrives for a person who is gone.
        let mut store = Store::open_in_memory().unwrap();
        let person = store.add_person().unwrap().id;
        store.leave().unwrap();
        let app = store.add_app("Retro", UrlScope::of_page("https://retro.example/").unwrap()).unwrap().id;
        store.allow_title(app, "rom", "Game", None, None).unwrap();
        store.add_play_time(app, "rom", person, DAY, 60_000).unwrap();
        store.add_category_time(person, DAY, crate::Category::Candy, 60_000).unwrap();
        let count = |table: &str| store.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((count("title_day"), count("category_day")), (0, 0));
    }
}
