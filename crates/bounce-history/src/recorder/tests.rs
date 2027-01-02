//! Each rule, by a clock the test moves.

use chrono::DateTime;

use super::*;
use Pane::{Left, Right};

const SECOND: i64 = 1_000;
const MINUTE: i64 = 60 * SECOND;
const MIA: i64 = 2;
const SAM: i64 = 3;

fn ms(text: &str) -> i64 {
    DateTime::parse_from_rfc3339(text).unwrap().timestamp_millis()
}

fn page(url: &str) -> Page {
    Page::at(&url::Url::parse(url).unwrap()).unwrap()
}

/// A computer whose time passes a second at a time.
struct Room {
    recorder: Recorder,
    zones: Zones,
    now: Now,
    started: i64,
    front: bool,
    sound: [bool; Pane::COUNT],
    /// Panes someone is using all the time.
    using: Vec<Pane>,
    /// What was kept, by the number given for it.
    kept: Vec<Visit>,
}

impl Room {
    fn at(moment: &str) -> Room {
        let started = ms(moment);
        let mut room = Room {
            recorder: Recorder::default(),
            zones: Zones::new([(0, "America/Los_Angeles")]).unwrap(),
            now: Now { moment_ms: started, timer_ms: 7_000, awake_ms: 5_000 },
            started,
            front: true,
            sound: [false; Pane::COUNT],
            using: vec![],
            kept: vec![],
        };
        room.hear();
        room
    }

    fn new() -> Room {
        Room::at("2026-12-31T16:00:00-08:00")
    }

    fn hear(&mut self) {
        let signals = Signals { front: self.front, used: self.using.clone(), sound: self.sound };
        self.recorder.tick(self.now, &self.zones, &signals);
    }

    fn pass(&mut self, ms: i64) {
        self.now.moment_ms += ms;
        self.now.timer_ms += ms;
        self.now.awake_ms += ms;
    }

    fn run(&mut self, ms: i64) {
        for _ in 0..ms / SECOND {
            self.pass(SECOND);
            self.hear();
        }
    }

    fn sleep(&mut self, ms: i64) {
        self.now.moment_ms += ms;
        self.now.timer_ms += ms;
    }

    /// A page in no activity.
    fn show(&mut self, pane: Pane, person: i64, url: &str) {
        self.show_toward(pane, person, url, NONE);
    }

    fn show_toward(&mut self, pane: Pane, person: i64, url: &str, toward: Toward) {
        self.recorder.shows(self.now, &self.zones, pane, Some((person, Some((page(url), toward)))));
    }

    /// What each visit so far added to the day, to candy and to its activity, in seconds.
    fn counted(&mut self) -> Vec<[i64; 3]> {
        self.visits();
        self.kept.iter().map(|v| [v.unshared_ms, v.candy_ms, v.activity_ms].map(|ms| ms / SECOND)).collect()
    }

    /// What is kept of a child, and what is not yet, added up, in seconds.
    fn total(&self, person: i64) -> [i64; 3] {
        let kept = self.kept.iter().filter(|v| v.person == person).map(Visit::counted);
        let all = kept.chain(self.recorder.not_kept(person).map(|(.., more)| more));
        all.fold([0; 3], |[day, candy, activity], c| [day + c.day_ms, candy + c.candy_ms, activity + c.activity_ms]).map(|ms| ms / SECOND)
    }

    fn close(&mut self, pane: Pane) {
        self.recorder.shows(self.now, &self.zones, pane, None);
    }

    fn touch(&mut self, pane: Pane) {
        self.recorder.used(self.now, pane);
    }

    /// Each visit so far: its page, and its start, end, time and unshared time in seconds.
    fn visits(&mut self) -> Vec<(String, [i64; 4])> {
        let kept = &mut self.kept;
        self.recorder.keep(|visit, number| {
            let number = number.unwrap_or_else(|| {
                kept.push(visit.clone());
                kept.len() as i64
            });
            kept[number as usize - 1] = visit.clone();
            Some(number)
        });
        let start = self.started;
        for v in &self.kept {
            assert!([v.unshared_ms, v.candy_ms, v.activity_ms].iter().all(|ms| (0..=v.active_ms).contains(ms)) && v.active_ms <= v.last_ms - v.started_ms, "{v:?}");
        }
        let seconds = |v: &Visit| [v.started_ms - start, v.last_ms - start, v.active_ms, v.unshared_ms].map(|ms| ms / SECOND);
        self.kept.iter().map(|v| (v.page.url.clone().unwrap_or_default(), seconds(v))).collect()
    }
}

const POKI: &str = "https://poki.com/tetris";
const POKI_2: &str = "https://games.poki.com/snake";
const TUBE: &str = "https://www.youtube.com/watch?v=abc";
const NONE: Toward = Toward { activity: None, is_candy: true };
const GAMES: Toward = Toward { activity: Some(1), is_candy: true };
const MATH: Toward = Toward { activity: Some(2), is_candy: false };

fn at(url: &str, times: [i64; 4]) -> (String, [i64; 4]) {
    (url.into(), times)
}

#[test]
fn a_visit_lasts_from_when_its_address_shows_until_it_changes() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.run(5 * SECOND);
    room.show(Left, MIA, POKI);
    room.run(90 * SECOND);
    room.show(Left, MIA, TUBE);
    // The same page by another address that is cleaned to the same.
    room.show(Left, MIA, &format!("{TUBE}#top"));
    room.run(10 * SECOND);
    room.close(Left);
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [5, 95, 90, 90]), at(TUBE, [95, 105, 10, 10])]);
}

#[test]
fn time_pauses_after_a_minute_with_no_input_and_no_sound() {
    let mut room = Room::new();
    room.show(Left, MIA, POKI);
    room.run(5 * MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 60, 60, 60])]);
    // It goes on with the next press, in the same visit.
    room.touch(Left);
    room.run(30 * SECOND);
    assert_eq!(room.visits(), [at(POKI, [0, 330, 90, 90])]);
    // Sound counts with nobody near.
    room.sound[Left.index()] = true;
    room.run(20 * MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 1530, 1290, 1290])]);
}

#[test]
fn while_another_window_has_the_focus_only_sound_counts() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show(Left, MIA, POKI);
    room.run(10 * SECOND);
    room.front = false;
    room.hear();
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 10, 10, 10])]);
    room.sound[Left.index()] = true;
    room.hear();
    room.run(10 * SECOND);
    assert_eq!(room.visits(), [at(POKI, [0, 80, 20, 20])]);
}

#[test]
fn a_visit_ends_after_ten_minutes_of_nothing_and_another_begins_when_time_counts() {
    let mut room = Room::new();
    room.show(Left, MIA, POKI);
    room.run(10 * MINUTE + 58 * SECOND);
    room.touch(Left);
    room.run(SECOND);
    // Not quite ten minutes since it last counted, at 60 seconds.
    assert_eq!(room.visits(), [at(POKI, [0, 659, 61, 61])]);
    let mut room = Room::new();
    room.show(Left, MIA, POKI);
    room.run(11 * MINUTE);
    assert!(room.recorder.has_ended());
    room.run(29 * MINUTE);
    room.touch(Left);
    room.run(5 * SECOND);
    assert_eq!(room.visits(), [at(POKI, [0, 60, 60, 60]), at(POKI, [2400, 2405, 5, 5])]);
}

#[test]
fn one_page_in_two_panes_is_one_visit_while_either_counts() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show(Left, MIA, POKI);
    room.show(Right, MIA, POKI);
    room.run(MINUTE);
    room.using = vec![Right];
    room.run(MINUTE);
    room.close(Left);
    room.run(MINUTE);
    room.close(Right);
    assert_eq!(room.visits(), [at(POKI, [0, 180, 180, 180])]);
}

#[test]
fn of_two_pages_of_one_site_only_the_pane_used_last_counts() {
    let mut room = Room::new();
    room.using = vec![Left, Right];
    room.show(Left, MIA, POKI);
    room.show(Right, MIA, POKI_2);
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI_2, [0, 60, 60, 60])]);
    room.using = vec![Right, Left];
    room.hear();
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI_2, [0, 60, 60, 60]), at(POKI, [60, 120, 60, 60])]);
    // Once that one pauses, the other's sound counts again.
    room.using = vec![];
    room.sound[Right.index()] = true;
    room.run(2 * MINUTE);
    assert_eq!(room.visits(), [at(POKI_2, [0, 240, 120, 120]), at(POKI, [60, 180, 120, 120])]);
}

#[test]
fn two_sites_each_count_and_share_what_the_first_was_already_counting() {
    let mut room = Room::new();
    room.using = vec![Left, Right];
    room.show(Left, MIA, POKI);
    room.run(MINUTE);
    room.show(Right, MIA, TUBE);
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 120, 120, 120]), at(TUBE, [60, 120, 60, 0])]);
    // The first ends, and the other is the only one left.
    room.close(Left);
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 120, 120, 120]), at(TUBE, [60, 180, 120, 60])]);
}

#[test]
fn an_hour_of_two_sites_is_an_hour_through_pauses_too() {
    let mut room = Room::new();
    room.show(Left, MIA, POKI);
    room.show(Right, MIA, TUBE);
    for minute in 0..60 {
        room.using = if minute % 3 == 0 { vec![Left] } else { vec![Right] };
        room.run(MINUTE);
    }
    let visits = room.visits();
    assert_eq!(visits.iter().map(|(_, v)| v[3]).sum::<i64>(), 3600);
    assert!(visits.iter().map(|(_, v)| v[2]).sum::<i64>() > 3600);
}

#[test]
fn two_children_each_have_their_own() {
    let mut room = Room::new();
    room.using = vec![Left, Right];
    room.show(Left, MIA, POKI);
    room.show(Right, SAM, POKI);
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 60, 60, 60]), at(POKI, [0, 60, 60, 60])]);
    // One takes the other's pane: hers ends there.
    room.show(Right, MIA, POKI);
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 60, 60, 60]), at(POKI, [0, 120, 120, 120])]);
    assert_eq!(room.kept.iter().map(|v| v.person).collect::<Vec<_>>(), [SAM, MIA]);
}

#[test]
fn midnight_ends_a_visit_and_begins_another() {
    let mut room = Room::at("2026-12-31T23:59:29.500-08:00");
    room.using = vec![Left, Right];
    room.show(Left, MIA, POKI);
    room.show(Right, MIA, TUBE);
    room.run(MINUTE);
    room.visits();
    let midnight = ms("2027-01-01T00:00:00-08:00");
    let times: Vec<_> = room.kept.iter().map(|v| (v.started_ms - midnight, v.last_ms - midnight, v.unshared_ms)).collect();
    // Both begin again in the same millisecond.
    assert_eq!(times, [(-30_500, 0, 30_500), (-30_500, 0, 0), (0, 29_500, 29_500), (0, 29_500, 0)]);
}

#[test]
fn a_visit_goes_on_as_the_clocks_change() {
    for (start, length) in [("2026-03-08T01:30:00-08:00", 21), ("2026-11-01T01:30:00-07:00", 24)] {
        let mut room = Room::at(start);
        room.using = vec![Left];
        room.show(Left, MIA, POKI);
        // To midnight, which is an hour sooner or later than on other days, and a minute more.
        let hours = if length == 21 { 21 * 60 + 30 } else { 23 * 60 + 30 };
        room.run((hours + 1) * MINUTE);
        let seconds = hours * 60;
        assert_eq!(room.visits(), [at(POKI, [0, seconds, seconds, seconds]), at(POKI, [seconds, seconds + 60, 60, 60])], "{start}");
    }
}

#[test]
fn sleep_ends_a_visit_at_the_moment_it_last_counted() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.sound[Left.index()] = true;
    room.show(Left, MIA, POKI);
    room.run(30 * SECOND);
    room.sleep(8 * 60 * MINUTE);
    room.sound[Left.index()] = false;
    // What woke the computer is not play.
    room.hear();
    room.using = vec![];
    room.run(5 * MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 30, 30, 30])]);
    room.using = vec![Left];
    room.hear();
    room.run(MINUTE);
    let back = 30 + 8 * 3600 + 300;
    assert_eq!(room.visits(), [at(POKI, [0, 30, 30, 30]), at(POKI, [back, back + 60, 60, 60])]);
}

#[test]
fn an_app_that_was_stopped_slept_whatever_the_timers_say() {
    let mut room = Room::new();
    room.sound[Left.index()] = true;
    room.show(Left, MIA, POKI);
    room.run(30 * SECOND);
    room.pass(40 * MINUTE);
    room.hear();
    room.run(10 * SECOND);
    assert_eq!(room.visits(), [at(POKI, [0, 30, 30, 30]), at(POKI, [2430, 2440, 10, 10])]);
}

#[test]
fn a_visit_under_a_second_is_not_kept() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show(Left, MIA, "https://a.example/redirect");
    room.pass(999);
    room.show(Left, MIA, POKI);
    room.pass(1000);
    room.show(Left, MIA, TUBE);
    room.pass(400);
    room.close(Left);
    assert_eq!(room.visits().iter().map(|(url, _)| url.as_str()).collect::<Vec<_>>(), [POKI]);
}

#[test]
fn an_address_that_changes_by_itself_is_not_someone_there() {
    let mut room = Room::new();
    room.show(Left, MIA, "https://a.example/0");
    for n in 1..20 {
        room.run(30 * SECOND);
        room.show(Left, MIA, &format!("https://a.example/{n}"));
    }
    assert_eq!(room.visits().iter().map(|(_, v)| v[2]).sum::<i64>(), 60);
}

#[test]
fn the_sites_own_page_and_the_apps_are_told_apart() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.recorder.shows(room.now, &room.zones, Left, Some((MIA, None)));
    room.run(MINUTE);
    assert_eq!(room.visits(), []);
    room.show(Left, MIA, "https://accounts.google.com/signin?email=mia");
    room.recorder.titled(Left, Some("Hi mia@example.test".into()));
    room.run(MINUTE);
    room.show(Left, MIA, POKI);
    room.recorder.titled(Left, Some("Tetris".into()));
    room.run(MINUTE);
    room.visits();
    let kept: Vec<_> = room.kept.iter().map(|v| (v.page.site.as_str(), v.page.url.as_deref(), v.title.as_deref())).collect();
    assert_eq!(kept, [("google.com", None, None), ("poki.com", Some(POKI), Some("Tetris"))]);
}

#[test]
fn a_corrected_clock_begins_a_new_visit_and_leaves_the_old_as_it_was() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show(Left, MIA, POKI);
    room.run(MINUTE);
    // A little is let be, and the length stays what the timer says.
    room.now.moment_ms += 5 * SECOND;
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 120, 120, 120])]);
    room.now.moment_ms += 3600 * SECOND;
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 120, 120, 120]), at(POKI, [3725, 3785, 60, 60])]);
}

#[test]
fn a_visit_that_was_not_kept_is_given_again() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show(Left, MIA, POKI);
    room.run(10 * SECOND);
    room.recorder.keep(|_, number| {
        assert_eq!(number, None);
        None
    });
    // No news, so nothing to keep.
    room.recorder.keep(|_, _| panic!("nothing changed"));
    room.run(SECOND);
    assert_eq!(room.visits(), [at(POKI, [0, 11, 11, 11])]);
}

#[test]
fn a_reading_of_the_time_taken_before_the_last_one_counts_nothing_again() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show(Left, MIA, POKI);
    room.run(5 * SECOND);
    // The time is read for a tick, then a page load settles at a later one
    // before the tick is heard.
    let earlier = room.now;
    room.pass(1500);
    room.show(Left, MIA, POKI);
    let later = room.now;
    room.now = earlier;
    room.hear();
    room.now = later;
    room.run(3 * SECOND);
    assert_eq!(room.visits(), [at(POKI, [0, 9, 9, 9])]);
}

#[test]
fn two_panes_count_once_toward_each_limit() {
    for (left, right, counted) in [
        // One activity on two sites: an hour of it is an hour.
        (GAMES, GAMES, [[60, 60, 60], [0, 0, 0]]),
        // Both candy, and only one of them in an activity.
        (NONE, GAMES, [[60, 60, 0], [0, 0, 60]]),
        // Candy that began after veggies is all the candy there was.
        (MATH, GAMES, [[60, 0, 60], [0, 60, 60]]),
        (MATH, MATH, [[60, 0, 60], [0, 0, 0]]),
    ] {
        let mut room = Room::new();
        room.using = vec![Left, Right];
        // Of two that begin together, the pane used last is first.
        room.show_toward(Right, MIA, TUBE, right);
        room.show_toward(Left, MIA, POKI, left);
        // Another child's time is their own.
        room.show_toward(Pane::Third, SAM, POKI, left);
        room.using.push(Pane::Third);
        room.run(MINUTE);
        let all = room.counted();
        let of = |person: i64, url: &str| room.kept.iter().position(|v| v.person == person && v.page.url.as_deref() == Some(url)).unwrap();
        assert_eq!([all[of(MIA, POKI)], all[of(MIA, TUBE)]], counted, "{left:?} {right:?}");
        assert_eq!(all[of(SAM, POKI)], counted[0]);
    }
}

#[test]
fn the_one_left_counts_when_the_other_toward_a_limit_stops() {
    let mut room = Room::new();
    room.using = vec![Left, Right];
    room.show_toward(Left, MIA, POKI, GAMES);
    room.run(MINUTE);
    room.show_toward(Right, MIA, TUBE, GAMES);
    room.run(MINUTE);
    room.close(Left);
    room.run(MINUTE);
    assert_eq!(room.counted(), [[120, 120, 120], [60, 60, 60]]);
}

#[test]
fn a_page_whose_activity_or_mark_changes_begins_a_new_visit() {
    let mut room = Room::new();
    room.using = vec![Left];
    room.show_toward(Left, MIA, POKI, NONE);
    room.recorder.titled(Left, Some("Tetris".into()));
    room.run(MINUTE);
    room.show_toward(Left, MIA, POKI, GAMES);
    room.show_toward(Left, MIA, POKI, GAMES);
    room.run(MINUTE);
    // An adult marks it veggies.
    room.show_toward(Left, MIA, POKI, Toward { is_candy: false, ..GAMES });
    room.run(MINUTE);
    assert_eq!(room.visits(), [at(POKI, [0, 60, 60, 60]), at(POKI, [60, 120, 60, 60]), at(POKI, [120, 180, 60, 60])]);
    assert_eq!(room.counted(), [[60, 60, 0], [60, 60, 60], [60, 0, 60]]);
    // The page is the same one, so its title stays.
    assert!(room.kept.iter().all(|v| v.title.as_deref() == Some("Tetris")));
}

#[test]
fn one_page_in_two_activities_counts_in_the_pane_used_last() {
    let mut room = Room::new();
    room.using = vec![Left, Right];
    room.show_toward(Left, MIA, POKI, GAMES);
    room.show_toward(Right, MIA, POKI, MATH);
    room.run(MINUTE);
    assert_eq!(room.counted(), [[60, 0, 60]]);
    assert_eq!(room.kept[0].toward, MATH);
}

#[test]
fn what_is_kept_and_what_is_not_yet_are_all_of_the_time_and_no_more() {
    let mut room = Room::new();
    room.using = vec![Left, Right];
    room.show_toward(Left, MIA, POKI, GAMES);
    room.show_toward(Right, MIA, TUBE, NONE);
    for seconds in 1..=90 {
        room.run(SECOND);
        // The store hears of it only now and then, and once it cannot write.
        if seconds % 7 == 0 {
            room.visits();
        }
        if seconds == 30 {
            room.recorder.keep(|_, _| None);
        }
        assert_eq!(room.total(MIA), [seconds; 3]);
        assert_eq!(room.total(SAM), [0; 3]);
    }
    room.close(Left);
    assert_eq!(room.total(MIA), [90; 3]);
    room.visits();
    assert_eq!(room.total(MIA), [90; 3]);
}
