//! A child's visits on this computer, and the family's time.
//! Contract: docs/specs/family-data.md -> "Time" and "History".

use bounce_history::{Page, Visit};
use rusqlite::{Connection, OptionalExtension, params};

use crate::{Error, Result, Store};

/// Writes the family's time zones over those here. The first must be from the
/// beginning, and each later than the one before.
pub(crate) fn set_zones(conn: &Connection, zones: &[(i64, String)]) -> Result<()> {
    if zones.first().is_none_or(|(from, _)| *from != 0) || !zones.is_sorted_by(|a, b| a.0 < b.0) {
        return Err(Error::BadAnswer);
    }
    conn.execute("DELETE FROM time_zone", [])?;
    for (from, name) in zones {
        conn.execute("INSERT INTO time_zone (from_ms, name) VALUES (?1, ?2)", params![from, name])?;
    }
    Ok(())
}

/// Forgets each page that nothing names, and each site with no page.
pub(crate) fn sweep(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "DELETE FROM page WHERE NOT EXISTS (SELECT 1 FROM visit WHERE page_id = page.id) AND NOT EXISTS (SELECT 1 FROM favorite WHERE page_id = page.id)
           AND NOT EXISTS (SELECT 1 FROM blocked WHERE page_id = page.id) AND NOT EXISTS (SELECT 1 FROM ask WHERE page_id = page.id);
         DELETE FROM site WHERE NOT EXISTS (SELECT 1 FROM page WHERE site_id = site.id);",
    )?;
    Ok(())
}

/// Whether someone is a child of the family, who alone has history.
pub(crate) fn is_child(conn: &Connection, person: i64) -> Result<bool> {
    Ok(conn.query_row("SELECT EXISTS (SELECT 1 FROM person WHERE id = ?1 AND is_child = 1 AND family_person_id IS NOT NULL)", [person], |r| r.get(0))?)
}

/// The number of a person's page, made if it is new, with its latest title.
pub(crate) fn page_of(conn: &Connection, person: i64, page: &Page, title: Option<&str>) -> Result<i64> {
    conn.execute("INSERT INTO site (domain) VALUES (?1) ON CONFLICT DO NOTHING", [&page.site])?;
    let site: i64 = conn.query_row("SELECT id FROM site WHERE domain = ?1", [&page.site], |r| r.get(0))?;
    let find = "SELECT id FROM page WHERE site_id = ?1 AND person_id = ?2 AND ifnull(url, '') = ifnull(?3, '')";
    if let Some(known) = conn.query_row(find, params![site, person, page.url], |r| r.get(0)).optional()? {
        conn.execute("UPDATE page SET title = ?2 WHERE id = ?1 AND ?2 IS NOT NULL AND title IS NOT ?2", params![known, title])?;
        return Ok(known);
    }
    Ok(conn.query_row("INSERT INTO page (person_id, site_id, url, title) VALUES (?1, ?2, ?3, ?4) RETURNING id", params![person, site, page.url, title], |r| r.get(0))?)
}

/// A visit as the server is sent it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnsentVisit {
    pub id: i64,
    /// The family's number for the child.
    pub person: i64,
    pub started_ms: i64,
    pub last_ms: i64,
    pub active_ms: i64,
    pub unshared_ms: i64,
    /// The activity that covers the page, by the family's number for it.
    pub activity: Option<i64>,
    pub candy_ms: i64,
    pub activity_ms: i64,
    pub site: String,
    pub url: Option<String>,
    pub title: Option<String>,
}

/// A visit as it is shown to its child.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeptVisit {
    pub id: i64,
    pub started_ms: i64,
    pub last_ms: i64,
    pub active_ms: i64,
    pub unshared_ms: i64,
    pub site_id: i64,
    pub site: String,
    pub url: Option<String>,
    pub title: Option<String>,
}

impl Store {
    /// Where the family was, from each moment. Empty before this computer joins one.
    pub fn time_zones(&self) -> Result<Vec<(i64, String)>> {
        let mut query = self.conn.prepare("SELECT from_ms, name FROM time_zone ORDER BY from_ms")?;
        let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Takes the server's list. Writes only news.
    pub fn take_time_zones(&mut self, zones: &[(i64, String)]) -> Result<()> {
        if self.time_zones()? == zones {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        set_zones(&tx, zones)?;
        tx.commit()?;
        Ok(())
    }

    /// How far the server's clock was past this computer's, when it last said.
    pub fn clock_ahead_ms(&self) -> Result<i64> {
        Ok(self.conn.query_row("SELECT clock_ahead_ms FROM this_device", [], |r| r.get(0))?)
    }

    pub fn set_clock_ahead_ms(&mut self, ms: i64) -> Result<()> {
        self.conn.execute("UPDATE this_device SET clock_ahead_ms = ?1", [ms])?;
        Ok(())
    }

    /// Keeps a visit as far as it has counted: a new one, or more of the one
    /// kept under `number`. Its number, or `None` if the child is gone.
    pub fn keep_visit(&mut self, visit: &Visit, number: Option<i64>) -> Result<Option<i64>> {
        let tx = self.conn.transaction()?;
        if !is_child(&tx, visit.person)? {
            return Ok(None);
        }
        let page = page_of(&tx, visit.person, &visit.page, visit.title.as_deref())?;
        let number = match number {
            Some(number) => tx
                .query_row(
                    "UPDATE visit SET last_ms = ?2, active_ms = ?3, unshared_ms = ?4, candy_ms = ?5, activity_ms = ?6 WHERE id = ?1 RETURNING id",
                    params![number, visit.last_ms, visit.active_ms, visit.unshared_ms, visit.candy_ms, visit.activity_ms],
                    |r| r.get(0),
                )
                .optional()?,
            // An adult may just have deleted the activity.
            None => Some(tx.query_row(
                "INSERT INTO visit (person_id, started_ms, page_id, activity_id, last_ms, active_ms, unshared_ms, candy_ms, activity_ms)
                 VALUES (?1, ?2, ?3, (SELECT id FROM activity WHERE id = ?4), ?5, ?6, ?7, ?8, ?9) RETURNING id",
                params![visit.person, visit.started_ms, page, visit.toward.activity, visit.last_ms, visit.active_ms, visit.unshared_ms, visit.candy_ms, visit.activity_ms],
                |r| r.get(0),
            )?),
        };
        tx.commit()?;
        Ok(number)
    }

    /// A child's visits on this computer, newest first, from before one's start and number.
    pub fn visits(&self, person: i64, before: Option<(i64, i64)>, most: usize) -> Result<Vec<KeptVisit>> {
        let (started_ms, id) = before.unwrap_or((i64::MAX, 0));
        self.kept("(started_ms, visit.id) < (?2, ?3) ORDER BY started_ms DESC, visit.id DESC LIMIT ?4", params![person, started_ms, id, most as i64])
    }

    /// A child's visits on this computer that began at a moment or later.
    pub fn visits_since(&self, person: i64, from_ms: i64) -> Result<Vec<KeptVisit>> {
        self.kept("started_ms >= ?2", params![person, from_ms])
    }

    fn kept(&self, which: &str, params: &[&dyn rusqlite::ToSql]) -> Result<Vec<KeptVisit>> {
        let mut query = self.conn.prepare(&format!(
            "SELECT visit.id, started_ms, last_ms, active_ms, unshared_ms, site.id, domain, url, title
             FROM visit JOIN page ON page.id = page_id JOIN site ON site.id = site_id WHERE visit.person_id = ?1 AND {which}"
        ))?;
        let rows = query.query_map(params, |r| {
            Ok(KeptVisit {
                id: r.get(0)?,
                started_ms: r.get(1)?,
                last_ms: r.get(2)?,
                active_ms: r.get(3)?,
                unshared_ms: r.get(4)?,
                site_id: r.get(5)?,
                site: r.get(6)?,
                url: r.get(7)?,
                title: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Visits with time the server has not been sent, oldest first.
    pub fn unsent_visits(&self, most: usize) -> Result<Vec<UnsentVisit>> {
        let mut query = self.conn.prepare(
            "SELECT visit.id, person.family_person_id, started_ms, last_ms, active_ms, unshared_ms, domain, url, title, activity_id, candy_ms, activity_ms
             FROM visit JOIN person ON person.id = visit.person_id JOIN page ON page.id = page_id JOIN site ON site.id = site_id
             WHERE active_ms > sent_ms AND family_person_id IS NOT NULL ORDER BY visit.id LIMIT ?1",
        )?;
        let rows = query.query_map([most as i64], |r| {
            Ok(UnsentVisit {
                id: r.get(0)?,
                person: r.get(1)?,
                started_ms: r.get(2)?,
                last_ms: r.get(3)?,
                active_ms: r.get(4)?,
                unshared_ms: r.get(5)?,
                site: r.get(6)?,
                url: r.get(7)?,
                title: r.get(8)?,
                activity: r.get(9)?,
                candy_ms: r.get(10)?,
                activity_ms: r.get(11)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Marks each visit sent as far as it was, which may be less than it has counted since.
    pub fn sent_visits(&mut self, sent: &[UnsentVisit]) -> Result<()> {
        let tx = self.conn.transaction()?;
        for visit in sent {
            tx.execute("UPDATE visit SET sent_ms = max(sent_ms, ?2) WHERE id = ?1", [visit.id, visit.active_ms])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Forgets every visit that began before a moment, every page blocked
    /// before it, and what only they named.
    pub fn forget_visits(&mut self, before_ms: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        if tx.execute("DELETE FROM visit WHERE started_ms < ?1", [before_ms])? + tx.execute("DELETE FROM blocked WHERE blocked_ms < ?1", [before_ms])? > 0 {
            sweep(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use bounce_history::Toward;

    use super::*;
    use crate::{FamilyPerson, Joined, Membership};

    const ZONE: &str = "America/Los_Angeles";

    fn person(id: i64, is_child: bool) -> FamilyPerson {
        FamilyPerson { id, player_key: [id as u8; 16], is_child, mode: is_child.then_some(bounce_rules::Mode::Adventure), kid_safe: true, name: format!("P{id}"), card_code: None, avatar: "🦉".into(), color: 1, last_changed_ms: 5 }
    }

    /// A family of an adult and two children, by this computer's numbers.
    fn family() -> (Store, [i64; 3]) {
        let mut store = Store::open_in_memory().unwrap();
        let people = vec![person(1, false), person(2, true), person(3, true)];
        store.join(&Joined { membership: Membership { family: 1, device: 1 }, people, keep: vec![], zones: vec![(0, ZONE.into())] }).unwrap();
        let ids = store.people().unwrap().iter().map(|p| p.id).collect::<Vec<_>>().try_into().unwrap();
        (store, ids)
    }

    fn visit(person: i64, url: Option<&str>, started_ms: i64) -> Visit {
        let page = Page { site: "poki.com".into(), url: url.map(Into::into) };
        let toward = Toward { activity: None, is_candy: true };
        Visit { person, page, toward, title: url.map(|_| "Tetris".into()), started_ms, last_ms: started_ms + 5_000, active_ms: 4_000, unshared_ms: 3_000, candy_ms: 3_000, activity_ms: 0 }
    }

    fn count(store: &Store, table: &str) -> i64 {
        store.conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_visit_grows_and_its_page_and_site_are_kept_once() {
        let (mut store, [_, mia, sam]) = family();
        let mut first = visit(mia, Some("https://poki.com/t"), 1_000);
        let number = store.keep_visit(&first, None).unwrap();
        (first.last_ms, first.active_ms, first.title) = (9_000, 8_000, Some("Tetris 2".into()));
        assert_eq!(store.keep_visit(&first, number).unwrap(), number);
        let again = store.keep_visit(&visit(mia, Some("https://poki.com/t"), 1_000), None).unwrap();
        assert_ne!(again, number);
        // One row for a child's sign-in pages, and another child's page is another.
        store.keep_visit(&visit(mia, None, 20_000), None).unwrap();
        store.keep_visit(&visit(mia, None, 30_000), None).unwrap();
        store.keep_visit(&visit(sam, Some("https://poki.com/t"), 1_000), None).unwrap();
        assert_eq!(["site", "page", "visit"].map(|table| count(&store, table)), [1, 3, 5]);
        let kept: (i64, i64, i64) = store.conn.query_row("SELECT last_ms, active_ms, sent_ms FROM visit WHERE id = ?1", [number], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(kept, (9_000, 8_000, 0));
    }

    #[test]
    fn nobody_but_a_child_of_the_family_has_history() {
        let (mut store, [dana, mia, _]) = family();
        assert_eq!(store.keep_visit(&visit(dana, Some("https://poki.com/t"), 1), None).unwrap(), None);
        store.keep_visit(&visit(mia, Some("https://poki.com/t"), 1), None).unwrap();
        // With a child go their visits, pages, and the sites only they were on.
        store.take_people("PC", &[person(1, false), person(3, true)], &[]).unwrap();
        assert_eq!(store.keep_visit(&visit(mia, Some("https://poki.com/t"), 1), Some(1)).unwrap(), None);
        assert_eq!(["site", "page", "visit"].map(|table| count(&store, table)), [0, 0, 0]);
        let mut alone = Store::open_in_memory().unwrap();
        let id = alone.people().unwrap()[0].id;
        assert_eq!(alone.keep_visit(&visit(id, None, 1), None).unwrap(), None);
    }

    #[test]
    fn a_visit_is_sent_until_the_server_has_all_of_it() {
        let (mut store, [_, mia, sam]) = family();
        let mut first = visit(mia, Some("https://poki.com/t"), 1_000);
        let number = store.keep_visit(&first, None).unwrap();
        store.keep_visit(&visit(sam, None, 2_000), None).unwrap();
        let sent = store.unsent_visits(10).unwrap();
        // By the family's number for each child, not this computer's.
        assert_eq!(sent.iter().map(|v| (v.person, v.url.as_deref())).collect::<Vec<_>>(), [(2, Some("https://poki.com/t")), (3, None)]);
        assert_eq!(store.unsent_visits(1).unwrap(), sent[..1]);
        // It counted on while that was on its way.
        (first.last_ms, first.active_ms) = (9_000, 8_000);
        store.keep_visit(&first, number).unwrap();
        store.sent_visits(&sent).unwrap();
        let rest = store.unsent_visits(10).unwrap();
        assert_eq!(rest.iter().map(|v| (v.id, v.active_ms)).collect::<Vec<_>>(), [(sent[0].id, 8_000)]);
        store.sent_visits(&rest).unwrap();
        // A late answer to the first takes nothing back.
        store.sent_visits(&sent).unwrap();
        assert!(store.unsent_visits(10).unwrap().is_empty());
    }

    #[test]
    fn a_childs_visits_are_read_newest_first_and_none_is_skipped() {
        let (mut store, [_, mia, sam]) = family();
        for (n, started_ms) in [1_000, 2_000, 2_000, 3_000].into_iter().enumerate() {
            store.keep_visit(&visit(mia, Some(&format!("https://poki.com/{n}")), started_ms), None).unwrap();
        }
        store.keep_visit(&visit(sam, None, 2_000), None).unwrap();
        let first = store.visits(mia, None, 2).unwrap();
        let last = first.last().unwrap();
        let rest = store.visits(mia, Some((last.started_ms, last.id)), 10).unwrap();
        let urls = |visits: &[KeptVisit]| visits.iter().map(|v| v.url.clone().unwrap()).collect::<Vec<_>>();
        assert_eq!([urls(&first), urls(&rest)].concat(), ["https://poki.com/3", "https://poki.com/2", "https://poki.com/1", "https://poki.com/0"]);
        assert_eq!(store.visits_since(mia, 2_000).unwrap().len(), 3);
    }

    #[test]
    fn old_visits_go_with_the_pages_and_sites_only_they_named() {
        let (mut store, [_, mia, _]) = family();
        store.keep_visit(&visit(mia, Some("https://poki.com/old"), 1_000), None).unwrap();
        store.keep_visit(&visit(mia, Some("https://poki.com/both"), 2_000), None).unwrap();
        store.keep_visit(&visit(mia, Some("https://poki.com/both"), 50_000), None).unwrap();
        store.forget_visits(50_000).unwrap();
        assert_eq!(["site", "page", "visit"].map(|table| count(&store, table)), [1, 1, 1]);
        store.forget_visits(50_001).unwrap();
        assert_eq!(["site", "page", "visit"].map(|table| count(&store, table)), [0, 0, 0]);
    }

    #[test]
    fn the_familys_time_is_the_servers_and_goes_with_the_family() {
        let (mut store, [_, mia, _]) = family();
        assert_eq!(store.time_zones().unwrap(), [(0, ZONE.to_string())]);
        let writes = store.conn.total_changes();
        store.take_time_zones(&[(0, ZONE.into())]).unwrap();
        assert_eq!(store.conn.total_changes(), writes);
        let two = [(0, ZONE.to_string()), (5, "Europe/Paris".to_string())];
        store.take_time_zones(&two).unwrap();
        for bad in [vec![], vec![(1, ZONE.to_string())], vec![two[0].clone(), two[0].clone()]] {
            assert!(matches!(store.take_time_zones(&bad), Err(Error::BadAnswer)));
        }
        assert_eq!(store.time_zones().unwrap(), two);
        store.set_clock_ahead_ms(-40).unwrap();
        assert_eq!(store.clock_ahead_ms().unwrap(), -40);
        store.keep_visit(&visit(mia, None, 1), None).unwrap();
        store.leave().unwrap();
        assert_eq!((store.time_zones().unwrap().len(), store.clock_ahead_ms().unwrap(), count(&store, "site"), count(&store, "visit")), (0, 0, 0, 0));
    }
}
