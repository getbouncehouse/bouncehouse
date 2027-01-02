//! What a computer keeps of the family it is in, and how it changes: joining
//! one, taking the server's people, and being removed. Talking to the server
//! is the app's. Contract: docs/specs/family-data.md.

use std::collections::{HashMap, HashSet};

use bounce_rules::Mode;
use rusqlite::{Connection, Transaction, params};

use crate::history::{set_zones, sweep};
use crate::{Error, Result, Store, check_avatar, insert_person, normalize_nickname, now_ms, random_key};

/// The family this computer is in, and its number there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Membership {
    pub family: i64,
    pub device: i64,
}

/// A person as the server gives them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FamilyPerson {
    /// The family's number for them.
    pub id: i64,
    pub player_key: [u8; 16],
    pub is_child: bool,
    /// A child's, and nobody else's.
    pub mode: Option<Mode>,
    pub kid_safe: bool,
    pub name: String,
    pub card_code: Option<[u8; 16]>,
    pub avatar: String,
    /// `0xRRGGBB`.
    pub color: i64,
    pub last_changed_ms: i64,
}

/// The server's answer to Finish.
#[derive(Clone, Debug)]
pub struct Joined {
    pub membership: Membership,
    pub people: Vec<FamilyPerson>,
    /// Whose each profile kept was: this computer's number for its person, and
    /// the family's. Every other profile here is deleted.
    pub keep: Vec<(i64, i64)>,
    /// The family's time zones, each from a moment.
    pub zones: Vec<(i64, String)>,
}

/// What tells an adult whose a profile was.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hint {
    /// When a page was last open in it. `None`: never.
    pub played_ms: Option<i64>,
    pub saves: i64,
    /// The sites it spent longest on, and how long.
    pub sites: Vec<(String, i64)>,
}

/// How many sites a hint names.
const HINT_SITES: i64 = 3;

impl Store {
    pub fn membership(&self) -> Result<Option<Membership>> {
        Ok(self.conn.query_row("SELECT family_id, device_id FROM this_device", [], |r| {
            let (family, device): (Option<i64>, Option<i64>) = (r.get(0)?, r.get(1)?);
            Ok(family.zip(device).map(|(family, device)| Membership { family, device }))
        })?)
    }

    /// What this computer is called.
    pub fn device_name(&self) -> Result<String> {
        Ok(self.conn.query_row("SELECT name FROM this_device", [], |r| r.get(0))?)
    }

    /// What an adult chose at Finish, while the server has not answered.
    pub fn joining(&self) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT joining FROM this_device", [], |r| r.get(0))?)
    }

    pub fn set_joining(&mut self, choices: Option<&str>) -> Result<()> {
        self.conn.execute("UPDATE this_device SET joining = ?1", [choices])?;
        Ok(())
    }

    /// Joins the family, all at once or not at all: each profile kept becomes
    /// its person's, with its saves and sign-ins, the rest are deleted,
    /// and every pane goes to "Who's playing?".
    pub fn join(&mut self, joined: &Joined) -> Result<()> {
        check(&joined.people)?;
        let (people, kept): (HashSet<_>, HashSet<_>) = (joined.keep.iter().map(|k| k.1).collect(), joined.keep.iter().map(|k| k.0).collect());
        if people.len() != joined.keep.len() || kept.len() != joined.keep.len() || people.iter().any(|id| !joined.people.iter().any(|p| p.id == *id)) {
            return Err(Error::BadAnswer);
        }
        if self.membership()?.is_some() {
            return Err(Error::BadAnswer);
        }
        let tx = self.conn.transaction()?;
        for (here, person) in &joined.keep {
            tx.execute("UPDATE person SET family_person_id = ?2 WHERE id = ?1", [here, person])?;
        }
        // Deletes the rest: they have no number in the family.
        take(&tx, &joined.people, &HashMap::new())?;
        tx.execute("UPDATE pane SET person_id = NULL", [])?;
        tx.execute("DELETE FROM site_tally", [])?;
        set_zones(&tx, &joined.zones)?;
        tx.execute(
            "UPDATE this_device SET family_id = ?1, device_id = ?2, joining = NULL",
            [joined.membership.family, joined.membership.device],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// When each person's avatar and color last changed, by the family's
    /// number: what a sync sends, and hands back to `take_people`.
    pub fn looks(&self) -> Result<Vec<FamilyLook>> {
        let mut query = self.conn.prepare(
            "SELECT family_person_id, avatar, color, last_changed_ms FROM person WHERE family_person_id IS NOT NULL ORDER BY id",
        )?;
        let rows = query.query_map([], |r| Ok(FamilyLook { id: r.get(0)?, avatar: r.get(1)?, color: r.get(2)?, last_changed_ms: r.get(3)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Takes the server's people as they are, removing those it does not
    /// list. Only a look changed here since `sent` was read stays, for the
    /// next sync to send. True if anyone changed. Writes nothing when nothing
    /// is new, as at almost every sync.
    pub fn take_people(&mut self, name: &str, people: &[FamilyPerson], sent: &[FamilyLook]) -> Result<bool> {
        check(people)?;
        if self.membership()?.is_none() {
            return Err(Error::BadAnswer);
        }
        if self.device_name()? == name && self.family_people()? == as_kept(people) {
            return Ok(false);
        }
        let before = self.people()?;
        let sent = sent.iter().map(|look| (look.id, look.last_changed_ms)).collect();
        let tx = self.conn.transaction()?;
        take(&tx, people, &sent)?;
        tx.execute("UPDATE this_device SET name = ?1", [name])?;
        tx.commit()?;
        Ok(before != self.people()?)
    }

    /// Everyone here in the server's terms, by the family's number.
    fn family_people(&self) -> Result<Vec<FamilyPerson>> {
        let mut query = self.conn.prepare(
            "SELECT ifnull(family_person_id, 0), player_key, is_child, kid_safe, nickname, card_code, avatar, color, last_changed_ms, mode FROM person ORDER BY 1",
        )?;
        let rows = query.query_map([], |r| {
            Ok(FamilyPerson {
                id: r.get(0)?,
                player_key: r.get(1)?,
                is_child: r.get(2)?,
                kid_safe: r.get(3)?,
                name: r.get(4)?,
                card_code: r.get(5)?,
                avatar: r.get(6)?,
                color: r.get(7)?,
                last_changed_ms: r.get(8)?,
                mode: r.get::<_, Option<i64>>(9)?.and_then(Mode::from_number),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// An adult removed this computer: everything of the family goes, its
    /// name is the system's again, and it starts again with a new person,
    /// whose profile has a new identifier, since the old one may still be on
    /// disk.
    pub fn leave(&mut self) -> Result<()> {
        let tx = self.conn.transaction()?;
        // With each person go their entries, their play time, their tally, their visits, what was blocked and their own limits.
        tx.execute_batch(
            "DELETE FROM person; DELETE FROM app; DELETE FROM category_limit; DELETE FROM site; DELETE FROM time_zone; DELETE FROM activity; DELETE FROM block;
             DELETE FROM time_limit; DELETE FROM bedtime; DELETE FROM week;
             UPDATE this_device SET family_id = NULL, device_id = NULL, joining = NULL, default_category = 1, clock_ahead_ms = 0, rules_version = 0, elsewhere_ms = 0;",
        )?;
        tx.execute("UPDATE this_device SET name = ?1", [&self.system_name])?;
        let pilot = insert_person(&tx, random_key())?;
        tx.execute("UPDATE pane SET person_id = ?1", [pilot])?;
        tx.commit()?;
        Ok(())
    }

    /// The profiles of people who are gone, still to be erased.
    pub fn profiles_to_erase(&self) -> Result<Vec<[u8; 16]>> {
        let mut query = self.conn.prepare("SELECT webview_id FROM profile WHERE person_id IS NULL ORDER BY id")?;
        let rows = query.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// That profile is off this computer's disk.
    pub fn profile_erased(&mut self, webview_id: [u8; 16]) -> Result<()> {
        self.conn.execute("DELETE FROM profile WHERE person_id IS NULL AND webview_id = ?1", [webview_id])?;
        Ok(())
    }

    /// Counts time a person had a site open, until this computer joins.
    pub fn tally(&mut self, person: i64, domain: &str, ms: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO site_tally (person_id, domain, ms, last_ms)
             SELECT ?1, ?2, ?3, ?4 FROM this_device
             WHERE family_id IS NULL AND EXISTS (SELECT 1 FROM person WHERE id = ?1)
             ON CONFLICT (person_id, domain) DO UPDATE SET ms = ms + excluded.ms, last_ms = excluded.last_ms",
            params![person, domain, ms, now_ms()],
        )?;
        Ok(())
    }

    /// What tells an adult whose a profile was.
    pub fn hint(&self, person: i64) -> Result<Hint> {
        let one = |query: &str| self.conn.query_row(query, [person], |r| r.get::<_, Option<i64>>(0));
        let played = one("SELECT max(last_ms) FROM site_tally WHERE person_id = ?1")?;
        let saved = one("SELECT max(modified_ms) FROM entry WHERE person_id = ?1")?;
        let saves = one("SELECT count(*) FROM entry WHERE person_id = ?1 AND kind IS NOT NULL")?.unwrap_or(0);
        let mut query = self.conn.prepare("SELECT domain, ms FROM site_tally WHERE person_id = ?1 ORDER BY ms DESC, domain LIMIT ?2")?;
        let sites = query.query_map([person, HINT_SITES], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(Hint { played_ms: played.max(saved), saves, sites })
    }
}

/// A person's avatar and color, by the family's number for them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FamilyLook {
    pub id: i64,
    pub avatar: String,
    pub color: i64,
    pub last_changed_ms: i64,
}

/// Refuses an answer that would leave the store unusable, before any of it is
/// taken: a family has an adult, no two people share a number, and a mode is a child's.
fn check(people: &[FamilyPerson]) -> Result<()> {
    let ids: HashSet<i64> = people.iter().map(|p| p.id).collect();
    let sound = |p: &FamilyPerson| check_avatar(&p.avatar).is_ok() && normalize_nickname(&p.name).is_ok() && (0..=0xff_ffff).contains(&p.color) && p.is_child == p.mode.is_some();
    if ids.len() == people.len() && people.iter().any(|p| !p.is_child) && people.iter().all(sound) { Ok(()) } else { Err(Error::BadAnswer) }
}

/// The server's people as this computer keeps them, by number.
fn as_kept(people: &[FamilyPerson]) -> Vec<FamilyPerson> {
    let one = |p: &FamilyPerson| FamilyPerson { kid_safe: p.is_child || p.kid_safe, card_code: p.card_code.filter(|_| p.is_child), ..p.clone() };
    let mut kept: Vec<_> = people.iter().map(one).collect();
    kept.sort_by_key(|p| p.id);
    kept
}

/// Makes the family's people here be `people`. `sent` holds what was last
/// sent of each look, by the family's number.
fn take(tx: &Transaction<'_>, people: &[FamilyPerson], sent: &HashMap<i64, i64>) -> Result<()> {
    let listed: HashSet<i64> = people.iter().map(|p| p.id).collect();
    let here: Vec<(i64, Option<i64>)> = {
        let mut query = tx.prepare("SELECT id, family_person_id FROM person")?;
        query.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?
    };
    for (id, _) in here.iter().filter(|(_, family)| family.is_none_or(|family| !listed.contains(&family))) {
        tx.execute("DELETE FROM person WHERE id = ?1", [id])?;
        sweep(tx)?;
    }
    // A card moves with its code, which two rows may not share even for a moment.
    tx.execute("UPDATE person SET card_code = NULL", [])?;
    for person in &as_kept(people) {
        let known = here.iter().find(|(_, family)| *family == Some(person.id)).map(|(id, _)| *id);
        let id = match known {
            Some(id) => id,
            None => add(tx, person)?,
        };
        tx.execute(
            "UPDATE person SET player_key = ?2, is_child = ?3, kid_safe = ?4, nickname = ?5, card_code = ?6, mode = ?7 WHERE id = ?1",
            params![id, person.player_key, person.is_child, person.kid_safe, person.name, person.card_code, person.mode.map(Mode::number)],
        )?;
        let changed_ms: i64 = tx.query_row("SELECT last_changed_ms FROM person WHERE id = ?1", [id], |r| r.get(0))?;
        if sent.get(&person.id).is_none_or(|sent| *sent == changed_ms) {
            tx.execute(
                "UPDATE person SET avatar = ?2, color = ?3, last_changed_ms = ?4 WHERE id = ?1",
                params![id, person.avatar, person.color, person.last_changed_ms],
            )?;
        }
    }
    Ok(())
}

/// Adds someone the family has and this computer does not.
fn add(conn: &Connection, person: &FamilyPerson) -> Result<i64> {
    conn.execute(
        "INSERT INTO person (family_person_id, player_key, is_child, mode, nickname, avatar, color, last_changed_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![person.id, person.player_key, person.is_child, person.mode.map(Mode::number), person.name, person.avatar, person.color, person.last_changed_ms],
    )?;
    let id = conn.last_insert_rowid();
    // Never the pilot profile's identifier, even once its person was deleted: it may not be erased yet.
    conn.execute("INSERT INTO profile (person_id, webview_id) VALUES (?1, ?2)", params![id, random_key()])?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{App, Owner, PANES, PILOT_WEBVIEW_ID, PersonEdit, Slot, UrlScope, Value};

    fn person(id: i64, name: &str, is_child: bool) -> FamilyPerson {
        FamilyPerson {
            id,
            player_key: [id as u8; 16],
            is_child,
            mode: is_child.then_some(Mode::Adventure),
            kid_safe: true,
            name: name.into(),
            card_code: None,
            avatar: "🦉".into(),
            color: 0xd18b00,
            last_changed_ms: 5,
        }
    }

    fn family() -> Vec<FamilyPerson> {
        vec![person(1, "Dana", false), person(2, "Mia", true), person(3, "Sam", true)]
    }

    fn save(store: &mut Store, app: &App, owner: Owner, text: &str) {
        store.set(Slot { app: app.id, owner }, "k", &Value::Json(text.into())).unwrap();
    }

    fn saved(store: &Store, app: &App, owner: Owner) -> Option<Value> {
        store.get(Slot { app: app.id, owner }, "k").unwrap()
    }

    /// Player 1 became Dana's, Player 2 Mia's, and Player 3 was deleted.
    fn joined() -> (Store, App, Vec<i64>) {
        let mut store = Store::open_in_memory().unwrap();
        let app = store.add_app("Game", UrlScope::of_page("https://game.example/").unwrap()).unwrap();
        store.add_person().unwrap();
        store.add_person().unwrap();
        let ids: Vec<i64> = store.people().unwrap().iter().map(|p| p.id).collect();
        for id in &ids {
            save(&mut store, &app, Owner::Person(*id), &id.to_string());
            store.tally(*id, "poki.com", 1_000).unwrap();
        }
        save(&mut store, &app, Owner::Shared, "\"all\"");
        store.set_joining(Some("choices")).unwrap();
        let membership = Membership { family: 7, device: 1 };
        store.join(&Joined { membership, people: family(), keep: vec![(ids[0], 1), (ids[1], 2)], zones: vec![(0, "UTC".into())] }).unwrap();
        (store, app, ids)
    }

    #[test]
    fn joining_keeps_what_was_given_and_deletes_the_rest() {
        let (store, app, ids) = joined();
        assert_eq!(store.membership().unwrap(), Some(Membership { family: 7, device: 1 }));
        assert_eq!(store.joining().unwrap(), None);
        let people = store.people().unwrap();
        assert_eq!(people.iter().map(|p| (p.nickname.as_str(), p.is_child, p.family_id)).collect::<Vec<_>>(), [
            ("Dana", false, Some(1)),
            ("Mia", true, Some(2)),
            ("Sam", true, Some(3)),
        ]);
        // Kept, with their saves and their profile; the look and the key are the family's.
        assert_eq!((people[0].id, people[1].id), (ids[0], ids[1]));
        assert_eq!(people[0].webview_id, PILOT_WEBVIEW_ID);
        assert_eq!((people[1].color.as_str(), people[1].player_key), ("#d18b00", [2; 16]));
        assert_eq!(saved(&store, &app, Owner::Person(ids[1])), Some(Value::Json(ids[1].to_string())));
        assert_eq!(saved(&store, &app, Owner::Shared), Some(Value::Json("\"all\"".into())));
        // Deleted, and their profile is waiting to be erased.
        assert_eq!(saved(&store, &app, Owner::Person(ids[2])), None);
        assert_eq!(store.profiles_to_erase().unwrap().len(), 1);
        for pane in 1..=PANES {
            assert_eq!(store.pane_person(pane).unwrap(), None);
        }
        let tallied: i64 = store.conn.query_row("SELECT count(*) FROM site_tally", [], |r| r.get(0)).unwrap();
        assert_eq!(tallied, 0);
    }

    #[test]
    fn an_answer_that_makes_no_sense_changes_nothing() {
        let mut store = Store::open_in_memory().unwrap();
        let before = store.people().unwrap();
        let membership = Membership { family: 7, device: 1 };
        let id = before[0].id;
        let mut twins = family();
        twins[2].id = 2;
        let mut colorless = family();
        colorless[1].color = -1;
        let mut modeless = family();
        modeless[1].mode = None;
        for (people, keep) in [
            (vec![], vec![]),
            (vec![person(2, "Mia", true)], vec![]),
            (twins, vec![]),
            (colorless, vec![]),
            (modeless, vec![]),
            (family(), vec![(id, 9)]),
            (family(), vec![(id, 1), (id, 2)]),
        ] {
            assert!(matches!(store.join(&Joined { membership, people, keep, zones: vec![(0, "UTC".into())] }), Err(Error::BadAnswer)));
        }
        assert_eq!(store.people().unwrap(), before);
        assert_eq!(store.membership().unwrap(), None);
        assert!(matches!(store.take_people("PC", &family(), &[]), Err(Error::BadAnswer)));
    }

    #[test]
    fn a_sync_takes_the_servers_people_as_they_are() {
        let (mut store, app, ids) = joined();
        let sent = store.looks().unwrap();
        let writes = store.conn.total_changes();
        assert!(!store.take_people("test device", &family(), &sent).unwrap());
        assert_eq!(store.conn.total_changes(), writes);
        store.set_pane_person(1, Some(ids[1])).unwrap();
        store.profile_erased(store.profiles_to_erase().unwrap()[0]).unwrap();

        // Mia is gone, Sam has a card, and Leo is new.
        let mut now = family();
        now.remove(1);
        (now[1].card_code, now[1].mode) = (Some([9; 16]), Some(Mode::Playroom));
        now.push(person(4, "Leo", true));
        assert!(store.take_people("Den PC", &now, &sent).unwrap());
        let people = store.people().unwrap();
        assert_eq!(people.iter().map(|p| (p.nickname.as_str(), p.card_code)).collect::<Vec<_>>(), [("Dana", None), ("Sam", Some([9; 16])), ("Leo", None)]);
        assert_eq!(people.iter().map(|p| p.mode).collect::<Vec<_>>(), [None, Some(Mode::Playroom), Some(Mode::Adventure)]);
        assert_eq!(store.pane_person(1).unwrap(), None);
        assert_eq!(saved(&store, &app, Owner::Person(ids[1])), None);
        assert_eq!(store.profiles_to_erase().unwrap().len(), 1);
        assert_eq!(store.device_name().unwrap(), "Den PC");
        // A page's last write does not bring a removed person back.
        let gone = Slot { app: app.id, owner: Owner::Person(ids[1]) };
        assert!(matches!(store.set(gone, "k", &Value::Json("1".into())), Err(Error::NoSuchPerson)));

        // The card moves from Sam to Leo in one answer.
        now[1].card_code = None;
        now[2].card_code = Some([9; 16]);
        store.take_people("Den PC", &now, &sent).unwrap();
        assert_eq!(store.people().unwrap()[2].card_code, Some([9; 16]));
    }

    #[test]
    fn a_look_changed_while_a_sync_was_out_is_kept_for_the_next() {
        let (mut store, _, ids) = joined();
        let frog = |store: &mut Store| store.edit_person(ids[0], PersonEdit { avatar: Some("🐸"), ..Default::default() }, now_ms()).unwrap();
        let sent = store.looks().unwrap();
        frog(&mut store);
        store.take_people("PC", &family(), &sent).unwrap();
        assert_eq!(store.people().unwrap()[0].avatar, "🐸");
        // Sent, and answered with another computer's later one: that one stands.
        let sent = store.looks().unwrap();
        assert_eq!(sent[0].avatar, "🐸");
        store.take_people("PC", &family(), &sent).unwrap();
        assert_eq!(store.people().unwrap()[0].avatar, "🦉");
    }

    #[test]
    fn in_a_family_the_phone_decides_names_kid_safe_and_who_there_is() {
        let (mut store, _, ids) = joined();
        assert!(matches!(store.add_person(), Err(Error::OnThePhone)));
        assert!(matches!(store.set_kid_safe(ids[0], false), Err(Error::OnThePhone)));
        assert!(matches!(store.edit_person(ids[0], PersonEdit { nickname: Some("X"), ..Default::default() }, now_ms()), Err(Error::OnThePhone)));
        // Nor is anyone's browsing tallied any more.
        store.tally(ids[0], "poki.com", 1_000).unwrap();
        assert_eq!(store.hint(ids[0]).unwrap().sites, []);
    }

    #[test]
    fn a_removed_computer_forgets_the_family_and_starts_again() {
        let (mut store, _, _) = joined();
        store.set_category_limit(crate::Category::Candy, Some(1)).unwrap();
        store.take_people("Den PC", &family(), &[]).unwrap();
        store.leave().unwrap();
        assert_eq!(store.membership().unwrap(), None);
        // Called what the system calls it again, not what the family did.
        assert_eq!(store.device_name().unwrap(), "test device");
        let people = store.people().unwrap();
        assert_eq!(people.len(), 1);
        assert_eq!((people[0].nickname.as_str(), people[0].family_id), ("Player 1", None));
        assert_ne!(people[0].webview_id, PILOT_WEBVIEW_ID);
        assert_eq!(store.pane_person(1).unwrap(), Some(people[0].id));
        assert!(store.apps().unwrap().is_empty());
        assert_eq!(store.category_limit(crate::Category::Candy).unwrap(), None);
        // The deleted one's, and the family's three.
        assert_eq!(store.profiles_to_erase().unwrap().len(), 4);
        let entries: i64 = store.conn.query_row("SELECT count(*) FROM entry", [], |r| r.get(0)).unwrap();
        assert_eq!(entries, 0);
    }

    #[test]
    fn a_hint_says_when_what_was_saved_and_where_the_time_went() {
        let mut store = Store::open_in_memory().unwrap();
        let id = store.people().unwrap()[0].id;
        assert_eq!(store.hint(id).unwrap(), Hint { played_ms: None, saves: 0, sites: vec![] });
        for (site, ms) in [("a.example", 5), ("b.example", 50), ("c.example", 20), ("d.example", 1), ("a.example", 20)] {
            store.tally(id, site, ms).unwrap();
        }
        let hint = store.hint(id).unwrap();
        assert!(hint.played_ms.is_some());
        assert_eq!(hint.sites, [("b.example".into(), 50), ("a.example".into(), 25), ("c.example".into(), 20)]);
    }
}
