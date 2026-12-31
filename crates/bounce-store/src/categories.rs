//! Categories: everything a parent allows is candy or veggies, by its own
//! choice or by what it inherits (a title from its app, an app from the
//! computer's default), and each category may have a daily limit per person.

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

    /// What the store's columns hold.
    pub(crate) fn number(self) -> i64 {
        match self {
            Category::Candy => 1,
            Category::Veggies => 2,
        }
    }
}

pub(crate) fn from_column(number: Option<i64>) -> Option<Category> {
    Category::ALL.into_iter().find(|c| Some(c.number()) == number)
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
        let number: i64 = self.conn.query_row("SELECT default_category FROM this_device", [], |r| r.get(0))?;
        Ok(from_column(Some(number)).unwrap_or(Category::Candy))
    }

    pub fn set_default_category(&mut self, category: Category) -> Result<()> {
        self.conn.execute("UPDATE this_device SET default_category = ?1", [category.number()])?;
        Ok(())
    }

    /// How long each person may spend on a category a day. `None`: no limit.
    pub fn category_limit(&self, category: Category) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT daily_limit_ms FROM category_limit WHERE category = ?1", [category.number()], |r| r.get(0))
            .optional()?)
    }

    pub fn set_category_limit(&mut self, category: Category, daily_limit_ms: Option<i64>) -> Result<()> {
        check_limit(daily_limit_ms)?;
        match daily_limit_ms {
            Some(ms) => self.conn.execute(
                "INSERT INTO category_limit (category, daily_limit_ms) VALUES (?1, ?2)
                 ON CONFLICT (category) DO UPDATE SET daily_limit_ms = excluded.daily_limit_ms",
                params![category.number(), ms],
            )?,
            None => self.conn.execute("DELETE FROM category_limit WHERE category = ?1", [category.number()])?,
        };
        Ok(())
    }

    pub fn app_category(&self, app: i64) -> Result<Choice> {
        let own: Option<Option<i64>> = self.conn.query_row("SELECT category FROM app WHERE id = ?1", [app], |r| r.get(0)).optional()?;
        let own = own.ok_or(Error::NoSuchApp)?;
        Ok(Choice { own: from_column(own), inherited: self.default_category()? })
    }

    /// Sets an app's own category, or with `None` lets it inherit the default.
    pub fn set_app_category(&mut self, app: i64, category: Option<Category>) -> Result<()> {
        let changed = self.conn.execute("UPDATE app SET category = ?2 WHERE id = ?1", params![app, category.map(Category::number)])?;
        if changed == 0 { Err(Error::NoSuchApp) } else { Ok(()) }
    }

    pub fn title_category(&self, app: i64, id: &str) -> Result<Choice> {
        let own: Option<Option<i64>> =
            self.conn.query_row("SELECT category FROM title WHERE app_id = ?1 AND app_title_id = ?2", params![app, id], |r| r.get(0)).optional()?;
        let own = own.ok_or(Error::NoSuchTitle)?;
        Ok(Choice { own: from_column(own), inherited: self.app_category(app)?.category() })
    }

    /// Sets a title's own category, or with `None` lets it inherit its app's.
    pub fn set_title_category(&mut self, app: i64, id: &str, category: Option<Category>) -> Result<()> {
        let changed =
            self.conn.execute("UPDATE title SET category = ?3 WHERE app_id = ?1 AND app_title_id = ?2", params![app, id, category.map(Category::number)])?;
        if changed == 0 { Err(Error::NoSuchTitle) } else { Ok(()) }
    }

    /// How long a person spent on a category on a day, counted in local days since 1970-01-01.
    pub fn category_played_ms(&self, person: i64, day: i64, category: Category) -> Result<i64> {
        let ms = self
            .conn
            .query_row(
                "SELECT ms FROM category_day WHERE person_id = ?1 AND day = ?2 AND category = ?3",
                [person, day, category.number()],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ms.unwrap_or(0))
    }

    /// Adds time on a category for a person on a day. Nothing for a person a
    /// sync has just removed.
    pub fn add_category_time(&mut self, person: i64, day: i64, category: Category, ms: i64) -> Result<()> {
        if ms <= 0 {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO category_day (person_id, day, category, ms)
             SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM person WHERE id = ?1)
             ON CONFLICT (person_id, category, day) DO UPDATE SET ms = ms + excluded.ms",
            params![person, day, category.number(), ms],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::{Store, UrlScope};

    use super::*;

    const DAY: i64 = 20_807;

    #[test]
    fn a_title_inherits_its_apps_category_which_inherits_the_default() {
        let mut store = Store::open_in_memory().unwrap();
        let app = store.add_app("Retro", UrlScope::of_page("https://retro.example/").unwrap()).unwrap().id;
        store.allow_title(app, "rom", "Game", None, None).unwrap();
        let both = |store: &Store| (store.app_category(app).unwrap(), store.title_category(app, "rom").unwrap());
        let candy = Category::Candy;
        let veggies = Category::Veggies;
        assert_eq!(store.default_category().unwrap(), candy);
        assert_eq!(both(&store), (Choice { own: None, inherited: candy }, Choice { own: None, inherited: candy }));

        store.set_default_category(veggies).unwrap();
        assert_eq!(both(&store), (Choice { own: None, inherited: veggies }, Choice { own: None, inherited: veggies }));

        store.set_app_category(app, Some(candy)).unwrap();
        assert_eq!(both(&store), (Choice { own: Some(candy), inherited: veggies }, Choice { own: None, inherited: candy }));

        store.set_title_category(app, "rom", Some(veggies)).unwrap();
        assert_eq!(store.title_category(app, "rom").unwrap().category(), veggies);
        store.set_title_category(app, "rom", None).unwrap();
        assert_eq!(store.title_category(app, "rom").unwrap().category(), candy);

        assert!(matches!(store.set_app_category(99, None), Err(Error::NoSuchApp)));
        assert!(matches!(store.app_category(99), Err(Error::NoSuchApp)));
        assert!(matches!(store.set_title_category(app, "nope", None), Err(Error::NoSuchTitle)));
        assert!(matches!(store.title_category(app, "nope"), Err(Error::NoSuchTitle)));
    }

    #[test]
    fn each_category_has_an_optional_limit_and_counts_time_per_person_per_day() {
        let mut store = Store::open_in_memory().unwrap();
        let person = store.add_person().unwrap().id;
        assert_eq!(store.category_limit(Category::Candy).unwrap(), None);
        store.set_category_limit(Category::Candy, Some(3_600_000)).unwrap();
        store.set_category_limit(Category::Candy, Some(1_800_000)).unwrap();
        assert_eq!(store.category_limit(Category::Candy).unwrap(), Some(1_800_000));
        assert_eq!(store.category_limit(Category::Veggies).unwrap(), None);
        store.set_category_limit(Category::Candy, None).unwrap();
        assert_eq!(store.category_limit(Category::Candy).unwrap(), None);
        assert!(matches!(store.set_category_limit(Category::Candy, Some(-1)), Err(Error::BadLimit)));

        store.add_category_time(person, DAY, Category::Candy, 1_000).unwrap();
        store.add_category_time(person, DAY, Category::Candy, 500).unwrap();
        store.add_category_time(person, DAY, Category::Veggies, 7).unwrap();
        assert_eq!(store.category_played_ms(person, DAY, Category::Candy).unwrap(), 1_500);
        assert_eq!(store.category_played_ms(person, DAY, Category::Veggies).unwrap(), 7);
        assert_eq!(store.category_played_ms(person, DAY + 1, Category::Candy).unwrap(), 0);
    }
}
