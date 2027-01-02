//! Each child's limits, as the server last gave them with the other rules, and
//! how much of them is used: on this computer, and on the family's others.
//! Contract: docs/specs/family-data.md -> "Limits".

use std::collections::HashMap;

use bounce_history::{Counted, Zones};
use bounce_limits::{Bedtime, Extra, Kind, Limit, Limits, Night, USUAL_WEEKEND, Used};
use rusqlite::{Connection, OptionalExtension, params};

use crate::history::is_child;
use crate::{FamilyRules, Result, Store};

/// Longer than any day, which a change of time zone may stretch.
const LONGEST_DAY_MS: i64 = 50 * 60 * 60 * 1_000;

/// An amount of time for a day, as the server gives it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FamilyLimit {
    /// The family's number for the child. `None`: every child.
    pub person: Option<i64>,
    pub kind: Kind,
    /// `None`: no limit on those days.
    pub school_ms: Option<i64>,
    pub weekend_ms: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FamilyBedtime {
    /// The family's number for the child. `None`: every child.
    pub person: Option<i64>,
    /// `None`: no bedtime on those nights.
    pub school: Option<Night>,
    pub weekend: Option<Night>,
}

/// A child's last ask for more time.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimeAsk {
    pub asked_ms: i64,
    /// `None`: no adult has answered.
    pub is_allowed: Option<bool>,
    pub message: Option<String>,
    /// What the adult who answered is called. `None`: none has, or they left.
    pub said_by: Option<String>,
}

/// Takes the server's limits in place of those here. `here`: this computer's
/// number for each child, by the family's. One for another child is for nobody here.
pub(crate) fn take(conn: &Connection, rules: &FamilyRules, here: &HashMap<i64, i64>) -> Result<()> {
    conn.execute_batch("DELETE FROM time_limit; DELETE FROM bedtime; DELETE FROM week; DELETE FROM extra_time; DELETE FROM time_ask;")?;
    let whose = |person: Option<i64>| match person {
        None => Some(None),
        Some(person) => here.get(&person).map(|here| Some(*here)),
    };
    for FamilyLimit { person, kind, school_ms, weekend_ms } in &rules.limits {
        let Some(person) = whose(*person) else { continue };
        let (kind, activity) = kind.number();
        conn.execute(
            "INSERT INTO time_limit (person_id, kind, activity_id, school_ms, weekend_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![person, kind, activity, school_ms, weekend_ms],
        )?;
    }
    for FamilyBedtime { person, school, weekend } in &rules.bedtimes {
        let Some(person) = whose(*person) else { continue };
        conn.execute(
            "INSERT INTO bedtime (person_id, school_from, school_until, weekend_from, weekend_until) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![person, school.map(|n| n.from), school.map(|n| n.until), weekend.map(|n| n.from), weekend.map(|n| n.until)],
        )?;
    }
    conn.execute("INSERT INTO week (id, weekend) VALUES (1, ?1)", [rules.weekend])?;
    for (person, Extra { given_ms, until_ms }) in &rules.extra {
        let Some(person) = here.get(person) else { continue };
        conn.execute("INSERT INTO extra_time (person_id, given_ms, until_ms) VALUES (?1, ?2, ?3)", [person, given_ms, until_ms])?;
    }
    for (person, TimeAsk { asked_ms, is_allowed, message, said_by }) in &rules.time_asks {
        let Some(person) = here.get(person) else { continue };
        conn.execute("INSERT INTO time_ask (person_id, asked_ms, is_allowed, message, said_by) VALUES (?1, ?2, ?3, ?4, ?5)", params![person, asked_ms, is_allowed, message, said_by])?;
    }
    Ok(())
}

impl Store {
    /// What a child last asked for, if that was on the day it is at `now_ms`:
    /// an ask ends with its day.
    pub fn time_ask(&self, person: i64, zones: &Zones, now_ms: i64) -> Result<Option<TimeAsk>> {
        let read = |r: &rusqlite::Row<'_>| Ok(TimeAsk { asked_ms: r.get(0)?, is_allowed: r.get(1)?, message: r.get(2)?, said_by: r.get(3)? });
        let ask = self.conn.query_row("SELECT asked_ms, is_allowed, message, said_by FROM time_ask WHERE person_id = ?1", [person], read).optional()?;
        Ok(ask.filter(|ask| zones.day(ask.asked_ms) == zones.day(now_ms)))
    }

    /// Every limit that is about one person: none, for anyone but a child of the family.
    pub fn limits(&self, person: i64) -> Result<Limits> {
        if !is_child(&self.conn, person)? {
            return Ok(Limits::default());
        }
        let mut query = self.conn.prepare("SELECT kind, activity_id, school_ms, weekend_ms, person_id IS NOT NULL FROM time_limit WHERE person_id IS NULL OR person_id = ?1 ORDER BY id")?;
        let rows = query.query_map([person], |r| {
            let Some(kind) = Kind::from_number(r.get(0)?, r.get(1)?) else { return Ok(None) };
            Ok(Some(Limit { kind, school_ms: r.get(2)?, weekend_ms: r.get(3)?, is_own: r.get(4)? }))
        })?;
        let limits = rows.filter_map(rusqlite::Result::transpose).collect::<rusqlite::Result<_>>()?;
        let mut query =
            self.conn.prepare("SELECT school_from, school_until, weekend_from, weekend_until, person_id IS NOT NULL FROM bedtime WHERE person_id IS NULL OR person_id = ?1 ORDER BY id")?;
        let night = |from: Option<i64>, until: Option<i64>| from.zip(until).map(|(from, until)| Night { from, until });
        let rows = query.query_map([person], |r| Ok(Bedtime { school: night(r.get(0)?, r.get(1)?), weekend: night(r.get(2)?, r.get(3)?), is_own: r.get(4)? }))?;
        let bedtimes = rows.collect::<rusqlite::Result<_>>()?;
        let weekend = self.conn.query_row("SELECT weekend FROM week", [], |r| r.get(0)).optional()?.unwrap_or(USUAL_WEEKEND);
        let extra = self.conn.query_row("SELECT given_ms, until_ms FROM extra_time WHERE person_id = ?1", [person], |r| Ok(Extra { given_ms: r.get(0)?, until_ms: r.get(1)? })).optional()?;
        Ok(Limits { limits, bedtimes, weekend, extra })
    }

    /// Takes what the family's other computers counted for each child, by the
    /// family's number, on the day it was at `heard_ms`. A child the server
    /// does not name has none. Writes only news.
    pub fn take_elsewhere(&mut self, zones: &Zones, heard_ms: i64, counted: &[(i64, Used)]) -> Result<()> {
        let people = self.people()?;
        let tx = self.conn.transaction()?;
        let before_ms: i64 = tx.query_row("SELECT elsewhere_ms FROM this_device", [], |r| r.get(0))?;
        let mut is_news = zones.day(before_ms) != zones.day(heard_ms);
        for person in people.iter().filter(|p| p.is_child) {
            let now = counted.iter().find(|(id, _)| Some(*id) == person.family_id).map(|(_, used)| used.clone()).unwrap_or_default();
            if elsewhere(&tx, person.id)? == now {
                continue;
            }
            is_news = true;
            tx.execute("DELETE FROM elsewhere WHERE person_id = ?1", [person.id])?;
            let kinds = [Kind::Day, Kind::Candy].into_iter().chain(now.activities.keys().map(|id| Kind::Activity(*id)));
            for kind in kinds.filter(|kind| now.of(*kind) > 0) {
                let (number, activity) = kind.number();
                tx.execute("INSERT INTO elsewhere (person_id, kind, activity_id, ms) VALUES (?1, ?2, ?3, ?4)", params![person.id, number, activity, now.of(kind)])?;
            }
        }
        if is_news {
            tx.execute("UPDATE this_device SET elsewhere_ms = ?1", [heard_ms])?;
            tx.commit()?;
        }
        Ok(())
    }

    /// What counts toward a child's limits on the day it is at `now_ms`: their
    /// visits here, with what the recorder has of them past what is kept
    /// (`Recorder::not_kept`), and what the family's other computers counted.
    pub fn used(&self, person: i64, zones: &Zones, now_ms: i64, not_kept: impl IntoIterator<Item = (i64, Option<i64>, Counted)>) -> Result<Used> {
        let today = zones.day(now_ms);
        let heard_ms: i64 = self.conn.query_row("SELECT elsewhere_ms FROM this_device", [], |r| r.get(0))?;
        let mut used = if zones.day(heard_ms) == today { elsewhere(&self.conn, person)? } else { Used::default() };
        let mut query = self.conn.prepare("SELECT started_ms, activity_id, unshared_ms, candy_ms, activity_ms FROM visit WHERE person_id = ?1 AND started_ms > ?2")?;
        let rows = query.query_map([person, now_ms - LONGEST_DAY_MS], |r| Ok((r.get(0)?, r.get(1)?, Counted { day_ms: r.get(2)?, candy_ms: r.get(3)?, activity_ms: r.get(4)? })))?;
        for (started_ms, activity, counted) in rows.collect::<rusqlite::Result<Vec<(i64, Option<i64>, Counted)>>>()?.into_iter().chain(not_kept) {
            if zones.day(started_ms) == today {
                used.add_visit(activity, counted);
            }
        }
        Ok(used)
    }
}

fn elsewhere(conn: &Connection, person: i64) -> Result<Used> {
    let mut query = conn.prepare("SELECT kind, activity_id, ms FROM elsewhere WHERE person_id = ?1")?;
    let rows = query.query_map([person], |r| Ok((Kind::from_number(r.get(0)?, r.get(1)?), r.get(2)?)))?;
    let mut used = Used::default();
    for row in rows {
        if let (Some(kind), ms) = row? {
            used.add(kind, ms);
        }
    }
    Ok(used)
}

#[cfg(test)]
mod tests {
    use bounce_core::Pane;
    use bounce_history::{Now, Page, Recorder, Signals, Toward};

    use super::*;
    use crate::{FamilyActivity, FamilyPerson, Joined, Membership};

    const NIGHT: Night = Night { from: 480, until: 1140 };
    /// Noon on a Monday in UTC.
    const NOON: i64 = 1_799_064_000_000;
    const MINUTE: i64 = 60_000;
    const HOUR: i64 = 60 * MINUTE;
    const GAMES: Toward = Toward { activity: Some(1), is_candy: true };

    fn utc() -> Zones {
        Zones::new([(0, "UTC")]).unwrap()
    }

    fn person(id: i64, is_child: bool) -> FamilyPerson {
        FamilyPerson { id, player_key: [id as u8; 16], is_child, mode: is_child.then_some(bounce_rules::Mode::Adventure), kid_safe: true, name: format!("P{id}"), card_code: None, avatar: "🦉".into(), color: 1, last_changed_ms: 5 }
    }

    fn activity(id: i64) -> FamilyActivity {
        FamilyActivity { id, name: format!("A{id}"), start_url: "https://a.example/".into(), places: vec!["a.example".into()], is_candy: true, children: None }
    }

    /// A family of an adult and two children, by this computer's numbers.
    fn family() -> (Store, [i64; 3]) {
        let mut store = Store::open_in_memory().unwrap();
        let people = vec![person(1, false), person(2, true), person(3, true)];
        store.join(&Joined { membership: Membership { family: 1, device: 1 }, people, keep: vec![], zones: vec![(0, "UTC".into())] }).unwrap();
        store.take_rules(&FamilyRules { version: 1, activities: vec![activity(1), activity(2)], ..Default::default() }).unwrap();
        let ids = store.people().unwrap().iter().map(|p| p.id).collect::<Vec<_>>().try_into().unwrap();
        (store, ids)
    }

    fn used(day_ms: i64, candy_ms: i64, activities: &[(i64, i64)]) -> Used {
        Used { day_ms, candy_ms, activities: activities.iter().copied().collect() }
    }

    #[test]
    fn a_child_has_the_limits_for_them_and_for_every_child() {
        let (mut store, [dana, mia, sam]) = family();
        assert_eq!(store.limits(mia).unwrap(), Limits { weekend: 0, ..Limits::default() });
        let limit = |person, kind, school_ms| FamilyLimit { person, kind, school_ms, weekend_ms: None };
        let extra = Extra { given_ms: 5, until_ms: 9 };
        let asked = TimeAsk { asked_ms: NOON, is_allowed: Some(false), message: Some("Dinner first.".into()), said_by: Some("Dana".into()) };
        store
            .take_rules(&FamilyRules {
                version: 2,
                activities: vec![activity(1)],
                limits: vec![limit(None, Kind::Day, Some(7)), limit(Some(2), Kind::Day, None), limit(Some(3), Kind::Activity(1), Some(0)), limit(Some(9), Kind::Candy, Some(1))],
                bedtimes: vec![FamilyBedtime { person: None, school: Some(NIGHT), weekend: None }, FamilyBedtime { person: Some(3), school: None, weekend: Some(NIGHT) }, FamilyBedtime { person: Some(9), school: None, weekend: None }],
                weekend: 96,
                extra: vec![(3, extra), (9, extra)],
                time_asks: vec![(3, asked.clone()), (9, asked.clone())],
                ..Default::default()
            })
            .unwrap();
        let row = |kind, school_ms, is_own| Limit { kind, school_ms, weekend_ms: None, is_own };
        let all = Bedtime { school: Some(NIGHT), weekend: None, is_own: false };
        assert_eq!(store.limits(mia).unwrap(), Limits { limits: vec![row(Kind::Day, Some(7), false), row(Kind::Day, None, true)], bedtimes: vec![all], weekend: 96, extra: None });
        let sams = Limits {
            limits: vec![row(Kind::Day, Some(7), false), row(Kind::Activity(1), Some(0), true)],
            bedtimes: vec![all, Bedtime { school: None, weekend: Some(NIGHT), is_own: true }],
            weekend: 96,
            extra: Some(extra),
        };
        assert_eq!(store.limits(sam).unwrap(), sams);
        assert_eq!(store.limits(dana).unwrap(), Limits::default());
        // An ask ends with its day.
        let ask = |person, at| store.time_ask(person, &utc(), at).unwrap();
        assert_eq!((ask(sam, NOON + 11 * HOUR), ask(sam, NOON + 12 * HOUR), ask(mia, NOON)), (Some(asked), None, None));
        // The next rules are taken whole.
        store.take_rules(&FamilyRules { version: 3, weekend: 65, ..Default::default() }).unwrap();
        assert_eq!(store.limits(sam).unwrap(), Limits::default());
        store.take_rules(&FamilyRules { version: 4, limits: vec![limit(None, Kind::Day, Some(7))], weekend: 1, ..Default::default() }).unwrap();
        store.leave().unwrap();
        let left: i64 = store.conn.query_row("SELECT (SELECT count(*) FROM time_limit) + (SELECT count(*) FROM bedtime) + (SELECT count(*) FROM week) + (SELECT count(*) FROM elsewhere)", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn what_other_computers_counted_is_kept_for_its_day_and_written_when_it_is_news() {
        let (mut store, [_, mia, sam]) = family();
        let here = |store: &Store, person, at| store.used(person, &utc(), at, []).unwrap();
        store.take_elsewhere(&utc(), NOON, &[(2, used(9, 5, &[(1, 4)])), (7, used(1, 1, &[]))]).unwrap();
        assert_eq!((here(&store, mia, NOON + HOUR), here(&store, sam, NOON)), (used(9, 5, &[(1, 4)]), Used::default()));
        let writes = store.conn.total_changes();
        store.take_elsewhere(&utc(), NOON + MINUTE, &[(2, used(9, 5, &[(1, 4)]))]).unwrap();
        assert_eq!(store.conn.total_changes(), writes);
        // With no internet past midnight, yesterday's is not today's.
        assert_eq!(here(&store, mia, NOON + 12 * HOUR), Used::default());
        // The same amount, of the next day.
        store.take_elsewhere(&utc(), NOON + 24 * HOUR, &[(2, used(9, 5, &[(1, 4)]))]).unwrap();
        assert_eq!(here(&store, mia, NOON + 25 * HOUR), used(9, 5, &[(1, 4)]));
        store.take_elsewhere(&utc(), NOON + 25 * HOUR, &[]).unwrap();
        assert_eq!(here(&store, mia, NOON + 25 * HOUR), Used::default());
    }

    /// A child in a pane on a game, a second at a time.
    struct Play {
        recorder: Recorder,
        at_ms: i64,
    }

    impl Play {
        fn now(&self) -> Now {
            Now { moment_ms: self.at_ms, timer_ms: self.at_ms, awake_ms: self.at_ms }
        }

        fn start(at_ms: i64, person: i64) -> Play {
            let mut play = Play { recorder: Recorder::default(), at_ms };
            let page = Page { site: "a.example".into(), url: Some("https://a.example/".into()) };
            play.recorder.shows(play.now(), &utc(), Pane::ALL[0], Some((person, Some((page, GAMES)))));
            play.go(0);
            play
        }

        fn go(&mut self, seconds: i64) {
            for second in 0..=seconds {
                self.at_ms += if second > 0 { 1_000 } else { 0 };
                let signals = Signals { front: true, used: vec![Pane::ALL[0]], ..Default::default() };
                self.recorder.tick(self.now(), &utc(), &signals);
            }
        }

        fn keep(&mut self, store: &mut Store) {
            self.recorder.keep(|visit, number| store.keep_visit(visit, number).unwrap());
        }

        fn used(&self, store: &Store, person: i64) -> Used {
            store.used(person, &utc(), self.at_ms, self.recorder.not_kept(person)).unwrap()
        }
    }

    #[test]
    fn time_here_counts_once_whether_or_not_it_is_kept_or_sent() {
        let (mut store, [_, mia, sam]) = family();
        let all = |seconds: i64| used(seconds * 1_000, seconds * 1_000, &[(1, seconds * 1_000)]);
        let mut play = Play::start(NOON, mia);
        play.go(20);
        assert_eq!(play.used(&store, mia), all(20));
        play.keep(&mut store);
        assert_eq!(play.used(&store, mia), all(20));
        play.go(10);
        assert_eq!(play.used(&store, mia), all(30));
        // The server has it, and its answer was lost: that changes nothing here.
        play.keep(&mut store);
        let sent = store.unsent_visits(9).unwrap();
        assert_eq!((sent[0].activity, sent[0].candy_ms, sent[0].activity_ms), (Some(1), 30_000, 30_000));
        assert_eq!(play.used(&store, mia), all(30));
        store.sent_visits(&sent).unwrap();
        // Another computer's comes on top, and a restart loses none of either.
        store.take_elsewhere(&utc(), play.at_ms, &[(2, used(5_000, 0, &[(2, 5_000)]))]).unwrap();
        let both = used(35_000, 30_000, &[(1, 30_000), (2, 5_000)]);
        assert_eq!(play.used(&store, mia), both);
        let mut again = Play::start(play.at_ms, mia);
        assert_eq!(again.used(&store, mia), both);
        again.go(10);
        assert_eq!(again.used(&store, mia), used(45_000, 40_000, &[(1, 40_000), (2, 5_000)]));
        assert_eq!(again.used(&store, sam), Used::default());
        // What an activity counted goes with it, and the time was still spent.
        again.keep(&mut store);
        store.take_rules(&FamilyRules { version: 2, activities: vec![activity(2)], ..Default::default() }).unwrap();
        assert_eq!(store.used(mia, &utc(), again.at_ms, []).unwrap(), used(45_000, 40_000, &[(2, 5_000)]));
    }

    #[test]
    fn a_new_day_begins_at_nothing() {
        let (mut store, [_, mia, _]) = family();
        let mut play = Play::start(NOON + 12 * HOUR - 30_000, mia);
        play.go(29);
        play.keep(&mut store);
        store.take_elsewhere(&utc(), play.at_ms, &[(2, used(5_000, 5_000, &[]))]).unwrap();
        assert_eq!(play.used(&store, mia).day_ms, 34_000);
        play.go(11);
        // Ten of those are after midnight, kept or not.
        assert_eq!(play.used(&store, mia).day_ms, 10_000);
        play.keep(&mut store);
        assert_eq!(play.used(&store, mia).day_ms, 10_000);
    }

    #[test]
    fn a_visit_too_short_to_keep_was_never_used() {
        let (mut store, [_, mia, _]) = family();
        let mut play = Play::start(NOON, mia);
        play.at_ms += 900;
        play.go(0);
        assert_eq!(play.used(&store, mia), Used::default());
        play.recorder.shows(play.now(), &utc(), Pane::ALL[0], None);
        assert_eq!(play.used(&store, mia), Used::default());
        play.keep(&mut store);
        assert_eq!(play.used(&store, mia), Used::default());
    }
}
