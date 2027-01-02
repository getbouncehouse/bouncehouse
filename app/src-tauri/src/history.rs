//! Records what the family's children visit: tells the rules in
//! `bounce-history` what each pane shows, what is used and what makes a sound,
//! and keeps the visits. No URL or title is ever logged.
//! Contract: docs/specs/family-data.md -> "History".

use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use bounce_core::Pane;
use bounce_history::{Page, Recorder, Signals, Toward, title_kept};
use tauri::{AppHandle, Manager, Runtime, Url};

use crate::problems::{Code, Problem, forced, lock, log, panic_message, read};
use crate::{Shared, native, time};

const TICK: Duration = Duration::from_secs(1);
/// How often the time of an open visit is written. One that ended is written at once.
const KEEP_EVERY_MS: i64 = 15_000;
const DAY_MS: i64 = 86_400_000;
/// As long as the server keeps an ask.
pub const ASKS_KEPT_MS: i64 = 7 * DAY_MS;
/// 13 months, so that a year can be compared with the one before.
const KEPT_MS: i64 = 396 * DAY_MS;

#[derive(Default)]
pub struct History {
    recorder: Mutex<Recorder>,
    /// Where the app's own pages are, which are nobody's history.
    own: OnceLock<Option<Url>>,
    /// Set for the rest of the run once the recorder stopped.
    stopped: AtomicBool,
}

impl History {
    pub fn set_own_pages(&self, own: Option<Url>) {
        let _ = self.own.set(own);
    }

    pub(crate) fn recorder(&self) -> std::sync::MutexGuard<'_, Recorder> {
        lock(&self.recorder)
    }

    fn is_own(&self, url: &Url) -> bool {
        self.own.get().and_then(Option::as_ref).is_some_and(|own| own.origin() == url.origin())
    }
}

/// The child of the family in a pane, and the page open there with what its
/// time counts toward, if that is one to record.
pub(crate) fn in_pane(shared: &Shared, pane: Pane) -> Option<(i64, Option<(Page, Toward)>)> {
    let child = read(&shared.storage.directory).person(pane).filter(|p| p.is_child && p.family_id.is_some())?.id;
    let url = lock(&shared.urls)[pane.index()].clone();
    let url = Url::parse(&url).ok().filter(|url| !shared.history.is_own(url));
    Some((child, url.and_then(|url| Some((Page::at(&url)?, crate::blocked::toward(shared, pane, &url)?)))))
}

/// The same, with no page while a cover is over it: nobody sees it then.
fn shown(shared: &Shared, pane: Pane) -> Option<(i64, Option<(Page, Toward)>)> {
    in_pane(shared, pane).map(|(child, page)| (child, page.filter(|_| !shared.covers.is_on(pane))))
}

/// A pane may show another page, or another person: counts up to now as it was.
pub fn look(shared: &Shared, pane: Pane) {
    let Some(zones) = shared.storage.time.zones() else { return };
    if shared.history.stopped.load(Ordering::SeqCst) {
        return;
    }
    let shown = shown(shared, pane);
    let mut recorder = lock(&shared.history.recorder);
    recorder.shows(shared.storage.time.now(), &zones, pane, shown);
}

/// Someone used the toolbar for a pane.
pub fn used(shared: &Shared, pane: Pane) {
    lock(&shared.history.recorder).used(shared.storage.time.now(), pane);
}

pub fn keep(shared: &Shared) {
    lock(&shared.history.recorder).keep(|visit, number| {
        lock(&shared.storage.store).keep_visit(visit, number).unwrap_or_else(|e| {
            log(&format!("history: a visit was not kept: {e}"));
            None
        })
    });
}

/// Counts up to now and keeps it all, as the app closes or the recorder stops.
fn stop(shared: &Shared) {
    Pane::ALL.into_iter().for_each(|pane| look(shared, pane));
    shared.history.stopped.store(true, Ordering::SeqCst);
    keep(shared);
}

pub fn stop_at_exit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(shared) = app.try_state::<Arc<Shared>>() {
        stop(&shared);
    }
}

/// Counts once a `TICK`. When the thread can't start, or a tick panics,
/// nothing more is recorded: the toolbar says so, and the panes go on.
pub fn spawn<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>) {
    let (thread_app, thread_shared) = (app.clone(), shared.clone());
    let spawned = std::thread::Builder::new().name("history".into()).spawn(move || {
        let (app, shared) = (&thread_app, &thread_shared);
        // Input from before the app opened is not use of it.
        let mut since = Since { ticked: time::awake_ms(), ..Since::default() };
        let stopped = loop {
            std::thread::sleep(TICK);
            let ticked = forced("history").and_then(|()| {
                std::panic::catch_unwind(AssertUnwindSafe(|| {
                    tick(app, shared, &mut since);
                    crate::cover::check(app, shared);
                }))
                .map_err(|panic| panic_message(&*panic))
            });
            if let Err(e) = ticked {
                break e;
            }
        };
        let _ = std::panic::catch_unwind(AssertUnwindSafe(|| {
            stop(shared);
            crate::cover::stop(app, shared);
        }));
        crate::report(app, shared, Problem::new(Code::History, None, &format!("the recorder stopped: {stopped}")));
    });
    if let Err(e) = spawned {
        shared.history.stopped.store(true, Ordering::SeqCst);
        crate::report(&app, &shared, Problem::new(Code::History, None, &format!("no thread for the recorder: {e}")));
    }
}

/// When each thing was last done, by the awake timer.
#[derive(Default)]
struct Since {
    ticked: i64,
    kept: i64,
    forgot: Option<i64>,
}

fn tick<R: Runtime>(app: &AppHandle<R>, shared: &Shared, since: &mut Since) {
    let used = lock(&shared.router).take_used();
    let awake = time::awake_ms();
    let passed = awake - std::mem::replace(&mut since.ticked, awake);
    let Some(zones) = shared.storage.time.zones() else { return };
    let children: Vec<Pane> = Pane::ALL.into_iter().filter(|pane| shown(shared, *pane).is_some() && !shared.covers.is_on(*pane)).collect();
    let front = app.get_window(crate::WINDOW).is_some_and(|window| native::in_front(&window));
    let mut signals = Signals { front, used, ..Signals::default() };
    for pane in &children {
        let Some(seen) = app.get_webview(pane.label()).and_then(|webview| native::see(&webview)) else { continue };
        signals.sound[pane.index()] = seen.sound;
        // The system says only how long ago the mouse or a key was last used,
        // so the pane with the keyboard has it, and had it last.
        if seen.keyboard && time::idle_ms().is_some_and(|idle| idle <= passed) {
            signals.used.push(*pane);
        }
        // A title read before its address is known here is another page's.
        if seen.url == lock(&shared.urls)[pane.index()] {
            lock(&shared.history.recorder).titled(*pane, seen.title.as_deref().and_then(title_kept));
        }
    }
    Pane::ALL.into_iter().for_each(|pane| look(shared, pane));
    let now = shared.storage.time.now();
    let ended = {
        let mut recorder = lock(&shared.history.recorder);
        recorder.tick(now, &zones, &signals);
        recorder.has_ended()
    };
    if ended || awake - since.kept >= KEEP_EVERY_MS {
        keep(shared);
        since.kept = awake;
    }
    if since.forgot.is_none_or(|at| awake - at >= DAY_MS) {
        since.forgot = Some(awake);
        let mut store = lock(&shared.storage.store);
        if let Err(e) = store.forget_visits(now.moment_ms - KEPT_MS).and_then(|()| store.forget_asks(now.moment_ms - ASKS_KEPT_MS)) {
            log(&format!("history: old visits were not forgotten: {e}"));
        }
    }
}
