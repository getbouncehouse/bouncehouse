//! When a child's visit to a page begins, counts and ends. It hears what each
//! pane shows, what was used and what made a sound, and the time, and gives
//! the visits to keep. It reads no clock of its own.

use bounce_core::Pane;

use crate::{Page, Zones};

/// How long a page counts after it was last used, with no sound.
const PAUSE_MS: i64 = 60_000;
/// How long a visit waits for its time to go on before it ends.
const END_MS: i64 = 10 * 60_000;
/// A visit shorter than this is not kept.
const LEAST_MS: i64 = 1_000;
/// The two timers this far apart: the computer slept.
const SLEPT_MS: i64 = 1_000;
/// Nothing heard for this long: the app was stopped, as in a sleep that a
/// timer does not show.
const STOPPED_MS: i64 = 30_000;
/// The clock corrected by more than this ends what was open, so that no visit
/// goes on at the wrong time.
const CORRECTED_MS: i64 = 60_000;

/// One reading of the time.
#[derive(Clone, Copy, Debug)]
pub struct Now {
    /// By the family's clock.
    pub moment_ms: i64,
    /// By a timer that runs on while the computer sleeps, and by one that stops.
    pub timer_ms: i64,
    pub awake_ms: i64,
}

/// What happened since the last time it was asked.
#[derive(Clone, Debug, Default)]
pub struct Signals {
    /// Whether the app's window has the focus.
    pub front: bool,
    /// The panes someone used, the one used last at the end.
    pub used: Vec<Pane>,
    /// Whether each pane makes a sound.
    pub sound: [bool; Pane::COUNT],
}

/// A child on one page, as far as it has counted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Visit {
    pub person: i64,
    pub page: Page,
    pub title: Option<String>,
    pub started_ms: i64,
    /// When it last counted: its start, and the length since.
    pub last_ms: i64,
    /// The time that counted.
    pub active_ms: i64,
    /// The part of that no other visit of theirs was already counting.
    pub unshared_ms: i64,
}

/// A visit that may still count.
struct Open {
    visit: Visit,
    /// The store's number for it, once kept.
    number: Option<i64>,
    /// When it began, last counted, and began to count without a break, by the awake timer.
    began: i64,
    counted: i64,
    since: i64,
    /// Changed since it was last kept.
    news: bool,
}

#[derive(Clone, Default)]
struct Shown {
    person: i64,
    page: Option<Page>,
    title: Option<String>,
    /// When it was last used, by the awake timer, and the order of that among all panes.
    used: Option<i64>,
    order: u64,
    sound: bool,
}

#[derive(Default)]
pub struct Recorder {
    /// Each pane with a child in it.
    panes: [Option<Shown>; Pane::COUNT],
    front: bool,
    uses: u64,
    /// The computer woke since it last heard what was used: by what woke it.
    woke: bool,
    at: Option<Now>,
    open: Vec<Open>,
    ended: Vec<Open>,
}

impl Recorder {
    /// A pane shows this to this child from now on. `None`: no child is there,
    /// or the pane is closed. With no page it shows one that is never recorded.
    pub fn shows(&mut self, now: Now, zones: &Zones, pane: Pane, shown: Option<(i64, Option<Page>)>) {
        self.settle(now, zones);
        let slot = &mut self.panes[pane.index()];
        match (shown, slot.as_mut()) {
            (None, _) => *slot = None,
            (Some((person, page)), Some(was)) if was.person == person => {
                if was.page == page {
                    return;
                }
                // Sound goes on from page to page of one site, as in a player.
                was.sound &= was.page.as_ref().map(|p| &p.site) == page.as_ref().map(|p| &p.site);
                was.page = page;
                was.title = None;
            }
            // Someone has just put them there.
            (Some((person, page)), _) => {
                self.uses += 1;
                *slot = Some(Shown { person, page, used: Some(now.awake_ms), order: self.uses, ..Shown::default() });
            }
        }
        let Recorder { panes, open, ended, .. } = self;
        let gone = |o: &mut Open| !panes.iter().flatten().any(|p| p.person == o.visit.person && p.page.as_ref() == Some(&o.visit.page));
        ended.extend(open.extract_if(.., gone));
    }

    /// The title of the page a pane shows. A sign-in page's is not kept.
    pub fn titled(&mut self, pane: Pane, title: Option<String>) {
        let Some(shown) = &mut self.panes[pane.index()] else { return };
        let Some(page) = shown.page.as_ref().filter(|page| page.url.is_some()) else { return };
        if title.is_none() || shown.title == title {
            return;
        }
        for open in self.open.iter_mut().filter(|o| o.visit.person == shown.person && o.visit.page == *page) {
            open.visit.title.clone_from(&title);
            open.news = true;
        }
        shown.title = title;
    }

    /// Counts the time until now. Called about once a second.
    pub fn tick(&mut self, now: Now, zones: &Zones, signals: &Signals) {
        self.settle(now, zones);
        self.front = signals.front;
        for (shown, sound) in self.panes.iter_mut().zip(signals.sound) {
            if let Some(shown) = shown {
                shown.sound = sound;
            }
        }
        if std::mem::take(&mut self.woke) || !signals.front {
            return;
        }
        for pane in &signals.used {
            self.used(now, *pane);
        }
    }

    /// Someone used a pane, or the toolbar for it.
    pub fn used(&mut self, now: Now, pane: Pane) {
        if let Some(shown) = &mut self.panes[pane.index()] {
            self.uses += 1;
            (shown.used, shown.order) = (Some(now.awake_ms), self.uses);
        }
    }

    /// Whether a visit has ended since `keep`.
    pub fn has_ended(&self) -> bool {
        !self.ended.is_empty()
    }

    /// Gives each visit that changed, with the number `keep` last answered for
    /// it. Without an answer, one that is open is given again with its next
    /// change. One under a second is not given.
    pub fn keep(&mut self, mut keep: impl FnMut(&Visit, Option<i64>) -> Option<i64>) {
        for mut open in self.ended.drain(..).filter(|o| o.news && o.visit.active_ms >= LEAST_MS) {
            open.number = keep(&open.visit, open.number);
        }
        for open in self.open.iter_mut().filter(|o| o.news && o.visit.active_ms >= LEAST_MS) {
            open.number = keep(&open.visit, open.number).or(open.number);
            open.news = false;
        }
    }

    /// Counts the time since it was last settled, as the panes have been.
    /// A reading older than the last one settled, as one taken before
    /// another caller settled, counts nothing and leaves the last.
    fn settle(&mut self, now: Now, zones: &Zones) {
        if self.at.is_some_and(|at| now.timer_ms < at.timer_ms || now.awake_ms < at.awake_ms) {
            return;
        }
        let Some(was) = self.at.replace(now) else { return };
        let (passed, awake) = (now.timer_ms - was.timer_ms, now.awake_ms - was.awake_ms);
        if passed - awake > SLEPT_MS || passed > STOPPED_MS {
            self.end(|_| true);
            self.woke = true;
            for shown in self.panes.iter_mut().flatten() {
                (shown.used, shown.sound) = (None, false);
            }
            return;
        }
        // A day that ends on the way is counted up to, and from.
        let mut from_ms = now.moment_ms - awake;
        let mut from = was.awake_ms;
        while from < now.awake_ms {
            let length = (now.awake_ms - from).min(zones.day_ends(from_ms) - from_ms);
            self.count(from_ms, from, length, zones);
            from_ms += length;
            from += length;
        }
    }

    /// Counts `length` from the moment `from_ms`, all in one day, which is `from` by the awake timer.
    fn count(&mut self, from_ms: i64, from: i64, length: i64, zones: &Zones) {
        let day = zones.day(from_ms);
        self.end(|o| {
            let off = o.visit.started_ms + (from - o.began) - from_ms;
            zones.day(o.visit.started_ms) != day || from - o.counted >= END_MS || off.abs() > CORRECTED_MS
        });
        let to = from + length;
        for (person, page, title) in self.counting(to) {
            let at = self.open.iter().position(|o| o.visit.person == person && o.visit.page == page).unwrap_or_else(|| {
                let visit = Visit { person, page, title, started_ms: from_ms, last_ms: from_ms, active_ms: 0, unshared_ms: 0 };
                self.open.push(Open { visit, number: None, began: from, counted: from, since: from, news: true });
                self.open.len() - 1
            });
            let open = &mut self.open[at];
            if open.counted != from {
                open.since = from;
            }
            open.counted = to;
            open.news = true;
            open.visit.last_ms = open.visit.started_ms + (to - open.began);
            open.visit.active_ms += length;
        }
        // Of those of one child counting at once, the first to begin was already counting.
        for at in 0..self.open.len() {
            let Open { visit: Visit { person, .. }, counted, since, .. } = self.open[at];
            let first = |(other, o): (usize, &Open)| other == at || o.visit.person != person || o.counted != to || (since, at) <= (o.since, other);
            if counted == to && self.open.iter().enumerate().all(first) {
                self.open[at].visit.unshared_ms += length;
            }
        }
        self.end(|o| to - o.counted >= END_MS);
    }

    /// Who counts until `to`, on which page: of each child's pages on one site,
    /// only the one in the pane used last.
    fn counting(&self, to: i64) -> Vec<(i64, Page, Option<String>)> {
        let counts = |p: &&Shown| p.sound || (self.front && p.used.is_some_and(|used| to - used <= PAUSE_MS));
        let mut panes: Vec<_> = self.panes.iter().flatten().filter(counts).filter_map(|p| Some((p, p.page.as_ref()?))).collect();
        // The sort is stable, so the first pane wins where none was used.
        panes.sort_by_key(|(p, _)| std::cmp::Reverse(p.order));
        let mut all: Vec<(i64, Page, Option<String>)> = Vec::new();
        for (shown, page) in panes {
            if !all.iter().any(|(person, other, _)| *person == shown.person && other.site == page.site) {
                all.push((shown.person, page.clone(), shown.title.clone()));
            }
        }
        all
    }

    fn end(&mut self, over: impl Fn(&Open) -> bool) {
        self.ended.extend(self.open.extract_if(.., |open| over(open)));
    }
}

#[cfg(test)]
mod tests;
