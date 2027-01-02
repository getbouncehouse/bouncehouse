//! What the family's children may open, as the server last gave it: the
//! activities, the blocks and the limits, which only an adult's phone writes,
//! and with them what the children starred and asked for.
//! Contract: docs/specs/family-data.md -> "Playroom and Adventure".

use std::collections::{HashMap, HashSet};

use bounce_history::Page;
use bounce_limits::Extra;
use bounce_rules::{Activity, Block, Place, Rules};
use rusqlite::params;

use crate::history::{page_of, sweep};
use crate::limits::{self, FamilyBedtime, FamilyLimit, TimeAsk};
use crate::{Result, Store};

/// Every rule of the family, as the server gives them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FamilyRules {
    pub version: i64,
    pub activities: Vec<FamilyActivity>,
    pub blocks: Vec<FamilyBlock>,
    /// By the family's number for the child.
    pub favorites: Vec<(i64, Favorite)>,
    pub asks: Vec<(i64, Ask)>,
    /// Each child's last ask for more time today.
    pub time_asks: Vec<(i64, TimeAsk)>,
    pub limits: Vec<FamilyLimit>,
    pub bedtimes: Vec<FamilyBedtime>,
    /// The weekend days: 1 for Sunday, 2 for Monday, to 64.
    pub weekend: u8,
    /// The last extra time of each child who was given any.
    pub extra: Vec<(i64, Extra)>,
}

/// A page a child starred.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Favorite {
    pub page: Page,
    pub title: Option<String>,
}

/// A page a child asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ask {
    pub id: i64,
    pub page: Page,
    pub asked_ms: i64,
    /// `None`: no adult has answered.
    pub is_allowed: Option<bool>,
    /// What the adult wrote with a no.
    pub message: Option<String>,
    /// What that adult is called. `None`: nobody answered, or they left the family.
    pub said_by: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FamilyActivity {
    pub id: i64,
    pub name: String,
    pub start_url: String,
    pub places: Vec<String>,
    pub is_candy: bool,
    /// The family's numbers for the children who have it. `None`: every child.
    pub children: Option<Vec<i64>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FamilyBlock {
    pub id: i64,
    /// The family's number for the child. `None`: every child.
    pub person: Option<i64>,
    pub place: String,
    pub message: Option<String>,
    /// What the adult who blocked it is called.
    pub said_by: Option<String>,
}

impl Store {
    /// The version of the rules here, by which the server tells whether they are news.
    pub fn rules_version(&self) -> Result<i64> {
        Ok(self.conn.query_row("SELECT rules_version FROM this_device", [], |r| r.get(0))?)
    }

    /// Takes the server's rules in place of those here. One for a child this
    /// computer does not have is for nobody here.
    pub fn take_rules(&mut self, rules: &FamilyRules) -> Result<()> {
        let here: HashMap<i64, i64> = self.people()?.iter().filter(|p| p.is_child).filter_map(|p| Some((p.family_id?, p.id))).collect();
        let tx = self.conn.transaction()?;
        // An activity or a block that stays is not deleted, as what was blocked names it.
        for (table, listed) in [("activity", rules.activities.iter().map(|a| a.id).collect::<HashSet<_>>()), ("block", rules.blocks.iter().map(|b| b.id).collect())] {
            let kept: Vec<i64> = tx.prepare(&format!("SELECT id FROM {table}"))?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            for gone in kept.iter().filter(|id| !listed.contains(id)) {
                tx.execute(&format!("DELETE FROM {table} WHERE id = ?1"), [gone])?;
            }
        }
        tx.execute_batch("DELETE FROM activity_place; DELETE FROM activity_for;")?;
        for FamilyActivity { id, name, start_url, places, is_candy, children } in &rules.activities {
            tx.execute(
                "INSERT INTO activity (id, name, start_url, is_candy) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (id) DO UPDATE SET name = excluded.name, start_url = excluded.start_url, is_candy = excluded.is_candy",
                params![id, name, start_url, is_candy],
            )?;
            for place in places {
                tx.execute("INSERT INTO activity_place (activity_id, place) VALUES (?1, ?2) ON CONFLICT DO NOTHING", params![id, place])?;
            }
            let whose: Vec<Option<i64>> = match children {
                None => vec![None],
                Some(children) => children.iter().filter_map(|child| here.get(child).copied()).map(Some).collect(),
            };
            for person in whose {
                tx.execute("INSERT INTO activity_for (activity_id, person_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING", params![id, person])?;
            }
        }
        for FamilyBlock { id, person, place, message, said_by } in &rules.blocks {
            let person = match person {
                None => None,
                Some(person) => match here.get(person) {
                    Some(here) => Some(here),
                    None => continue,
                },
            };
            tx.execute(
                "INSERT INTO block (id, person_id, place, message, said_by) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (id) DO UPDATE SET person_id = excluded.person_id, place = excluded.place, message = excluded.message, said_by = excluded.said_by",
                params![id, person, place, message, said_by],
            )?;
        }
        limits::take(&tx, rules, &here)?;
        tx.execute_batch("DELETE FROM favorite; DELETE FROM ask;")?;
        for (person, Favorite { page, title }) in &rules.favorites {
            let Some(&person) = here.get(person) else { continue };
            let page = page_of(&tx, person, page, title.as_deref())?;
            tx.execute("INSERT INTO favorite (person_id, page_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING", [person, page])?;
        }
        for (person, Ask { id, page, asked_ms, is_allowed, message, said_by }) in &rules.asks {
            let Some(&person) = here.get(person) else { continue };
            let page = page_of(&tx, person, page, None)?;
            tx.execute(
                "INSERT INTO ask (id, person_id, page_id, asked_ms, is_allowed, message, said_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, person, page, asked_ms, is_allowed, message, said_by],
            )?;
        }
        sweep(&tx)?;
        tx.execute("UPDATE this_device SET rules_version = ?1", [rules.version])?;
        tx.commit()?;
        Ok(())
    }

    /// Every rule that is about one person: none, for anyone but a child.
    pub fn rules(&self, person: i64) -> Result<Rules> {
        if !self.person(person)?.is_child {
            return Ok(Rules::default());
        }
        let mut query = self.conn.prepare(
            "SELECT id, name, start_url, max(person_id IS NOT NULL), is_candy FROM activity JOIN activity_for ON activity_id = id
             WHERE person_id IS NULL OR person_id = ?1 GROUP BY id ORDER BY id",
        )?;
        let rows = query.query_map([person], |r| Ok(Activity { id: r.get(0)?, name: r.get(1)?, start_url: r.get(2)?, places: vec![], is_candy: r.get(4)?, is_own: r.get(3)? }))?;
        let mut activities: Vec<Activity> = rows.collect::<rusqlite::Result<_>>()?;
        let mut query = self.conn.prepare("SELECT place FROM activity_place WHERE activity_id = ?1 ORDER BY place")?;
        for activity in &mut activities {
            let places: Vec<String> = query.query_map([activity.id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            activity.places = places.iter().filter_map(|place| Place::parse(place)).collect();
        }
        let mut query = self.conn.prepare("SELECT id, place, message, said_by, person_id IS NOT NULL FROM block WHERE person_id IS NULL OR person_id = ?1 ORDER BY id")?;
        let rows = query.query_map([person], |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
        let mut blocks = vec![];
        for row in rows {
            let (id, place, message, said_by, is_own) = row?;
            blocks.extend(Place::parse(&place).map(|place| Block { id, place, message, said_by, is_own }));
        }
        Ok(Rules { activities, blocks })
    }

    /// The pages a child starred, by name.
    pub fn favorites(&self, person: i64) -> Result<Vec<Favorite>> {
        let mut query = self.conn.prepare(
            "SELECT domain, url, title FROM favorite JOIN page ON page.id = page_id JOIN site ON site.id = site_id
             WHERE favorite.person_id = ?1 ORDER BY ifnull(title, domain) COLLATE NOCASE, page.id",
        )?;
        let rows = query.query_map([person], |r| Ok(Favorite { page: Page { site: r.get(0)?, url: r.get(1)? }, title: r.get(2)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The pages a child asked for, newest first.
    pub fn asks(&self, person: i64) -> Result<Vec<Ask>> {
        let mut query = self.conn.prepare(
            "SELECT ask.id, domain, url, asked_ms, is_allowed, message, said_by FROM ask JOIN page ON page.id = page_id JOIN site ON site.id = site_id
             WHERE ask.person_id = ?1 ORDER BY ask.id DESC",
        )?;
        let rows = query.query_map([person], |r| {
            Ok(Ask { id: r.get(0)?, page: Page { site: r.get(1)?, url: r.get(2)? }, asked_ms: r.get(3)?, is_allowed: r.get(4)?, message: r.get(5)?, said_by: r.get(6)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Forgets each ask made before a moment, with the page only it named.
    pub fn forget_asks(&mut self, before_ms: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        if tx.execute("DELETE FROM ask WHERE asked_ms < ?1", [before_ms])? > 0 {
            sweep(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use bounce_rules::Mode;

    use super::*;
    use crate::{FamilyPerson, Joined, Membership};

    fn person(id: i64, is_child: bool) -> FamilyPerson {
        FamilyPerson { id, player_key: [id as u8; 16], is_child, mode: is_child.then_some(Mode::Playroom), kid_safe: true, name: format!("P{id}"), card_code: None, avatar: "🦉".into(), color: 1, last_changed_ms: 5 }
    }

    /// A family of an adult and two children, by this computer's numbers, which are not the family's.
    fn family() -> (Store, [i64; 3]) {
        let mut store = Store::open_in_memory().unwrap();
        let people = vec![person(1, false), person(2, true), person(3, true)];
        store.join(&Joined { membership: Membership { family: 1, device: 1 }, people, keep: vec![], zones: vec![(0, "UTC".into())] }).unwrap();
        let ids: [i64; 3] = store.people().unwrap().iter().map(|p| p.id).collect::<Vec<_>>().try_into().unwrap();
        assert_ne!(ids, [1, 2, 3]);
        (store, ids)
    }

    fn activity(id: i64, place: &str, children: Option<Vec<i64>>) -> FamilyActivity {
        FamilyActivity { id, name: format!("A{id}"), start_url: format!("https://{place}"), places: vec![place.into()], is_candy: true, children }
    }

    fn block(id: i64, person: Option<i64>, place: &str) -> FamilyBlock {
        FamilyBlock { id, person, place: place.into(), message: Some(format!("B{id}")), said_by: Some("Dana".into()) }
    }

    fn names(rules: &Rules) -> (Vec<(&str, bool)>, Vec<(&str, bool)>) {
        (rules.activities.iter().map(|a| (a.name.as_str(), a.is_own)).collect(), rules.blocks.iter().map(|b| (b.message.as_deref().unwrap(), b.is_own)).collect())
    }

    #[test]
    fn a_child_has_the_rules_for_them_and_for_every_child() {
        let (mut store, [dana, mia, sam]) = family();
        assert_eq!(store.rules_version().unwrap(), 0);
        let rules = FamilyRules {
            version: 4,
            activities: vec![activity(1, "a.example", None), activity(2, "b.example", Some(vec![2])), activity(3, "c.example", Some(vec![])), activity(4, "d.example", Some(vec![9, 3]))],
            blocks: vec![block(1, None, "x.example"), block(2, Some(3), "y.example"), block(3, Some(9), "z.example")],
            ..Default::default()
        };
        store.take_rules(&rules).unwrap();
        assert_eq!(store.rules_version().unwrap(), 4);
        assert_eq!(names(&store.rules(mia).unwrap()), (vec![("A1", false), ("A2", true)], vec![("B1", false)]));
        assert_eq!(names(&store.rules(sam).unwrap()), (vec![("A1", false), ("A4", true)], vec![("B1", false), ("B2", true)]));
        assert_eq!(store.rules(mia).unwrap().blocks[0].said_by.as_deref(), Some("Dana"));
        assert_eq!(store.rules(dana).unwrap(), Rules::default());
        assert_eq!(store.rules(mia).unwrap().activities[1].places, [Place::parse("b.example").unwrap()]);
    }

    #[test]
    fn rules_are_taken_whole_and_one_that_stays_is_the_same_one() {
        let (mut store, [_, mia, _]) = family();
        let first = FamilyRules { version: 1, activities: vec![activity(1, "a.example", None), activity(2, "b.example", None)], blocks: vec![block(1, None, "x.example"), block(2, None, "y.example")], ..Default::default() };
        store.take_rules(&first).unwrap();
        store.conn.execute_batch(
            "INSERT INTO site (id, domain) VALUES (1, 'x.example'); INSERT INTO page (id, person_id, site_id) SELECT 1, id, 1 FROM person WHERE family_person_id = 2;
             INSERT INTO blocked (person_id, blocked_ms, page_id, activity_id, block_id, reason, times) SELECT person_id, 1, 1, activity.id, activity.id, 2, 1 FROM page JOIN activity;",
        ).unwrap();
        store.take_rules(&FamilyRules { version: 2, activities: vec![activity(2, "c.example", None)], blocks: vec![block(2, None, "z.example")], ..Default::default() }).unwrap();
        let rules = store.rules(mia).unwrap();
        assert_eq!((names(&rules), &rules.activities[0].places), ((vec![("A2", false)], vec![("B2", false)]), &vec![Place::parse("c.example").unwrap()]));
        let named: Vec<(Option<i64>, Option<i64>)> = store.conn.prepare("SELECT activity_id, block_id FROM blocked ORDER BY id").unwrap().query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        assert_eq!(named, [(None, None), (Some(2), Some(2))]);
    }

    #[test]
    fn a_place_this_app_cannot_read_leaves_the_rest() {
        let (mut store, [_, mia, _]) = family();
        let mut odd = activity(1, "a.example", None);
        odd.places.insert(0, "a b".into());
        store.take_rules(&FamilyRules { version: 1, activities: vec![odd], blocks: vec![block(1, None, "ftp://x"), block(2, None, "x.example")], ..Default::default() }).unwrap();
        let rules = store.rules(mia).unwrap();
        assert_eq!((rules.activities[0].places.len(), names(&rules).1), (1, vec![("B2", false)]));
    }

    #[test]
    fn the_rules_go_with_the_family_and_a_childs_own_with_the_child() {
        let (mut store, [_, mia, _]) = family();
        store.take_rules(&FamilyRules { version: 3, activities: vec![activity(1, "a.example", Some(vec![2, 3]))], blocks: vec![block(1, Some(3), "x.example")], ..Default::default() }).unwrap();
        store.take_people("PC", &[person(1, false), person(2, true)], &[]).unwrap();
        assert_eq!(names(&store.rules(mia).unwrap()), (vec![("A1", true)], vec![]));
        let count = |store: &Store| store.conn.query_row("SELECT (SELECT count(*) FROM activity), (SELECT count(*) FROM block)", [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).unwrap();
        assert_eq!(count(&store), (1, 0));
        store.leave().unwrap();
        assert_eq!((count(&store), store.rules_version().unwrap()), ((0, 0), 0));
    }

    #[test]
    fn a_childs_favorites_and_asks_come_with_the_rules_and_leave_no_page_behind() {
        let (mut store, [_, mia, leo]) = family();
        let page = |n: i64| Page { site: "a.example".into(), url: Some(format!("https://a.example/{n}")) };
        let favorite = |n: i64, title: &str| Favorite { page: page(n), title: Some(title.into()) };
        let ask = |id: i64, is_allowed: Option<bool>| Ask { id, page: page(id), asked_ms: id * 1_000, is_allowed, message: is_allowed.map(|_| "Later".into()), said_by: is_allowed.map(|_| "Dana".into()) };
        let taken = FamilyRules {
            version: 1,
            favorites: vec![(2, favorite(1, "b")), (2, favorite(2, "A")), (3, favorite(1, "c")), (9, favorite(3, "gone"))],
            asks: vec![(2, ask(1, Some(false))), (2, ask(2, None)), (9, ask(3, None))],
            ..Default::default()
        };
        store.take_rules(&taken).unwrap();
        // Another time is the same.
        store.take_rules(&taken).unwrap();
        assert_eq!((store.favorites(mia).unwrap(), store.favorites(leo).unwrap()), (vec![favorite(2, "A"), favorite(1, "b")], vec![favorite(1, "c")]));
        assert_eq!((store.asks(mia).unwrap(), store.asks(leo).unwrap()), (vec![ask(2, None), ask(1, Some(false))], vec![]));
        store.take_rules(&FamilyRules { version: 2, asks: taken.asks, ..Default::default() }).unwrap();
        let pages = |store: &Store| store.conn.query_row("SELECT count(*) FROM page", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((store.favorites(mia).unwrap(), pages(&store)), (vec![], 2));
        store.forget_asks(2_000).unwrap();
        assert_eq!((store.asks(mia).unwrap(), pages(&store)), (vec![ask(2, None)], 1));
    }
}
