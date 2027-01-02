//! Each rule of "Limits", at moments on the family's clock.

use chrono::DateTime;

use super::*;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const GAMES: Option<Toward> = Some(Toward { activity: Some(1), is_candy: true });
const MATH: Option<Toward> = Some(Toward { activity: Some(2), is_candy: false });
const OTHER: Option<Toward> = Some(Toward { activity: None, is_candy: true });
/// 8 in the evening to 7 in the morning.
const EIGHT: Night = Night { from: 8 * 60, until: 19 * 60 };
/// 9 in the evening to 8 in the morning.
const NINE: Night = Night { from: 9 * 60, until: 20 * 60 };

fn ms(text: &str) -> i64 {
    DateTime::parse_from_rfc3339(text).unwrap().timestamp_millis()
}

/// A time on a day of January 2027 in Los Angeles. The 1st is a Friday.
fn jan(day: u32, time: &str) -> i64 {
    ms(&format!("2027-01-{day:02}T{time}:00-08:00"))
}

fn la() -> Zones {
    Zones::new([(0, "America/Los_Angeles")]).unwrap()
}

fn all(kind: Kind, school_ms: Option<i64>, weekend_ms: Option<i64>) -> Limit {
    Limit { kind, school_ms, weekend_ms, is_own: false }
}

fn own(limit: Limit) -> Limit {
    Limit { is_own: true, ..limit }
}

fn limited(limits: impl Into<Vec<Limit>>) -> Limits {
    Limits { limits: limits.into(), ..Limits::default() }
}

/// 8 on a school night and 9 on a weekend one.
fn to_bed() -> Limits {
    Limits { bedtimes: vec![Bedtime { school: Some(EIGHT), weekend: Some(NINE), is_own: false }], ..Limits::default() }
}

fn used(day_ms: i64, candy_ms: i64, games_ms: i64) -> Used {
    Used { day_ms, candy_ms, activities: [(1, games_ms)].into() }
}

fn day(at_ms: i64) -> Option<Stop> {
    Some(Stop { reason: Reason::Used(Kind::Day), at_ms })
}

fn bed(at_ms: i64) -> Option<Stop> {
    Some(Stop { reason: Reason::Bedtime, at_ms })
}

#[test]
fn the_limit_reached_first_stops_play() {
    let limits = limited([all(Kind::Day, Some(2 * HOUR), None), all(Kind::Candy, Some(HOUR), None), all(Kind::Activity(1), Some(30 * MINUTE), None)]);
    // A Monday afternoon.
    let now = jan(4, "15:00");
    let stop = |used: &Used, on| limits.stop(&la(), now, used, on);
    let by = |kind, ms| Some(Stop { reason: Reason::Used(kind), at_ms: now + ms });
    assert_eq!(stop(&used(0, 0, 0), GAMES), by(Kind::Activity(1), 30 * MINUTE));
    assert_eq!(stop(&used(0, 0, 0), OTHER), by(Kind::Candy, HOUR));
    assert_eq!(stop(&used(50 * MINUTE, 50 * MINUTE, 10 * MINUTE), GAMES), by(Kind::Candy, 10 * MINUTE));
    // Veggies use the day alone, and the day is used by all of it.
    assert_eq!(stop(&used(HOUR, HOUR, 0), MATH), by(Kind::Day, HOUR));
    assert_eq!(stop(&used(HOUR, HOUR, 0), OTHER), by(Kind::Candy, 0));
    assert_eq!(stop(&used(2 * HOUR, HOUR, 30 * MINUTE), GAMES), by(Kind::Day, 0));
    // The start page counts toward nothing, and closes with the day.
    assert_eq!(stop(&used(0, HOUR, 30 * MINUTE), None), by(Kind::Day, 2 * HOUR));
}

#[test]
fn nothing_stops_a_child_without_limits() {
    for on in [GAMES, MATH, OTHER, None] {
        assert_eq!(Limits::default().stop(&la(), jan(4, "23:00"), &used(20 * HOUR, 20 * HOUR, 20 * HOUR), on), None);
    }
}

#[test]
fn a_weekend_has_its_own_amount_and_an_adult_says_when_it_is() {
    let mut limits = limited([all(Kind::Day, Some(HOUR), Some(3 * HOUR))]);
    let stop = |limits: &Limits, now| limits.stop(&la(), now, &Used::default(), OTHER);
    // Friday, Saturday, Sunday and Monday.
    for (date, hours) in [(1, 1), (2, 3), (3, 3), (4, 1)] {
        let now = jan(date, "10:00");
        assert_eq!(stop(&limits, now), day(now + hours * HOUR), "{date}");
    }
    // Friday and Saturday instead.
    limits.weekend = 32 + 64;
    for (date, hours) in [(1, 3), (2, 3), (3, 1)] {
        let now = jan(date, "10:00");
        assert_eq!(stop(&limits, now), day(now + hours * HOUR), "{date}");
    }
}

#[test]
fn the_day_is_the_familys_and_not_the_computers_or_utcs() {
    let limits = limited([all(Kind::Day, Some(HOUR), Some(3 * HOUR))]);
    // Friday evening in Los Angeles, and Saturday in UTC and in Sydney.
    let now = jan(1, "19:00");
    assert_eq!(limits.stop(&la(), now, &Used::default(), OTHER), day(now + HOUR));
    let sydney = Zones::new([(0, "Australia/Sydney")]).unwrap();
    assert_eq!(limits.stop(&sydney, now, &Used::default(), OTHER), day(now + 3 * HOUR));
}

#[test]
fn a_childs_own_limit_replaces_the_shared_one_no_limit_too() {
    let shared = [all(Kind::Day, Some(HOUR), Some(HOUR)), all(Kind::Candy, Some(0), Some(0))];
    let now = jan(4, "10:00");
    let stop = |limits: &Limits| limits.stop(&la(), now, &Used::default(), OTHER);
    // With no limit on a school day, the first to stop them is the weekend's.
    for (school, weekend, stops_at) in [(Some(2 * HOUR), None, now + 2 * HOUR), (None, Some(0), jan(9, "00:00"))] {
        let mine = own(all(Kind::Day, school, weekend));
        // Whichever row comes first.
        for rows in [[mine, shared[0]], [shared[0], mine]] {
            assert_eq!(stop(&limited(rows)), day(stops_at));
        }
    }
    // Of another kind it replaces nothing.
    let no_day_limit = own(all(Kind::Day, None, None));
    assert_eq!(stop(&limited([shared[0], no_day_limit])), None);
    assert_eq!(stop(&limited([shared[0], shared[1], no_day_limit])), Some(Stop { reason: Reason::Used(Kind::Candy), at_ms: now }));
    // Nor is one for another activity this one's.
    let games = all(Kind::Activity(1), Some(HOUR), Some(HOUR));
    assert_eq!(limited([games, own(all(Kind::Activity(2), None, None))]).stop(&la(), now, &Used::default(), GAMES).unwrap().at_ms, now + HOUR);
    // So for bedtimes.
    let mut limits = to_bed();
    limits.bedtimes.push(Bedtime { school: None, weekend: Some(EIGHT), is_own: true });
    assert_eq!(limits.stop(&la(), jan(4, "19:00"), &Used::default(), None), bed(jan(8, "20:00")));
}

#[test]
fn a_limit_of_0_stops_play_at_once_and_at_midnight() {
    let limits = limited([all(Kind::Candy, Some(0), None)]);
    let candy = |at_ms| Some(Stop { reason: Reason::Used(Kind::Candy), at_ms });
    assert_eq!(limits.stop(&la(), jan(4, "10:00"), &Used::default(), OTHER), candy(jan(4, "10:00")));
    assert_eq!(limits.stop(&la(), jan(4, "10:00"), &Used::default(), MATH), None);
    // On Sunday evening there is none, and Monday is a school day.
    assert_eq!(limits.stop(&la(), jan(3, "23:50"), &used(HOUR, HOUR, HOUR), OTHER), candy(jan(4, "00:00")));
    // The week's next candy is on Saturday.
    assert_eq!(limits.more_at(&la(), jan(4, "10:00"), &Used::default(), OTHER), Some(jan(9, "00:00")));
    assert_eq!(limited([all(Kind::Candy, Some(0), Some(0))]).more_at(&la(), jan(4, "10:00"), &Used::default(), OTHER), None);
}

#[test]
fn a_new_day_has_all_of_its_time() {
    let limits = limited([all(Kind::Day, Some(HOUR), Some(HOUR))]);
    // 3 minutes are left, and 2 until midnight.
    let now = jan(4, "23:58");
    let spent = used(57 * MINUTE, 0, 0);
    assert_eq!(limits.stop(&la(), now, &spent, OTHER), day(jan(5, "01:00")));
    assert_eq!(limits.stop(&la(), now - 2 * MINUTE, &spent, OTHER), day(jan(4, "23:59")));
    let over = used(HOUR + 5, 0, 0);
    assert_eq!(limits.stop(&la(), now, &over, OTHER), day(now));
    assert_eq!(limits.more_at(&la(), now, &over, OTHER), Some(jan(5, "00:00")));
}

#[test]
fn a_night_belongs_to_the_day_it_ends_on() {
    let limits = to_bed();
    let stop = |now| limits.stop(&la(), now, &Used::default(), None);
    // Thursday, Friday, Saturday and Sunday evening.
    for (evening, bedtime) in [(7, "20:00"), (8, "21:00"), (9, "21:00"), (10, "20:00")] {
        assert_eq!(stop(jan(evening, "18:00")), bed(jan(evening, bedtime)), "{evening}");
        assert_eq!(stop(jan(evening, "23:00")), bed(jan(evening, "23:00")));
    }
    // Past midnight it is the same night, whichever day it is.
    for (morning, up) in [(8, "07:00"), (9, "08:00"), (10, "08:00"), (11, "07:00")] {
        let now = jan(morning, "00:30");
        assert_eq!((stop(now), limits.more_at(&la(), now, &Used::default(), None)), (bed(now), Some(jan(morning, up))), "{morning}");
    }
    // It ends at seven, and not a moment later.
    assert_eq!(stop(jan(8, "07:00")), bed(jan(8, "21:00")));
}

#[test]
fn eight_in_the_evening_stays_eight_when_the_clocks_change() {
    let limits = Limits { bedtimes: vec![Bedtime { school: Some(EIGHT), weekend: Some(EIGHT), is_own: false }], ..limited([all(Kind::Day, Some(5 * HOUR), Some(5 * HOUR))]) };
    for (noon, evening, morning) in [
        ("2027-03-13T12:00:00-08:00", "2027-03-13T20:00:00-08:00", "2027-03-14T07:00:00-07:00"),
        ("2027-03-14T12:00:00-07:00", "2027-03-14T20:00:00-07:00", "2027-03-15T07:00:00-07:00"),
        ("2027-11-06T12:00:00-07:00", "2027-11-06T20:00:00-07:00", "2027-11-07T07:00:00-08:00"),
        ("2027-11-07T12:00:00-08:00", "2027-11-07T20:00:00-08:00", "2027-11-08T07:00:00-08:00"),
    ] {
        assert_eq!(limits.stop(&la(), ms(noon), &Used::default(), None), day(ms(noon) + 5 * HOUR));
        assert_eq!(limits.stop(&la(), ms(noon) + 4 * HOUR, &Used::default(), None), bed(ms(evening)), "{noon}");
        // The day's time is new at midnight, and bedtime lasts longer.
        assert_eq!(limits.more_at(&la(), ms(evening), &used(5 * HOUR, 0, 0), None), Some(ms(morning)), "{noon}");
    }
    // The day the clocks go back has 25 hours, and one amount of time.
    let no_bedtime = Limits { bedtimes: vec![], ..limits };
    let second = ms("2027-11-07T01:30:00-08:00");
    assert_eq!(no_bedtime.stop(&la(), second, &used(5 * HOUR, 0, 0), None), day(second));
    assert_eq!(no_bedtime.more_at(&la(), second, &used(5 * HOUR, 0, 0), None), Some(ms("2027-11-08T00:00:00-08:00")));
}

#[test]
fn a_bedtime_from_noon_to_noon_never_ends() {
    let always = Some(Night { from: 0, until: 1440 });
    let limits = Limits { bedtimes: vec![Bedtime { school: always, weekend: None, is_own: false }], ..Limits::default() };
    let now = jan(4, "15:00");
    // From noon on Monday until noon on Friday, as Saturday's night has none.
    assert_eq!((limits.stop(&la(), now, &Used::default(), None), limits.more_at(&la(), now, &Used::default(), None)), (bed(now), Some(jan(8, "12:00"))));
}

#[test]
fn there_is_more_once_nothing_stops_it() {
    let mut limits = to_bed();
    limits.limits = vec![all(Kind::Day, Some(HOUR), Some(HOUR))];
    let spent = used(HOUR, 0, 0);
    // Used up before bedtime: a new day begins at midnight, in bed.
    let now = jan(4, "17:00");
    assert_eq!((limits.stop(&la(), now, &spent, None), limits.more_at(&la(), now, &spent, None)), (day(now), Some(jan(5, "07:00"))));
    // At bedtime that is what it says, and when it ends.
    assert_eq!(limits.stop(&la(), jan(4, "20:30"), &spent, None), bed(jan(4, "20:30")));
    // Up in the morning with time spent after midnight.
    assert_eq!(limits.more_at(&la(), jan(5, "06:00"), &spent, None), Some(jan(6, "07:00")));
}

/// An adult gives time at one moment, until another.
fn with(limits: &Limits, given_ms: i64, until_ms: i64) -> Limits {
    Limits { extra: Some(Extra { given_ms, until_ms }), ..limits.clone() }
}

#[test]
fn extra_time_holds_off_every_limit_but_a_later_bedtime() {
    let mut limits = to_bed();
    limits.limits = vec![all(Kind::Day, Some(HOUR), None), all(Kind::Candy, Some(0), None), all(Kind::Activity(1), Some(0), None)];
    let spent = used(2 * HOUR, HOUR, HOUR);
    let given = jan(4, "17:00");
    let extra = with(&limits, given, given + 30 * MINUTE);
    for on in [GAMES, MATH, OTHER, None] {
        // What was used up still is, once it ends.
        let stop = extra.stop(&la(), given + MINUTE, &spent, on).unwrap();
        assert_eq!((stop.reason, stop.at_ms), (Reason::Used(Kind::Day), given + 30 * MINUTE), "{on:?}");
        assert_eq!(extra.stop(&la(), given + 30 * MINUTE, &spent, on), day(given + 30 * MINUTE));
    }
    // What it counted meanwhile is used: 10 minutes left are gone by its end, and 50 are not.
    for (left, more) in [(10, 30), (50, 50)] {
        assert_eq!(extra.stop(&la(), given, &used(HOUR - left * MINUTE, 0, 0), MATH), day(given + more * MINUTE));
    }
}

#[test]
fn extra_time_given_before_a_bedtime_stops_for_it() {
    // 30 minutes at 7:45, and bedtime at 8.
    let limits = with(&to_bed(), jan(4, "19:45"), jan(4, "20:15"));
    let stop = |limits: &Limits, now| limits.stop(&la(), now, &Used::default(), None);
    assert_eq!(stop(&limits, jan(4, "19:50")), bed(jan(4, "20:00")));
    assert_eq!(stop(&limits, jan(4, "20:05")), bed(jan(4, "20:05")));
    // 30 more at 8:05 are added to its end, and all of it was given then.
    let more = with(&to_bed(), jan(4, "20:05"), jan(4, "20:45"));
    assert_eq!(stop(&more, jan(4, "20:05")), bed(jan(4, "20:45")));
    assert_eq!(stop(&more, jan(4, "20:44")), bed(jan(4, "20:45")));
    assert_eq!(stop(&more, jan(4, "20:45")), bed(jan(4, "20:45")));
}

#[test]
fn extra_time_given_during_a_bedtime_holds_that_one_off_alone() {
    let stop = |limits: &Limits, now| limits.stop(&la(), now, &Used::default(), None);
    // As it begins, it has begun.
    for given in [jan(4, "20:00"), jan(4, "22:00"), jan(5, "00:10")] {
        let limits = with(&to_bed(), given, given + HOUR);
        assert_eq!(stop(&limits, given + MINUTE), bed(given + HOUR));
        assert_eq!(stop(&limits, given + 2 * HOUR), bed(given + 2 * HOUR));
    }
    // To the end of it, and the next evening's stands.
    let limits = with(&to_bed(), jan(5, "06:30"), jan(5, "07:30"));
    assert_eq!(stop(&limits, jan(5, "06:40")), bed(jan(5, "20:00")));
    // So long that it reaches the next one.
    let limits = with(&to_bed(), jan(4, "22:00"), jan(5, "21:00"));
    assert_eq!(stop(&limits, jan(4, "23:00")), bed(jan(5, "20:00")));
}

#[test]
fn extra_time_given_after_a_bedtime_ends_is_for_the_limits() {
    let mut limits = with(&to_bed(), jan(5, "07:00"), jan(5, "07:15"));
    limits.limits = vec![all(Kind::Day, Some(0), Some(0))];
    let stop = |now| limits.stop(&la(), now, &Used::default(), None);
    assert_eq!((stop(jan(5, "07:05")), stop(jan(5, "07:20"))), (day(jan(5, "07:15")), day(jan(5, "07:20"))));
    // Old extra time changes nothing.
    assert_eq!(stop(jan(5, "20:10")), bed(jan(5, "20:10")));
}

#[test]
fn extra_time_over_midnight_goes_on_with_the_new_day() {
    let given = jan(4, "23:45");
    let limits = with(&limited([all(Kind::Day, Some(HOUR), None)]), given, given + 30 * MINUTE);
    // All of Tuesday's hour is there after it, but for what it used of it.
    assert_eq!(limits.stop(&la(), given, &used(2 * HOUR, 0, 0), None), day(jan(5, "01:00")));
    let none = with(&limited([all(Kind::Day, Some(0), None)]), given, given + 30 * MINUTE);
    assert_eq!(none.stop(&la(), given, &used(2 * HOUR, 0, 0), None), day(jan(5, "00:15")));
}

#[test]
fn what_a_child_used_adds_up_by_kind() {
    let mut used = Used::default();
    used.add_visit(Some(1), Counted { day_ms: 5, candy_ms: 4, activity_ms: 3 });
    used.add_visit(Some(1), Counted { day_ms: 1, candy_ms: 0, activity_ms: 1 });
    // One whose activity an adult deleted.
    used.add_visit(None, Counted { day_ms: 1, candy_ms: 1, activity_ms: 9 });
    used.add(Kind::Activity(2), 7);
    assert_eq!(used, Used { day_ms: 7, candy_ms: 5, activities: [(1, 4), (2, 7)].into() });
    for kind in [Kind::Day, Kind::Candy, Kind::Activity(9)] {
        let (number, activity) = kind.number();
        assert_eq!(Kind::from_number(number, activity), Some(kind));
    }
    assert_eq!((Kind::from_number(1, Some(1)), Kind::from_number(3, None), Kind::from_number(4, None)), (None, None, None));
}

#[test]
fn a_child_is_warned_twice_and_again_after_more_time() {
    let mut warnings = Warnings::default();
    let candy = Reason::Used(Kind::Candy);
    let mut due = |person, reason, left_s: i64| warnings.due(person, Stop { reason, at_ms: 7_000_000 + left_s * 1_000 }, 7_000_000);
    assert_eq!([301, 300, 299, 61, 60, 59, 1].map(|left| due(1, candy, left)), [None, Some(5), None, None, Some(1), None, None]);
    // Going to a page with more time and back is no news, and more time of this kind is.
    assert_eq!((due(1, Reason::Used(Kind::Day), 3_000), due(1, candy, 30)), (None, None));
    assert_eq!((due(1, candy, 1_800), due(1, candy, 170)), (None, Some(3)));
    // Nor is a child who stops playing, whose time then stands still.
    assert_eq!((due(1, candy, 50), due(1, candy, 90), due(1, candy, 50)), (Some(1), None, None));
    // Each of what may stop each child. Opened in its last minute, one is enough.
    assert_eq!((due(1, Reason::Bedtime, 20), due(2, candy, 290), due(2, candy, 10)), (Some(1), Some(5), Some(1)));
    assert_eq!(due(2, candy, 0), None);
}

#[test]
fn a_limit_removed_and_set_again_warns_again() {
    let (zones, now) = (la(), jan(4, "15:00"));
    let mut warnings = Warnings::default();
    let on = |limits: &Limits, used_ms: i64| limits.stop(&zones, now, &used(used_ms, 0, 0), MATH).unwrap();
    let hour = limited([all(Kind::Day, Some(HOUR), None)]);
    assert_eq!(warnings.due(1, on(&hour, 55 * MINUTE), now), Some(5));
    // Only a bedtime hours away, and then no limit at all: each is a new warning.
    warnings.forget_far(1, &to_bed(), &zones, now, &used(56 * MINUTE, 0, 0));
    assert_eq!(warnings.due(1, on(&hour, 56 * MINUTE), now), Some(4));
    warnings.forget_far(1, &Limits::default(), &zones, now, &used(56 * MINUTE, 0, 0));
    assert_eq!(warnings.due(1, on(&hour, 56 * MINUTE), now), Some(4));
    // A limit still near, or another child's, is remembered.
    warnings.forget_far(1, &hour, &zones, now, &used(57 * MINUTE, 0, 0));
    warnings.forget_far(2, &Limits::default(), &zones, now, &used(0, 0, 0));
    assert_eq!(warnings.due(1, on(&hour, 57 * MINUTE), now), None);
    assert_eq!(warnings.due(1, on(&hour, 59 * MINUTE), now), Some(1));
}
