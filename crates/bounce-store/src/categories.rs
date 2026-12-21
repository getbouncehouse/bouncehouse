//! Categories: everything a parent allows is candy or veggies, by its own
//! choice or by what it inherits (a title from its app, an app from the
//! household default), and each category may have a daily limit per profile.

use rusqlite::{OptionalExtension, params};

use crate::{Error, Result, Store};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Category {
    Candy,
    Veggies,
}

impl Category {
    pub const ALL: [Category; 2] = [Category::Candy, Category::Veggies];

    pub fn as_str(self) -> &'static str {
        match self {
            Category::Candy => "candy",
            Category::Veggies => "veggies",
        }
    }

    pub fn parse(s: &str) -> Option<Category> {
        Category::ALL.into_iter().find(|c| c.as_str() == s)
    }
}

fn parse_column(s: Option<String>) -> Option<Category> {
    s.as_deref().and_then(Category::parse)
}

/// Something's category: its own, if a parent picked one, and what it would
/// be without that.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Choice {
    pub own: Option<Category>,
    pub inherited: Category,
}

impl Choice {
    pub fn category(self) -> Category {
        self.own.unwrap_or(self.inherited)
    }
}

pub(crate) fn check_limit(limit: Option<i64>) -> Result<()> {
    if limit.is_some_and(|ms| ms < 0) { Err(Error::BadLimit) } else { Ok(()) }
}

impl Store {
    /// The category of an app that has none of its own.
    pub fn default_category(&self) -> Result<Category> {
        let s: String = self.conn.query_row("SELECT default_category FROM household", [], |r| r.get(0))?;
        Ok(Category::parse(&s).unwrap_or(Category::Candy))
    }

    pub fn set_default_category(&mut self, category: Category) -> Result<()> {
        self.conn.execute("UPDATE household SET default_category = ?1", [category.as_str()])?;
        Ok(())
    }

    /// How long each profile may spend on a category a day. `None`: no limit.
    pub fn category_limit(&self, category: Category) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT daily_limit_ms FROM category_limit WHERE category = ?1", [category.as_str()], |r| r.get(0))
            .optional()?)
    }

    pub fn set_category_limit(&mut self, category: Category, daily_limit_ms: Option<i64>) -> Result<()> {
        check_limit(daily_limit_ms)?;
        match daily_limit_ms {
            Some(ms) => self.conn.execute(
                "INSERT INTO category_limit (category, daily_limit_ms) VALUES (?1, ?2)
                 ON CONFLICT (category) DO UPDATE SET daily_limit_ms = excluded.daily_limit_ms",
                params![category.as_str(), ms],
            )?,
            None => self.conn.execute("DELETE FROM category_limit WHERE category = ?1", [category.as_str()])?,
        };
        Ok(())
    }

    pub fn app_category(&self, app: &str) -> Result<Choice> {
        let own: Option<Option<String>> = self.conn.query_row("SELECT category FROM app WHERE id = ?1", [app], |r| r.get(0)).optional()?;
        let own = own.ok_or(Error::NoSuchApp)?;
        Ok(Choice { own: parse_column(own), inherited: self.default_category()? })
    }

    /// Sets an app's own category, or with `None` lets it inherit the default.
    pub fn set_app_category(&mut self, app: &str, category: Option<Category>) -> Result<()> {
        let changed = self.conn.execute("UPDATE app SET category = ?2 WHERE id = ?1", params![app, category.map(Category::as_str)])?;
        if changed == 0 { Err(Error::NoSuchApp) } else { Ok(()) }
    }

    pub fn title_category(&self, app: &str, id: &str) -> Result<Choice> {
        let own: Option<Option<String>> =
            self.conn.query_row("SELECT category FROM title WHERE app_id = ?1 AND id = ?2", [app, id], |r| r.get(0)).optional()?;
        let own = own.ok_or(Error::NoSuchTitle)?;
        Ok(Choice { own: parse_column(own), inherited: self.app_category(app)?.category() })
    }

    /// Sets a title's own category, or with `None` lets it inherit its app's.
    pub fn set_title_category(&mut self, app: &str, id: &str, category: Option<Category>) -> Result<()> {
        let changed =
            self.conn.execute("UPDATE title SET category = ?3 WHERE app_id = ?1 AND id = ?2", params![app, id, category.map(Category::as_str)])?;
        if changed == 0 { Err(Error::NoSuchTitle) } else { Ok(()) }
    }

    /// How long a profile spent on a category on a day (`YYYY-MM-DD`, local).
    pub fn category_played_ms(&self, profile: &str, day: &str, category: Category) -> Result<i64> {
        let ms = self
            .conn
            .query_row(
                "SELECT played_ms FROM category_time WHERE profile_id = ?1 AND day = ?2 AND category = ?3",
                [profile, day, category.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ms.unwrap_or(0))
    }

    pub fn add_category_time(&mut self, profile: &str, day: &str, category: Category, ms: i64) -> Result<()> {
        if ms <= 0 {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO category_time (profile_id, day, category, played_ms) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (profile_id, day, category) DO UPDATE SET played_ms = played_ms + excluded.played_ms",
            params![profile, day, category.as_str(), ms],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::{NewProfile, Role, Store, UrlScope};

    use super::*;

    const DAY: &str = "2026-12-20";

    #[test]
    fn a_title_inherits_its_apps_category_which_inherits_the_default() {
        let mut store = Store::open_in_memory().unwrap();
        let app = store.add_app("Retro", UrlScope::of_page("https://retro.example/").unwrap()).unwrap().id;
        store.allow_title(&app, "rom", "Game", None, None).unwrap();
        let both = |store: &Store| (store.app_category(&app).unwrap(), store.title_category(&app, "rom").unwrap());
        let candy = Category::Candy;
        let veggies = Category::Veggies;
        assert_eq!(store.default_category().unwrap(), candy);
        assert_eq!(both(&store), (Choice { own: None, inherited: candy }, Choice { own: None, inherited: candy }));

        store.set_default_category(veggies).unwrap();
        assert_eq!(both(&store), (Choice { own: None, inherited: veggies }, Choice { own: None, inherited: veggies }));

        store.set_app_category(&app, Some(candy)).unwrap();
        assert_eq!(both(&store), (Choice { own: Some(candy), inherited: veggies }, Choice { own: None, inherited: candy }));

        store.set_title_category(&app, "rom", Some(veggies)).unwrap();
        assert_eq!(store.title_category(&app, "rom").unwrap().category(), veggies);
        store.set_title_category(&app, "rom", None).unwrap();
        assert_eq!(store.title_category(&app, "rom").unwrap().category(), candy);

        assert!(matches!(store.set_app_category("nope", None), Err(Error::NoSuchApp)));
        assert!(matches!(store.app_category("nope"), Err(Error::NoSuchApp)));
        assert!(matches!(store.set_title_category(&app, "nope", None), Err(Error::NoSuchTitle)));
        assert!(matches!(store.title_category(&app, "nope"), Err(Error::NoSuchTitle)));
    }

    #[test]
    fn each_category_has_an_optional_limit_and_counts_time_per_profile_per_day() {
        let mut store = Store::open_in_memory().unwrap();
        let new = NewProfile { nickname: "Player 1", color: "#e2552d", avatar: "🦊", role: Role::Kid };
        let profile = store.ensure_profile("browsing-a", &new).unwrap().id;
        assert_eq!(store.category_limit(Category::Candy).unwrap(), None);
        store.set_category_limit(Category::Candy, Some(3_600_000)).unwrap();
        store.set_category_limit(Category::Candy, Some(1_800_000)).unwrap();
        assert_eq!(store.category_limit(Category::Candy).unwrap(), Some(1_800_000));
        assert_eq!(store.category_limit(Category::Veggies).unwrap(), None);
        store.set_category_limit(Category::Candy, None).unwrap();
        assert_eq!(store.category_limit(Category::Candy).unwrap(), None);
        assert!(matches!(store.set_category_limit(Category::Candy, Some(-1)), Err(Error::BadLimit)));

        store.add_category_time(&profile, DAY, Category::Candy, 1_000).unwrap();
        store.add_category_time(&profile, DAY, Category::Candy, 500).unwrap();
        store.add_category_time(&profile, DAY, Category::Veggies, 7).unwrap();
        assert_eq!(store.category_played_ms(&profile, DAY, Category::Candy).unwrap(), 1_500);
        assert_eq!(store.category_played_ms(&profile, DAY, Category::Veggies).unwrap(), 7);
        assert_eq!(store.category_played_ms(&profile, "2026-12-21", Category::Candy).unwrap(), 0);
    }
}
