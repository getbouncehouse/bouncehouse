//! Titles in an app (`bounce.titles`): a page asks to play one, a parent
//! allows it in the toolbar, and the app counts each person's play time
//! against the title's own limit and its category's, and stops the page when
//! either runs out. Contract: docs/specs/titles.md.

use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use bounce_core::Pane;
use bounce_store::{Category, Choice, Error, Title};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime};

use crate::storage::{Storage, to_shim};
use crate::Shared;
use crate::problems::{Code, Problem, lock, panic_message, read};

/// How often play time is counted.
const TICK: Duration = Duration::from_secs(1);
/// How often counted play time is written to the store.
const FLUSH_EVERY: Duration = Duration::from_secs(15);
/// How long a page has to stop by itself once its time is up or its title is
/// no longer allowed, before its pane reloads.
const GRACE: Duration = Duration::from_secs(20);

/// A title a page in a pane asked a parent for, this run.
#[derive(Clone, Debug, PartialEq)]
struct Request {
    app: i64,
    id: String,
    name: String,
}

/// A title a page in a pane is playing now.
struct Session {
    app: i64,
    id: String,
    person: i64,
    category: Category,
    /// Play time counted since the last write to the store, toward the
    /// title and toward its category.
    title_ms: i64,
    category_ms: i64,
    /// When play time was last counted, and last written.
    counted: Instant,
    flushed: Instant,
    /// The day the unwritten time belongs to.
    day: i64,
    /// The whole minutes left when the toolbar was last told.
    shown_minutes: Option<i64>,
}

#[derive(Default)]
pub struct Titles {
    requests: Mutex<[Option<Request>; Pane::COUNT]>,
    sessions: Mutex<[Option<Session>; Pane::COUNT]>,
    /// When each pane whose page has been told to stop reloads, if it has not.
    /// Another document there, or a `play`, clears it.
    stops: Mutex<[Option<Instant>; Pane::COUNT]>,
    /// Set for the rest of the run once the play-time counter stopped: no
    /// limit applies and no time is counted.
    stopped: AtomicBool,
    /// Each pane whose page is covered: it counts no time, and is not stopped.
    paused: [AtomicBool; Pane::COUNT],
}

fn minutes(ms: Option<u32>) -> Option<i64> {
    ms.map(|m| i64::from(m) * 60_000)
}

pub fn parse_category(category: &str) -> Result<Category, String> {
    Category::parse(category).ok_or_else(|| format!("no category {category:?}"))
}

/// Counts the time since each session was last counted. A person playing in
/// several panes is counted once: a pane's time does not count toward a title,
/// or a category, that an earlier pane's session already counts it toward.
/// A paused one counts nothing.
fn count(sessions: &mut [Option<Session>; Pane::COUNT], paused: &[AtomicBool; Pane::COUNT]) {
    let now = Instant::now();
    for i in 0..sessions.len() {
        let (earlier, rest) = sessions.split_at_mut(i);
        let Some(s) = rest[0].as_mut() else { continue };
        let ms = now.duration_since(s.counted).as_millis() as i64;
        s.counted = now;
        if paused[i].load(Ordering::SeqCst) {
            continue;
        }
        let twins = || earlier.iter().zip(paused).filter(|(_, paused)| !paused.load(Ordering::SeqCst)).filter_map(|(e, _)| e.as_ref()).filter(|e| e.person == s.person);
        let (title, category) = (twins().any(|e| e.app == s.app && e.id == s.id), twins().any(|e| e.category == s.category));
        if !title {
            s.title_ms += ms;
        }
        if !category {
            s.category_ms += ms;
        }
    }
}

/// What a page sees of a title.
fn status(id: &str, title: Option<&Title>, remaining: Option<i64>) -> serde_json::Value {
    json!({ "id": id, "approved": title.is_some(), "remainingMs": title.and(remaining) })
}

/// A category choice as the toolbar sees it.
#[derive(Clone, Serialize)]
pub struct ChoiceState {
    /// What a parent picked for this thing itself, or `null` when it inherits.
    own: Option<&'static str>,
    /// What it inherits.
    inherited: &'static str,
}

impl From<Choice> for ChoiceState {
    fn from(choice: Choice) -> Self {
        ChoiceState { own: choice.own.map(Category::as_str), inherited: choice.inherited.as_str() }
    }
}

/// What the toolbar shows of a pane's titles.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneTitles {
    /// The category of the app this pane's page is in.
    pub category: Option<ChoiceState>,
    /// The name of the title this pane's page asked a parent for.
    pub request: Option<String>,
    /// The title this pane's page is playing.
    pub playing: Option<Playing>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playing {
    pub name: String,
    pub category: ChoiceState,
    pub own_limit_ms: Option<i64>,
    pub category_limit_ms: Option<i64>,
    /// The lesser of what is left of the title's own limit and its category's.
    pub remaining_ms: Option<i64>,
}

/// The computer's categories, for the toolbar.
#[derive(Clone, Serialize)]
pub struct Categories {
    default: &'static str,
    /// Each category's daily limit, or `null` for none.
    limits: serde_json::Map<String, serde_json::Value>,
}

pub fn categories(storage: &Storage) -> Categories {
    let store = lock(&storage.store);
    let limits = Category::ALL.into_iter().map(|c| (c.as_str().to_string(), json!(store.category_limit(c).ok().flatten()))).collect();
    Categories { default: store.default_category().unwrap_or(Category::Candy).as_str(), limits }
}

impl Titles {
    /// The sessions, with their time counted up to now unless the counter
    /// stopped.
    fn counted(&self) -> MutexGuard<'_, [Option<Session>; Pane::COUNT]> {
        let mut sessions = lock(&self.sessions);
        if !self.stopped.load(Ordering::SeqCst) {
            count(&mut sessions, &self.paused);
        }
        sessions
    }

    /// Takes the stops whose grace is up at `now`, by pane.
    fn due_stops(&self, now: Instant) -> Vec<Pane> {
        let mut stops = lock(&self.stops);
        Pane::ALL.into_iter().filter(|pane| !self.paused[pane.index()].load(Ordering::SeqCst) && stops[pane.index()].take_if(|deadline| now >= *deadline).is_some()).collect()
    }

    /// Counts a pane's play time up to now, and none until it goes on.
    pub fn pause(&self, pane: Pane, paused: bool) {
        // Held, so that none is counted in between.
        let _counted = self.counted();
        self.paused[pane.index()].store(paused, Ordering::SeqCst);
    }

    /// The play-time counter stopped: write what each session counted until
    /// now, then count nothing and apply no limit for the rest of the run.
    fn stop_counting(&self, storage: &Storage) {
        let mut sessions = self.counted();
        self.stopped.store(true, Ordering::SeqCst);
        for session in sessions.iter_mut().flatten() {
            Self::flush(storage, session);
        }
    }

    /// Play time a person has had with a title today: written, plus counted
    /// in any pane and not yet written.
    fn title_played(&self, storage: &Storage, app: i64, id: &str, person: i64) -> Result<i64, Error> {
        let day = storage.time.today();
        let written = lock(&storage.store).played_ms(app, id, person, day)?;
        let sessions = self.counted();
        let live: i64 = sessions.iter().flatten().filter(|s| s.app == app && s.id == id && s.person == person && s.day == day).map(|s| s.title_ms).sum();
        Ok(written + live)
    }

    fn category_played(&self, storage: &Storage, person: i64, category: Category) -> Result<i64, Error> {
        let day = storage.time.today();
        let written = lock(&storage.store).category_played_ms(person, day, category)?;
        let sessions = self.counted();
        let live: i64 = sessions.iter().flatten().filter(|s| s.person == person && s.category == category && s.day == day).map(|s| s.category_ms).sum();
        Ok(written + live)
    }

    /// What is left today of a title's own limit and its category's, whichever
    /// is less; `None` when neither has a limit, or the counter stopped.
    fn remaining(&self, storage: &Storage, app: i64, title: &Title, category: Category, person: i64) -> Result<Option<i64>, Error> {
        if self.stopped.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let category_limit = lock(&storage.store).category_limit(category)?;
        let own = match title.daily_limit_ms {
            Some(limit) => Some(limit - self.title_played(storage, app, &title.id, person)?),
            None => None,
        };
        let shared = match category_limit {
            Some(limit) => Some(limit - self.category_played(storage, person, category)?),
            None => None,
        };
        Ok(own.into_iter().chain(shared).min().map(|ms| ms.max(0)))
    }

    /// An allowed title and its category, or none.
    fn lookup(storage: &Storage, app: i64, id: &str) -> Result<Option<(Title, Category)>, Error> {
        let store = lock(&storage.store);
        let Some(title) = store.title(app, id)? else { return Ok(None) };
        let category = store.title_category(app, id)?.category();
        Ok(Some((title, category)))
    }

    /// A page's `bounce.titles.get`.
    pub fn get(&self, storage: &Storage, app: i64, person: i64, id: &str) -> Result<serde_json::Value, Error> {
        let Some((title, category)) = Self::lookup(storage, app, id)? else { return Ok(status(id, None, None)) };
        let remaining = self.remaining(storage, app, &title, category, person)?;
        Ok(status(id, Some(&title), remaining))
    }

    /// A page's `bounce.titles.request`: its status, and if no parent has
    /// allowed it, the question the toolbar now asks. True in the second
    /// value when the toolbar must be told.
    pub fn request(&self, storage: &Storage, pane: Pane, app: i64, person: i64, id: &str, name: &str) -> Result<(serde_json::Value, bool), Error> {
        let name = bounce_store::normalize_title_name(name)?;
        let reply = self.get(storage, app, person, id)?;
        if reply["approved"] == json!(true) {
            return Ok((reply, false));
        }
        let request = Request { app, id: id.into(), name };
        let mut requests = lock(&self.requests);
        let changed = requests[pane.index()].as_ref() != Some(&request);
        requests[pane.index()] = Some(request);
        Ok((reply, changed))
    }

    /// A page's `bounce.titles.play`: starts counting play time for a title
    /// a parent allowed, with time left today, or with no ID stops counting.
    pub fn play(&self, storage: &Storage, pane: Pane, app: i64, person: i64, id: Option<&str>) -> Result<serde_json::Value, (&'static str, String)> {
        let refuse = |e: Error| ("Error", e.to_string());
        self.end(storage, pane);
        lock(&self.stops)[pane.index()] = None;
        let Some(id) = id else { return Ok(serde_json::Value::Null) };
        let Some((title, category)) = Self::lookup(storage, app, id).map_err(refuse)? else {
            return Err(("Error", "a parent has not allowed this title".into()));
        };
        let remaining = self.remaining(storage, app, &title, category, person).map_err(refuse)?;
        if remaining == Some(0) {
            return Err(("Error", "no time left for this title today".into()));
        }
        let now = Instant::now();
        lock(&self.sessions)[pane.index()] = Some(Session {
            app,
            id: id.into(),
            person,
            category,
            title_ms: 0,
            category_ms: 0,
            counted: now,
            flushed: now,
            day: storage.time.today(),
            shown_minutes: remaining.map(|ms| ms / 60_000),
        });
        Ok(status(id, Some(&title), remaining))
    }

    /// Writes a session's counted time. Its time must be counted first.
    fn flush(storage: &Storage, session: &mut Session) {
        let (title_ms, category_ms) = (std::mem::take(&mut session.title_ms), std::mem::take(&mut session.category_ms));
        let mut store = lock(&storage.store);
        let written = store
            .add_play_time(session.app, &session.id, session.person, session.day, title_ms)
            .and_then(|()| store.add_category_time(session.person, session.day, session.category, category_ms));
        if let Err(e) = written {
            crate::problems::log(&format!("titles: play time not saved: {e}"));
        }
        session.flushed = Instant::now();
    }

    /// Stops counting play time in a pane: its page stopped, or left.
    pub fn end(&self, storage: &Storage, pane: Pane) {
        let mut sessions = self.counted();
        if let Some(mut session) = sessions[pane.index()].take() {
            Self::flush(storage, &mut session);
        }
    }

    /// A pane started loading a new document: whatever its page was playing
    /// or asking for is over.
    pub fn page_left(&self, storage: &Storage, pane: Pane) {
        self.end(storage, pane);
        lock(&self.requests)[pane.index()] = None;
        lock(&self.stops)[pane.index()] = None;
    }

    /// A parent changed a category, or a limit: write what each session
    /// counted under the old one, then read what each plays under now.
    fn refresh(&self, storage: &Storage) {
        let mut sessions = self.counted();
        for session in sessions.iter_mut().flatten() {
            Self::flush(storage, session);
            if let Ok(Some((_, category))) = Self::lookup(storage, session.app, &session.id) {
                session.category = category;
            }
            session.shown_minutes = None;
        }
    }

    pub fn pane_summary(&self, storage: &Storage, pane: Pane, app: Option<i64>) -> PaneTitles {
        let category = app.and_then(|app| lock(&storage.store).app_category(app).ok()).map(ChoiceState::from);
        let request = lock(&self.requests)[pane.index()].clone().filter(|r| Some(r.app) == app).map(|r| r.name);
        let session = lock(&self.sessions)[pane.index()].as_ref().map(|s| (s.app, s.id.clone(), s.person));
        let playing = session.and_then(|(app, id, person)| {
            let (title, category) = Self::lookup(storage, app, &id).ok()??;
            // Each in its own statement: a guard in a struct literal lives to its end.
            let choice = lock(&storage.store).title_category(app, &id).ok()?;
            let category_limit_ms = lock(&storage.store).category_limit(category).ok()?;
            let remaining_ms = self.remaining(storage, app, &title, category, person).ok()?;
            Some(Playing { name: title.name.clone(), category: choice.into(), own_limit_ms: title.daily_limit_ms, category_limit_ms, remaining_ms })
        });
        PaneTitles { category, request, playing }
    }
}

/// Tells every pane showing `app` its status for title `id`, as the person in it sees it.
fn push_status<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, app: i64, id: &str) {
    for pane in Pane::ALL {
        let Some(webview) = handle.get_webview(pane.label()) else { continue };
        let url = lock(&shared.urls)[pane.index()].clone();
        let (token, person) = {
            let directory = read(&shared.storage.directory);
            if directory.resolve(&url).is_none_or(|a| a.id != app) {
                continue;
            }
            (directory.token(pane, app).map(str::to_string), directory.person(pane).map(|p| p.id))
        };
        let Some(person) = person else { continue };
        let Ok(title) = shared.titles.get(&shared.storage, app, person, id) else { continue };
        to_shim(&webview, json!({ "t": { "token": token, "title": title } }));
    }
}

/// After a parent changed a category or a limit: each title being played
/// tells its pages what is left of it now.
fn refresh<R: Runtime>(handle: &AppHandle<R>, shared: &Shared) {
    shared.titles.refresh(&shared.storage);
    let playing: Vec<(i64, String)> = lock(&shared.titles.sessions).iter().flatten().map(|s| (s.app, s.id.clone())).collect();
    for (app, id) in playing {
        push_status(handle, shared, app, &id);
    }
}

/// Tells a pane's page to stop: its title ran out of time or was disallowed.
/// Its pane reloads after `GRACE` unless the page stops first.
fn stop_pane(shared: &Shared, pane: Pane) {
    lock(&shared.titles.stops)[pane.index()] = Some(Instant::now() + GRACE);
}

/// The app a pane's page is in.
fn pane_app(shared: &Shared, pane: Pane) -> Option<i64> {
    let url = lock(&shared.urls)[pane.index()].clone();
    shared.storage.app_at(&url)
}

/// The pane's request, if its page still shows the app that made it.
fn take_request(shared: &Shared, pane: Pane) -> Result<Request, String> {
    let app = pane_app(shared, pane);
    let mut requests = lock(&shared.titles.requests);
    match requests[pane.index()].take() {
        Some(request) if Some(request.app) == app => Ok(request),
        _ => Err("this pane's page is not asking for anything".into()),
    }
}

/// A parent allows what a pane's page asked to play, in its own category or
/// its app's, with a daily limit of its own in minutes or none.
pub fn allow<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, category: Option<Category>, limit_minutes: Option<u32>) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    let request = take_request(shared, pane)?;
    lock(&shared.storage.store).allow_title(request.app, &request.id, &request.name, category, minutes(limit_minutes)).map_err(|e| e.to_string())?;
    push_status(handle, shared, request.app, &request.id);
    Ok(())
}

/// A parent declines, for now, what a pane's page asked to play.
pub fn dismiss(shared: &Shared, pane: Pane) {
    lock(&shared.titles.requests)[pane.index()] = None;
}

/// The app and title a pane's page is playing.
fn playing(shared: &Shared, pane: Pane) -> Result<(i64, String), String> {
    lock(&shared.titles.sessions)[pane.index()]
        .as_ref()
        .map(|s| (s.app, s.id.clone()))
        .ok_or_else(|| "this pane is not playing anything".into())
}

/// A parent changes the own daily limit of the title a pane is playing.
pub fn set_limit<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, limit_minutes: Option<u32>) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    let (app, id) = playing(shared, pane)?;
    lock(&shared.storage.store).set_title_limit(app, &id, minutes(limit_minutes)).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent puts the title a pane is playing in a category, or with `None`
/// lets it inherit its app's.
pub fn set_title_category<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, category: Option<Category>) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    let (app, id) = playing(shared, pane)?;
    lock(&shared.storage.store).set_title_category(app, &id, category).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent puts the app a pane's page is in in a category, or with `None`
/// lets it inherit the computer's default.
pub fn set_app_category<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, category: Option<Category>) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    let app = pane_app(shared, pane).ok_or("this page is not in an app")?;
    lock(&shared.storage.store).set_app_category(app, category).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent changes the category every app without its own is in.
pub fn set_default_category<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, category: Category) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    lock(&shared.storage.store).set_default_category(category).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent changes a category's daily limit, in minutes, or removes it.
pub fn set_category_limit<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, category: Category, limit_minutes: Option<u32>) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    lock(&shared.storage.store).set_category_limit(category, minutes(limit_minutes)).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent stops allowing the title a pane is playing: every pane playing
/// it is told to stop, and its play time is forgotten. Its category keeps
/// the time: that was spent.
pub fn disallow<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane) -> Result<(), String> {
    shared.storage.refuse_unsaved()?;
    let (app, id) = playing(shared, pane)?;
    let stopped: Vec<Pane> = {
        let mut sessions = shared.titles.counted();
        Pane::ALL
            .into_iter()
            .filter(|p| {
                let slot = &mut sessions[p.index()];
                let hit = slot.as_ref().is_some_and(|s| s.app == app && s.id == id);
                if hit && let Some(mut session) = slot.take() {
                    Titles::flush(&shared.storage, &mut session);
                }
                hit
            })
            .collect()
    };
    lock(&shared.storage.store).disallow_title(app, &id).map_err(|e| e.to_string())?;
    for pane in stopped {
        stop_pane(shared, pane);
    }
    push_status(handle, shared, app, &id);
    Ok(())
}

/// Counts play time once a `TICK`, writes it every `FLUSH_EVERY`, stops a
/// page whose time ran out, and reloads a pane whose page did not stop.
/// When the thread can't start, or a tick panics, play time stops being
/// counted and limits stop being applied: the toolbar says so, and the
/// panes go on. Once a tick has failed the thread goes on reloading panes
/// whose pages were told to stop; if it never started, none reloads.
pub fn spawn<R: Runtime>(handle: AppHandle<R>, shared: Arc<Shared>) {
    let (thread_handle, thread_shared) = (handle.clone(), shared.clone());
    let spawned = std::thread::Builder::new().name("titles".into()).spawn(move || {
        let (handle, shared) = (&thread_handle, &thread_shared);
        let stopped = loop {
            std::thread::sleep(TICK);
            let ticked = crate::problems::forced("play-time")
                .map_err(|e| format!("the play-time counter stopped: {e}"))
                .and_then(|()| std::panic::catch_unwind(AssertUnwindSafe(|| tick(handle, shared))).map_err(|panic| format!("the play-time counter stopped: {}", panic_message(&*panic))));
            if let Err(e) = ticked {
                break e;
            }
        };
        // Limits are off from here even if telling the pages panics.
        let _ = std::panic::catch_unwind(AssertUnwindSafe(|| {
            shared.titles.stop_counting(&shared.storage);
            refresh(handle, shared);
        }));
        crate::report(handle, shared, Problem::new(Code::PlayTime, None, &stopped));
        // A page told to stop, as by `disallow`, still reloads once its grace
        // is up. A panic here ends only the reloading.
        while std::panic::catch_unwind(AssertUnwindSafe(|| reload_stopped(handle, shared))).is_ok() {
            std::thread::sleep(TICK);
        }
    });
    if let Err(e) = spawned {
        shared.titles.stop_counting(&shared.storage);
        crate::report(&handle, &shared, Problem::new(Code::PlayTime, None, &format!("no thread for the play-time counter: {e}")));
    }
}

/// A page that was told to stop and did not: reload its pane, wherever
/// `history.pushState` has put its address since. Runs whether or not play time is still being
/// counted.
fn reload_stopped<R: Runtime>(handle: &AppHandle<R>, shared: &Shared) {
    for pane in shared.titles.due_stops(Instant::now()) {
        if let Some(webview) = handle.get_webview(pane.label()) {
            let _ = webview.eval("location.reload()");
        }
    }
}

fn tick<R: Runtime>(handle: &AppHandle<R>, shared: &Shared) {
    let storage = &shared.storage;
    let titles = &shared.titles;
    let day = storage.time.today();
    {
        let mut sessions = titles.counted();
        for session in sessions.iter_mut().flatten() {
            if session.day != day || session.flushed.elapsed() >= FLUSH_EVERY {
                Titles::flush(storage, session);
                session.day = day;
            }
        }
    }
    let mut ran_out: Vec<(Pane, i64, String)> = Vec::new();
    let mut toolbar = false;
    for pane in Pane::ALL {
        let Some((app, id, person, category)) =
            lock(&titles.sessions)[pane.index()].as_ref().map(|s| (s.app, s.id.clone(), s.person, s.category))
        else {
            continue;
        };
        let Ok(Some((title, _))) = Titles::lookup(storage, app, &id) else { continue };
        let Ok(left) = titles.remaining(storage, app, &title, category, person) else { continue };
        let mut sessions = lock(&titles.sessions);
        let Some(session) = sessions[pane.index()].as_mut() else { continue };
        if left == Some(0) {
            if let Some(mut session) = sessions[pane.index()].take() {
                Titles::flush(storage, &mut session);
            }
            ran_out.push((pane, app, id));
        } else if session.shown_minutes != left.map(|ms| ms / 60_000) {
            session.shown_minutes = left.map(|ms| ms / 60_000);
            toolbar = true;
        }
    }
    for (pane, app, id) in &ran_out {
        stop_pane(shared, *pane);
        push_status(handle, shared, *app, id);
    }

    reload_stopped(handle, shared);

    if toolbar || !ran_out.is_empty() {
        crate::notify_toolbar(handle, shared);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bounce_store::UrlScope;

    #[test]
    fn with_saving_off_titles_answer_without_counting_or_limiting() {
        // The store would not open: no apps, so no page can call
        // `bounce.titles`. Asked anyway, nothing panics and nothing is counted.
        let storage = Storage::unsaved();
        let titles = Titles::default();
        let person = storage.pane_person(Pane::Left).unwrap();
        assert_eq!(serde_json::to_value(categories(&storage)).unwrap()["default"], "candy");
        assert!(titles.pane_summary(&storage, Pane::Left, None).playing.is_none());
        assert_eq!(titles.get(&storage, 99, person, "rom").unwrap()["approved"], json!(false));
        assert!(titles.play(&storage, Pane::Left, 99, person, Some("rom")).is_err());
        assert!(lock(&titles.sessions).iter().all(Option::is_none));
        titles.page_left(&storage, Pane::Left);
        // Every parent's change to a title, category or limit is refused first.
        assert!(storage.refuse_unsaved().unwrap_err().starts_with("saving is off"));
    }

    fn storage() -> (Storage, std::path::PathBuf, i64, i64) {
        let dir = std::env::temp_dir().join(format!("bounce-titles-test-{}", bounce_store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = Storage::open(&dir.join("store.sqlite3")).unwrap();
        let app = lock(&storage.store).add_app("Retro", UrlScope::of_page("https://retro.example/").unwrap()).unwrap();
        storage.reload(None).unwrap();
        let person = read(&storage.directory).person(Pane::Left).unwrap().id;
        (storage, dir, app.id, person)
    }

    #[test]
    fn a_title_nobody_allowed_is_asked_for_and_cannot_be_played() {
        let (storage, dir, app, person) = storage();
        let titles = Titles::default();
        let (reply, ask) = titles.request(&storage, Pane::Left, app, person, "rom", " Game ").unwrap();
        assert_eq!(reply, json!({ "id": "rom", "approved": false, "remainingMs": null }));
        assert!(ask);
        // Asking again for the same thing tells the toolbar nothing new.
        assert!(!titles.request(&storage, Pane::Left, app, person, "rom", "Game").unwrap().1);
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some(app)).request.as_deref(), Some("Game"));
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some(99)).request, None);
        assert_eq!(titles.pane_summary(&storage, Pane::Right, Some(app)).request, None);
        assert!(titles.play(&storage, Pane::Left, app, person, Some("rom")).is_err());
        assert!(titles.request(&storage, Pane::Left, app, person, "rom", "  ").is_err());
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_allowed_title_plays_until_its_time_is_used() {
        let (storage, dir, app, person) = storage();
        let titles = Titles::default();
        lock(&storage.store).allow_title(app, "rom", "Game", None, Some(60_000)).unwrap();
        let reply = titles.play(&storage, Pane::Left, app, person, Some("rom")).unwrap();
        assert_eq!((reply["approved"].clone(), reply["remainingMs"].as_i64().unwrap() > 59_000), (json!(true), true));
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some(app)).playing.unwrap().name, "Game");
        titles.end(&storage, Pane::Left);
        assert!(titles.pane_summary(&storage, Pane::Left, Some(app)).playing.is_none());

        lock(&storage.store).add_play_time(app, "rom", person, storage.time.today(), 60_000).unwrap();
        let (reply, ask) = titles.request(&storage, Pane::Left, app, person, "rom", "Game").unwrap();
        assert_eq!((reply["remainingMs"].as_i64(), ask), (Some(0), false));
        assert!(titles.play(&storage, Pane::Left, app, person, Some("rom")).is_err());
        // Without a limit there is always time.
        lock(&storage.store).set_title_limit(app, "rom", None).unwrap();
        assert_eq!(titles.play(&storage, Pane::Left, app, person, Some("rom")).unwrap()["remainingMs"], json!(null));
        // Stopping is a play of nothing.
        assert_eq!(titles.play(&storage, Pane::Left, app, person, None).unwrap(), json!(null));
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_lesser_of_a_titles_limit_and_its_categorys_is_what_is_left() {
        let (storage, dir, app, person) = storage();
        let titles = Titles::default();
        let day = storage.time.today();
        {
            let mut store = lock(&storage.store);
            store.allow_title(app, "rom", "Game", None, Some(30 * 60_000)).unwrap();
            store.allow_title(app, "math", "Math", Some(Category::Veggies), None).unwrap();
            store.set_category_limit(Category::Candy, Some(10 * 60_000)).unwrap();
            store.add_category_time(person, day, Category::Candy, 4 * 60_000).unwrap();
        }
        let left = |id: &str| titles.get(&storage, app, person, id).unwrap()["remainingMs"].as_i64();
        // Candy by default: 6 of its category's 10 minutes are left, fewer than the title's 30.
        assert_eq!(left("rom"), Some(6 * 60_000));
        // Veggies, by its own choice, has no limit.
        assert_eq!(left("math"), None);
        // Moving the app to veggies moves the title that inherits from it.
        lock(&storage.store).set_app_category(app, Some(Category::Veggies)).unwrap();
        assert_eq!(left("rom"), Some(30 * 60_000));
        lock(&storage.store).set_category_limit(Category::Veggies, Some(0)).unwrap();
        assert_eq!(left("math"), Some(0));
        assert!(titles.play(&storage, Pane::Left, app, person, Some("math")).is_err());
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn counted_time_is_written_to_the_title_and_its_category_when_play_stops() {
        let (storage, dir, app, person) = storage();
        let titles = Titles::default();
        lock(&storage.store).allow_title(app, "rom", "Game", None, Some(3_600_000)).unwrap();
        titles.play(&storage, Pane::Left, app, person, Some("rom")).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        titles.page_left(&storage, Pane::Left);
        let store = lock(&storage.store);
        let written = store.played_ms(app, "rom", person, storage.time.today()).unwrap();
        assert!(written >= 30, "{written}");
        assert_eq!(store.category_played_ms(person, storage.time.today(), Category::Candy).unwrap(), written);
        drop(store);
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn once_the_counter_stopped_no_limit_applies_and_no_time_is_counted() {
        let (storage, dir, app, person) = storage();
        let titles = Titles::default();
        lock(&storage.store).allow_title(app, "rom", "Game", None, Some(60_000)).unwrap();
        titles.play(&storage, Pane::Left, app, person, Some("rom")).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        titles.stop_counting(&storage);
        // What was counted before the stop is kept.
        let before = lock(&storage.store).played_ms(app, "rom", person, storage.time.today()).unwrap();
        assert!(before >= 30, "{before}");
        assert_eq!(titles.get(&storage, app, person, "rom").unwrap()["remainingMs"], json!(null));

        // A title with no time left today plays, with no limit, and its time is not written.
        lock(&storage.store).add_play_time(app, "rom", person, storage.time.today(), 60_000).unwrap();
        assert_eq!(titles.request(&storage, Pane::Left, app, person, "rom", "Game").unwrap().0["remainingMs"], json!(null));
        assert_eq!(titles.play(&storage, Pane::Left, app, person, Some("rom")).unwrap()["remainingMs"], json!(null));
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some(app)).playing.unwrap().remaining_ms, None);
        std::thread::sleep(Duration::from_millis(30));
        titles.page_left(&storage, Pane::Left);
        let store = lock(&storage.store);
        assert_eq!(store.played_ms(app, "rom", person, storage.time.today()).unwrap(), before + 60_000);
        assert_eq!(store.category_played_ms(person, storage.time.today(), Category::Candy).unwrap(), before);
        drop(store);
        // A title no parent allowed is still refused.
        assert!(titles.play(&storage, Pane::Left, app, person, Some("other")).is_err());
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stop_comes_due_after_its_grace_once_the_counter_stopped() {
        let storage = Storage::unsaved();
        let titles = Titles::default();
        titles.stop_counting(&storage);
        let now = Instant::now();
        lock(&titles.stops)[Pane::Right.index()] = Some(now + GRACE);
        assert!(titles.due_stops(now).is_empty());
        assert_eq!(titles.due_stops(now + GRACE), [Pane::Right]);
        // Each stop reloads its pane once.
        assert!(titles.due_stops(now + GRACE).is_empty());
        // Another document in the pane is not the one told to stop.
        lock(&titles.stops)[Pane::Right.index()] = Some(now + GRACE);
        titles.page_left(&storage, Pane::Right);
        assert!(titles.due_stops(now + GRACE).is_empty());
    }

    #[test]
    fn one_person_in_both_panes_is_counted_once() {
        let (storage, dir, app, person) = storage();
        let titles = Titles::default();
        {
            let mut store = lock(&storage.store);
            store.allow_title(app, "a", "A", None, None).unwrap();
            store.allow_title(app, "b", "B", None, None).unwrap();
        }
        titles.play(&storage, Pane::Left, app, person, Some("a")).unwrap();
        titles.play(&storage, Pane::Right, app, person, Some("b")).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        titles.end(&storage, Pane::Left);
        titles.end(&storage, Pane::Right);
        let store = lock(&storage.store);
        let (a, b) = (store.played_ms(app, "a", person, storage.time.today()).unwrap(), store.played_ms(app, "b", person, storage.time.today()).unwrap());
        let candy = store.category_played_ms(person, storage.time.today(), Category::Candy).unwrap();
        // Each title counts its own time, but candy counts the overlap once.
        assert!(a >= 50 && b >= 50, "{a} {b}");
        assert!(candy < a + b && candy >= a, "{candy} {a} {b}");
        drop(store);
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
