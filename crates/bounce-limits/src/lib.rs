//! When a child's play stops, and when there is more: the limits on their day,
//! on candy and on an activity, their bedtime, and the extra time an adult
//! gave. No Tauri and no store, and it reads no clock of its own.
//! Contract: docs/specs/family-data.md -> "Limits".

use std::collections::BTreeMap;

use bounce_history::{Counted, Toward, Zones, weekday};

/// Days looked ahead: a week, and the rest of today.
const AHEAD_DAYS: i64 = 8;
/// Saturday and Sunday, as `Limits::weekend` has them.
pub const USUAL_WEEKEND: u8 = 65;

/// What an amount of time is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Day,
    Candy,
    /// By the family's number for it.
    Activity(i64),
}

impl Kind {
    /// As the server and the store keep it: a number, and the activity's.
    pub fn number(self) -> (i64, Option<i64>) {
        match self {
            Kind::Day => (1, None),
            Kind::Candy => (2, None),
            Kind::Activity(id) => (3, Some(id)),
        }
    }

    pub fn from_number(kind: i64, activity: Option<i64>) -> Option<Kind> {
        match (kind, activity) {
            (1, None) => Some(Kind::Day),
            (2, None) => Some(Kind::Candy),
            (3, Some(id)) => Some(Kind::Activity(id)),
            _ => None,
        }
    }
}

/// One row an adult set. `None` is no limit on those days.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limit {
    pub kind: Kind,
    pub school_ms: Option<i64>,
    pub weekend_ms: Option<i64>,
    /// For this child by name, and not for every child.
    pub is_own: bool,
}

/// From when until when, in minutes after noon, until the next noon.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Night {
    pub from: i64,
    pub until: i64,
}

/// One row an adult set. `None` is no bedtime on those nights.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bedtime {
    pub school: Option<Night>,
    pub weekend: Option<Night>,
    pub is_own: bool,
}

/// Time an adult gave, by the clock.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Extra {
    /// The last time any was given.
    pub given_ms: i64,
    pub until_ms: i64,
}

/// Every limit that is about one child.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limits {
    pub limits: Vec<Limit>,
    pub bedtimes: Vec<Bedtime>,
    /// The family's weekend days: 1 for Sunday, 2 for Monday, to 64.
    pub weekend: u8,
    pub extra: Option<Extra>,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits { limits: vec![], bedtimes: vec![], weekend: USUAL_WEEKEND, extra: None }
    }
}

/// What a child has counted on one day, on every computer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Used {
    pub day_ms: i64,
    pub candy_ms: i64,
    pub activities: BTreeMap<i64, i64>,
}

impl Used {
    pub fn of(&self, kind: Kind) -> i64 {
        match kind {
            Kind::Day => self.day_ms,
            Kind::Candy => self.candy_ms,
            Kind::Activity(id) => self.activities.get(&id).copied().unwrap_or(0),
        }
    }

    pub fn add(&mut self, kind: Kind, ms: i64) {
        match kind {
            Kind::Day => self.day_ms += ms,
            Kind::Candy => self.candy_ms += ms,
            Kind::Activity(id) => *self.activities.entry(id).or_default() += ms,
        }
    }

    /// Adds what a visit counted.
    pub fn add_visit(&mut self, activity: Option<i64>, counted: Counted) {
        self.add(Kind::Day, counted.day_ms);
        self.add(Kind::Candy, counted.candy_ms);
        if let Some(id) = activity {
            self.add(Kind::Activity(id), counted.activity_ms);
        }
    }
}

/// What stops play.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Bedtime,
    /// This much time is used up.
    Used(Kind),
}

/// What stops play first, and when.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stop {
    pub reason: Reason,
    /// Now, if it has stopped it already.
    pub at_ms: i64,
}

/// How long before play stops a child is warned.
const WARN_MS: [i64; 2] = [60_000, 5 * 60_000];

/// What a child was warned of in one pane.
#[derive(Debug, Default)]
pub struct Warnings(Vec<(i64, Reason, i64)>);

impl Warnings {
    /// How many minutes `person` has until `stop`, if they are to be warned of
    /// it now: once as it comes near and once more in its last minute, each
    /// again only after there was more time.
    pub fn due(&mut self, person: i64, stop: Stop, now_ms: i64) -> Option<i64> {
        let left = stop.at_ms - now_ms;
        let level = WARN_MS.into_iter().find(|level| left <= *level);
        let was = self.0.iter().position(|(who, reason, _)| (*who, *reason) == (person, stop.reason)).map(|i| self.0.swap_remove(i).2);
        let level = level.filter(|_| left > 0)?;
        self.0.push((person, stop.reason, was.map_or(level, |was| was.min(level))));
        was.is_none_or(|was| level < was).then(|| (left + 59_999) / 60_000)
    }

    /// Forgets what `person` was warned of that no longer stops them within 5
    /// minutes on any page: a limit an adult removed, or one given more time.
    pub fn forget_far(&mut self, person: i64, limits: &Limits, zones: &Zones, now_ms: i64, used: &Used) {
        let near = |reason: Reason| limits.stops_at(zones, now_ms, used, reason).is_some_and(|at_ms| at_ms - now_ms <= WARN_MS[1]);
        self.0.retain(|(who, reason, _)| *who != person || near(*reason));
    }
}

impl Limits {
    /// What first stops a child on a page that counts toward `on`, if they play
    /// on there without a break. With `None`, on a page that counts toward
    /// nothing, where only what stops everything does. Of two at once, what
    /// stops more of their panes. `None`: nothing, for a week.
    pub fn stop(&self, zones: &Zones, now_ms: i64, used: &Used, on: Option<Toward>) -> Option<Stop> {
        let bedtime = self.bedtime_at(zones, now_ms).map(|at_ms| Stop { reason: Reason::Bedtime, at_ms });
        let kinds = [Some(Kind::Day), on.filter(|on| on.is_candy).map(|_| Kind::Candy), on.and_then(|on| on.activity).map(Kind::Activity)];
        let limits = kinds.into_iter().flatten().filter_map(|kind| Some(Stop { reason: Reason::Used(kind), at_ms: self.used_up_at(zones, now_ms, used.of(kind), kind)? }));
        // The first of those as early as each other, in this order.
        bedtime.into_iter().chain(limits).min_by_key(|stop| stop.at_ms)
    }

    /// When `reason` stops play that goes on, on a page it counts on. `None`:
    /// not within a week.
    pub fn stops_at(&self, zones: &Zones, now_ms: i64, used: &Used, reason: Reason) -> Option<i64> {
        match reason {
            Reason::Bedtime => self.bedtime_at(zones, now_ms),
            Reason::Used(kind) => self.used_up_at(zones, now_ms, used.of(kind), kind),
        }
    }

    /// When a child who is stopped on such a page may go on there, with no more
    /// time given. `None`: not within a week.
    pub fn more_at(&self, zones: &Zones, now_ms: i64, used: &Used, on: Option<Toward>) -> Option<i64> {
        let (mut at, mut used) = (now_ms, used.clone());
        while zones.day(at) < zones.day(now_ms) + AHEAD_DAYS {
            match self.stop(zones, at, &used, on) {
                Some(Stop { reason, at_ms }) if at_ms <= at => {
                    let day_ends = zones.day_ends(at);
                    at = match reason {
                        Reason::Bedtime => self.nights(zones, at).filter(|(begins, ends)| *begins <= at && at < *ends).map(|(_, ends)| ends).max()?,
                        Reason::Used(_) => day_ends,
                    };
                    if at >= day_ends {
                        used = Used::default();
                    }
                }
                _ => return Some(at),
            }
        }
        None
    }

    /// The child's own row, or else the one for every child.
    fn limit(&self, kind: Kind) -> Option<&Limit> {
        self.limits.iter().filter(|limit| limit.kind == kind).max_by_key(|limit| limit.is_own)
    }

    fn is_weekend(&self, day: i64) -> bool {
        self.weekend & (1 << weekday(day)) != 0
    }

    /// When `kind` stops play that goes on: when its time for a day is used up,
    /// and not before the extra time ends.
    fn used_up_at(&self, zones: &Zones, now_ms: i64, used_ms: i64, kind: Kind) -> Option<i64> {
        let limit = self.limit(kind)?;
        let (mut from, mut used_ms) = (now_ms, used_ms);
        for _ in 0..AHEAD_DAYS {
            let day_ends = zones.day_ends(from);
            if let Some(most) = if self.is_weekend(zones.day(from)) { limit.weekend_ms } else { limit.school_ms } {
                let at = (from + (most - used_ms).max(0)).max(self.extra.map_or(from, |extra| extra.until_ms));
                if at < day_ends {
                    return Some(at);
                }
            }
            (from, used_ms) = (day_ends, 0);
        }
        None
    }

    /// When a bedtime next stops play, or now if one does. One that had begun
    /// when extra time was given waits for that to end.
    fn bedtime_at(&self, zones: &Zones, now_ms: i64) -> Option<i64> {
        let stops = |(begins, ends): (i64, i64)| {
            let at = match self.extra {
                Some(extra) if begins <= extra.given_ms => begins.max(extra.until_ms),
                _ => begins,
            };
            (at.max(now_ms) < ends).then(|| at.max(now_ms))
        };
        self.nights(zones, now_ms).filter_map(stops).min()
    }

    /// From when until when each night's bedtime is, from the one a moment may be in.
    fn nights(&self, zones: &Zones, ms: i64) -> impl Iterator<Item = (i64, i64)> {
        let bedtime = self.bedtimes.iter().max_by_key(|bedtime| bedtime.is_own);
        let today = zones.day(ms);
        // The night that ends tomorrow begins today. They may have been a day ahead just before.
        (today - 1..today + AHEAD_DAYS)
            .filter_map(move |day| {
                let Night { from, until } = bedtime.and_then(|bedtime| if self.is_weekend(day) { bedtime.weekend } else { bedtime.school })?;
                Some(zones.night(day, from, until))
            })
            .flatten()
    }
}

#[cfg(test)]
mod tests;
