//! The pages a child was kept from on this computer.
//! Contract: docs/specs/family-data.md -> "Blocked pages".

use bounce_history::Page;
use rusqlite::{OptionalExtension, params};

use crate::history::{is_child, page_of};
use crate::{Result, Store};

/// The same page again within this long is counted, and is not another.
const AGAIN_MS: i64 = 10 * 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// In Playroom, and no rule names it.
    Unnamed,
    /// An adult's block, by the family's number for it.
    Block(i64),
    KidSafe,
}

impl Reason {
    /// As the store and the server number it.
    fn number(self) -> i64 {
        match self {
            Reason::Unnamed => 1,
            Reason::Block(_) => 2,
            Reason::KidSafe => 3,
        }
    }
}

/// A page that did not open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlockedPage {
    pub person: i64,
    pub at_ms: i64,
    pub page: Page,
    /// The activity the child was in, by the family's number for it.
    pub activity: Option<i64>,
    pub reason: Reason,
}

/// A blocked page, for the child to read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeptBlocked {
    pub id: i64,
    pub at_ms: i64,
    pub page: Page,
    /// The name of the activity the child was in, if it is still there.
    pub activity: Option<String>,
    pub reason: i64,
    pub times: i64,
}

/// A blocked page as the server is sent it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnsentBlocked {
    pub id: i64,
    /// The family's number for the child.
    pub person: i64,
    pub at_ms: i64,
    pub site: String,
    pub url: Option<String>,
    pub activity: Option<i64>,
    pub reason: i64,
    pub block: Option<i64>,
    pub times: i64,
}

impl Store {
    /// Keeps a blocked page, or counts it again. Nothing, for anyone but a child of the family.
    pub fn keep_blocked(&mut self, blocked: &BlockedPage) -> Result<()> {
        let BlockedPage { person, at_ms, ref page, activity, reason } = *blocked;
        let tx = self.conn.transaction()?;
        if !is_child(&tx, person)? {
            return Ok(());
        }
        let page = page_of(&tx, person, page, None)?;
        let again: Option<i64> = tx
            .query_row(
                "SELECT id FROM blocked WHERE person_id = ?1 AND page_id = ?2 AND reason = ?3 AND blocked_ms > ?4 AND blocked_ms <= ?5 ORDER BY blocked_ms DESC LIMIT 1",
                params![person, page, reason.number(), at_ms - AGAIN_MS, at_ms],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = again {
            tx.execute("UPDATE blocked SET times = times + 1 WHERE id = ?1", [id])?;
        } else {
            let block = if let Reason::Block(id) = reason { Some(id) } else { None };
            // A rule may have gone since it was read.
            tx.execute(
                "INSERT INTO blocked (person_id, blocked_ms, page_id, activity_id, reason, block_id, times)
                 VALUES (?1, ?2, ?3, (SELECT id FROM activity WHERE id = ?4), ?5, (SELECT id FROM block WHERE id = ?6), 1)",
                params![person, at_ms, page, activity, reason.number(), block],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// What a child was kept from here, newest first, from before the page
    /// of a moment and number.
    pub fn blocked(&self, person: i64, before: Option<(i64, i64)>, most: usize) -> Result<Vec<KeptBlocked>> {
        let (at_ms, id) = before.unwrap_or((i64::MAX, 0));
        let mut query = self.conn.prepare(
            "SELECT blocked.id, blocked_ms, domain, url, activity.name, reason, times
             FROM blocked JOIN page ON page.id = page_id JOIN site ON site.id = site_id LEFT JOIN activity ON activity.id = activity_id
             WHERE blocked.person_id = ?1 AND (blocked_ms, blocked.id) < (?2, ?3) ORDER BY blocked_ms DESC, blocked.id DESC LIMIT ?4",
        )?;
        let rows = query.query_map(params![person, at_ms, id, most as i64], |r| {
            Ok(KeptBlocked { id: r.get(0)?, at_ms: r.get(1)?, page: Page { site: r.get(2)?, url: r.get(3)? }, activity: r.get(4)?, reason: r.get(5)?, times: r.get(6)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Blocked pages the server has not been sent, or not as many times, oldest first.
    pub fn unsent_blocked(&self, most: usize) -> Result<Vec<UnsentBlocked>> {
        let mut query = self.conn.prepare(
            "SELECT blocked.id, family_person_id, blocked_ms, domain, url, activity_id, reason, block_id, times
             FROM blocked JOIN person ON person.id = blocked.person_id JOIN page ON page.id = page_id JOIN site ON site.id = site_id
             WHERE times > sent_times AND family_person_id IS NOT NULL ORDER BY blocked.id LIMIT ?1",
        )?;
        let rows = query.query_map([most as i64], |r| {
            Ok(UnsentBlocked {
                id: r.get(0)?,
                person: r.get(1)?,
                at_ms: r.get(2)?,
                site: r.get(3)?,
                url: r.get(4)?,
                activity: r.get(5)?,
                reason: r.get(6)?,
                block: r.get(7)?,
                times: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Marks each sent as many times as it was, which may be fewer than now.
    pub fn sent_blocked(&mut self, sent: &[UnsentBlocked]) -> Result<()> {
        let tx = self.conn.transaction()?;
        for one in sent {
            tx.execute("UPDATE blocked SET sent_times = max(sent_times, ?2) WHERE id = ?1", [one.id, one.times])?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use bounce_rules::Mode;

    use super::*;
    use crate::{FamilyBlock, FamilyPerson, FamilyRules, Joined, Membership};

    fn person(id: i64, is_child: bool) -> FamilyPerson {
        FamilyPerson { id, player_key: [id as u8; 16], is_child, mode: is_child.then_some(Mode::Playroom), kid_safe: true, name: format!("P{id}"), card_code: None, avatar: "🦉".into(), color: 1, last_changed_ms: 5 }
    }

    /// A family of an adult and a child, with one block, numbered 7.
    fn family() -> (Store, [i64; 2]) {
        let mut store = Store::open_in_memory().unwrap();
        let people = vec![person(21, false), person(22, true)];
        store.join(&Joined { membership: Membership { family: 1, device: 1 }, people, keep: vec![], zones: vec![(0, "UTC".into())] }).unwrap();
        store.take_rules(&FamilyRules { version: 1, activities: vec![], blocks: vec![FamilyBlock { id: 7, person: None, place: "roblox.com".into(), message: None, said_by: None }], ..Default::default() }).unwrap();
        let ids = store.people().unwrap().iter().map(|p| p.id).collect::<Vec<_>>().try_into().unwrap();
        (store, ids)
    }

    fn at(person: i64, at_ms: i64, url: &str, reason: Reason) -> BlockedPage {
        BlockedPage { person, at_ms, page: Page { site: "roblox.com".into(), url: Some(url.into()) }, activity: Some(3), reason }
    }

    #[test]
    fn the_same_page_soon_after_is_counted_and_later_is_another() {
        let (mut store, [dana, mia]) = family();
        let (page, other) = ("https://roblox.com/", "https://roblox.com/x");
        for blocked in [
            at(mia, 1_000, page, Reason::Block(7)),
            at(mia, 600_000, page, Reason::Block(7)),
            at(mia, 600_500, other, Reason::Block(7)),
            at(mia, 600_600, page, Reason::KidSafe),
            // Ten minutes from the first, not from the last.
            at(mia, 601_000, page, Reason::Block(7)),
            at(dana, 1_000, page, Reason::Block(7)),
        ] {
            store.keep_blocked(&blocked).unwrap();
        }
        let sent = store.unsent_blocked(10).unwrap();
        assert_eq!(sent.iter().map(|b| (b.at_ms, b.url.as_deref().unwrap(), b.reason, b.times)).collect::<Vec<_>>(), [(1_000, page, 2, 2), (600_500, other, 2, 1), (600_600, page, 3, 1), (601_000, page, 2, 1)]);
        // By the family's numbers, and naming no activity that is gone.
        assert_eq!((sent[0].person, sent[0].block, sent[0].activity, sent[2].block), (22, Some(7), None, None));
    }

    #[test]
    fn what_is_counted_while_it_is_sent_is_sent_again() {
        let (mut store, [_, mia]) = family();
        let page = at(mia, 1_000, "https://roblox.com/", Reason::Unnamed);
        store.keep_blocked(&page).unwrap();
        let sending = store.unsent_blocked(10).unwrap();
        store.keep_blocked(&page).unwrap();
        store.sent_blocked(&sending).unwrap();
        let left = store.unsent_blocked(10).unwrap();
        assert_eq!(left.iter().map(|b| b.times).collect::<Vec<_>>(), [2]);
        store.sent_blocked(&left).unwrap();
        assert_eq!(store.unsent_blocked(10).unwrap(), []);
        // It outlives its rule, and goes when a visit would.
        store.take_rules(&FamilyRules { version: 2, activities: vec![], blocks: vec![], ..Default::default() }).unwrap();
        let count = |store: &Store, table: &str| store.conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap();
        store.forget_visits(1_000).unwrap();
        assert_eq!((count(&store, "blocked"), count(&store, "page")), (1, 1));
        store.forget_visits(1_001).unwrap();
        assert_eq!((count(&store, "blocked"), count(&store, "page"), count(&store, "site")), (0, 0, 0));
    }

    #[test]
    fn a_child_reads_what_was_blocked_newest_first_and_none_is_skipped() {
        let (mut store, [_, mia]) = family();
        for n in 0..5 {
            // Two at one moment.
            store.keep_blocked(&at(mia, (n / 2) * 1_000, &format!("https://roblox.com/{n}"), Reason::Block(7))).unwrap();
        }
        let mut read = vec![];
        let mut before = None;
        loop {
            let some = store.blocked(mia, before, 2).unwrap();
            let Some(last) = some.last() else { break };
            before = Some((last.at_ms, last.id));
            read.extend(some.into_iter().map(|b| b.page.url.unwrap()));
        }
        assert_eq!(read, [4, 3, 2, 1, 0].map(|n| format!("https://roblox.com/{n}")));
    }
}
