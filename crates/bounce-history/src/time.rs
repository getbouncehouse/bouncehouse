//! The family's clock, which is the server's, and its days, by the time zones
//! it was in.

use chrono::{DateTime, Days, NaiveDate, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;

/// An answer that took longer than this says too little of when it was given.
const MAX_ROUND_TRIP_MS: i64 = 30_000;

/// Turns a timer that only runs forward, asleep or awake, into moments.
#[derive(Clone, Copy, Debug)]
pub struct Clock {
    /// What to add to the timer.
    base_ms: i64,
}

impl Clock {
    /// It is `moment_ms` now, when the timer reads `timer_ms`.
    pub fn at(moment_ms: i64, timer_ms: i64) -> Clock {
        Clock { base_ms: moment_ms - timer_ms }
    }

    pub fn moment_ms(&self, timer_ms: i64) -> i64 {
        self.base_ms + timer_ms
    }

    /// The server said it was `server_ms` somewhere between two readings of
    /// the timer. False if it took too long to tell, as when the computer slept.
    pub fn learn(&mut self, server_ms: i64, asked_ms: i64, answered_ms: i64) -> bool {
        let trip = answered_ms - asked_ms;
        let taken = (0..=MAX_ROUND_TRIP_MS).contains(&trip);
        if taken {
            *self = Clock::at(server_ms, asked_ms + trip / 2);
        }
        taken
    }
}

/// Where the family was, from each moment until the next.
#[derive(Clone, Debug, PartialEq)]
pub struct Zones(Vec<(i64, Tz)>);

impl Zones {
    /// From rows of `time_zone`, earliest first. `None` if there are none. A
    /// name this build does not know counts as UTC, so that the rest still works.
    pub fn new<'a>(rows: impl IntoIterator<Item = (i64, &'a str)>) -> Option<Zones> {
        let zones: Vec<_> = rows.into_iter().map(|(from, name)| (from, name.parse().unwrap_or(Tz::UTC))).collect();
        (!zones.is_empty()).then_some(Zones(zones))
    }

    fn place(&self, ms: i64) -> usize {
        self.0.iter().rposition(|(from, _)| *from <= ms).unwrap_or(0)
    }

    fn date(&self, ms: i64) -> NaiveDate {
        let (_, zone) = self.0[self.place(ms)];
        DateTime::from_timestamp_millis(ms).unwrap_or_default().with_timezone(&zone).date_naive()
    }

    /// The family's date at a moment, as days since 1970-01-01.
    pub fn day(&self, ms: i64) -> i64 {
        self.date(ms).signed_duration_since(NaiveDate::default()).num_days()
    }

    /// The first moment after `ms` with another date.
    pub fn day_ends(&self, ms: i64) -> i64 {
        let today = self.date(ms);
        let mut from = ms;
        loop {
            let place = self.place(from);
            let midnight = next_midnight(self.0[place].1, today, from);
            // They may be somewhere else by then.
            match self.0.get(place + 1) {
                Some((moved, _)) if *moved < midnight => {
                    if self.date(*moved) != today {
                        return *moved;
                    }
                    from = *moved;
                }
                _ => return midnight,
            }
        }
    }
}

/// When the day after `today` begins in a zone, which is not always at 0:00:
/// clocks may go forward then.
fn next_midnight(zone: Tz, today: NaiveDate, from: i64) -> i64 {
    let midnight = (today + Days::new(1)).and_time(NaiveTime::MIN);
    (0..200)
        .find_map(|quarters| zone.from_local_datetime(&(midnight + TimeDelta::minutes(15 * quarters))).earliest())
        .map_or(from + 86_400_000, |at| at.timestamp_millis().max(from + 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: i64 = 3_600_000;

    fn ms(text: &str) -> i64 {
        DateTime::parse_from_rfc3339(text).unwrap().timestamp_millis()
    }

    fn zone(name: &str) -> Zones {
        Zones::new([(0, name)]).unwrap()
    }

    #[test]
    fn a_day_lasts_until_the_familys_midnight() {
        let la = zone("America/Los_Angeles");
        let evening = ms("2026-12-31T20:00:00-08:00");
        assert_eq!(la.day_ends(evening), ms("2027-01-01T00:00:00-08:00"));
        assert_eq!(la.day(evening) + 1, la.day(la.day_ends(evening)));
        assert_eq!(la.day(la.day_ends(evening) - 1), la.day(evening));
        // At midnight itself the day is a new one.
        assert_eq!(la.day_ends(la.day_ends(evening)), ms("2027-01-02T00:00:00-08:00"));
        assert_eq!(zone("UTC").day(0), 0);
    }

    #[test]
    fn a_day_the_clocks_change_is_an_hour_longer_or_shorter() {
        let la = zone("America/Los_Angeles");
        let length = |midnight: &str| (la.day_ends(ms(midnight)) - ms(midnight)) / HOUR;
        assert_eq!(length("2026-03-08T00:00:00-08:00"), 23);
        assert_eq!(length("2026-11-01T00:00:00-07:00"), 25);
        // Where they go forward at midnight, the day begins at 1:00.
        let havana = zone("America/Havana");
        assert_eq!(havana.day_ends(ms("2026-03-07T12:00:00-05:00")), ms("2026-03-08T01:00:00-04:00"));
        assert_eq!(havana.day(ms("2026-03-08T01:00:00-04:00")), havana.day(ms("2026-03-08T00:59:59-05:00")));
        // And back at 1:00, 0:30 comes twice, both times on the same day.
        let back = ms("2026-11-01T00:00:00-04:00");
        assert_eq!(havana.day_ends(back - HOUR), back);
        assert_eq!((havana.day_ends(back) - back) / HOUR, 25);
    }

    #[test]
    fn a_family_that_travels_has_the_day_it_is_where_it_is() {
        let moved = ms("2026-07-04T01:00:00-04:00");
        let west = Zones::new([(0, "America/New_York"), (moved, "America/Los_Angeles")]).unwrap();
        // Just after midnight in New York, it is the day before again in California.
        assert_eq!(west.day(moved - 1), west.day(moved) + 1);
        assert_eq!(west.day_ends(moved - 1), moved);
        assert_eq!(west.day_ends(moved), ms("2026-07-04T00:00:00-07:00"));
        // Flying east in the evening, the next day comes early.
        let noon = ms("2026-07-04T12:00:00-07:00");
        let east = Zones::new([(0, "America/Los_Angeles"), (noon, "America/New_York")]).unwrap();
        assert_eq!(east.day_ends(noon - HOUR), ms("2026-07-05T00:00:00-04:00"));
        assert_eq!(Zones::new([]), None);
        assert_eq!(zone("Mars/Olympus"), zone("UTC"));
    }

    #[test]
    fn a_moment_is_the_servers_time_and_what_the_timer_ran_since() {
        // The computer's own clock is a day off until the server is heard.
        let mut clock = Clock::at(1_000_000, 50);
        assert_eq!(clock.moment_ms(150), 1_000_100);
        assert!(clock.learn(90_000_000, 1_000, 1_400));
        assert_eq!(clock.moment_ms(1_200), 90_000_000);
        // Asleep for a night between: the timer ran on.
        assert_eq!(clock.moment_ms(1_200 + 9 * HOUR), 90_000_000 + 9 * HOUR);
        // An answer that slept on the way says nothing.
        assert!(!clock.learn(5, 2_000, 2_000 + 9 * HOUR));
        assert_eq!(clock.moment_ms(1_200), 90_000_000);
    }
}
