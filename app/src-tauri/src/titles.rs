//! Titles in an app (`bounce.titles`): a page asks to play one, a parent
//! allows it in the toolbar, and the app counts each profile's play time
//! against the title's own limit and its category's, and stops the page when
//! either runs out. Contract: docs/specs/titles.md.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bounce_core::Pane;
use bounce_store::{Category, Choice, Error, Title};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime};

use crate::storage::{Storage, to_shim};
use crate::{Shared, pane_index};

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
    app: String,
    id: String,
    name: String,
}

/// A title a page in a pane is playing now.
struct Session {
    app: String,
    id: String,
    profile: String,
    category: Category,
    /// The title's own daily limit.
    own_limit: Option<i64>,
    /// Play time counted since the last write to the store, toward the
    /// title and toward its category.
    title_ms: i64,
    category_ms: i64,
    /// When play time was last counted, and last written.
    counted: Instant,
    flushed: Instant,
    /// The local day the unwritten time belongs to.
    day: String,
    /// The whole minutes left when the toolbar was last told.
    shown_minutes: Option<i64>,
}

/// A page that has been told to stop, and when its pane reloads if it has not.
struct Stop {
    app: String,
    deadline: Instant,
}

#[derive(Default)]
pub struct Titles {
    requests: Mutex<[Option<Request>; 2]>,
    sessions: Mutex<[Option<Session>; 2]>,
    stops: Mutex<[Option<Stop>; 2]>,
}

/// The local date play time is counted under.
fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn minutes(ms: Option<u32>) -> Option<i64> {
    ms.map(|m| i64::from(m) * 60_000)
}

pub fn parse_category(category: &str) -> Result<Category, String> {
    Category::parse(category).ok_or_else(|| format!("no category {category:?}"))
}

/// Counts the time since each session was last counted. A profile playing in
/// both panes is counted once: the right pane's time does not count toward a
/// title, or a category, the left pane's session already counts it toward.
fn count(sessions: &mut [Option<Session>; 2]) {
    let now = Instant::now();
    let left = sessions[0].as_ref().map(|s| (s.profile.clone(), s.app.clone(), s.id.clone(), s.category));
    for (i, slot) in sessions.iter_mut().enumerate() {
        let Some(s) = slot.as_mut() else { continue };
        let ms = now.duration_since(s.counted).as_millis() as i64;
        s.counted = now;
        let twin = left.as_ref().filter(|_| i == 1).filter(|l| l.0 == s.profile);
        if twin.is_none_or(|l| l.1 != s.app || l.2 != s.id) {
            s.title_ms += ms;
        }
        if twin.is_none_or(|l| l.3 != s.category) {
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

/// The household's categories, for the toolbar.
#[derive(Clone, Serialize)]
pub struct Categories {
    default: &'static str,
    /// Each category's daily limit, or `null` for none.
    limits: serde_json::Map<String, serde_json::Value>,
}

pub fn categories(storage: &Storage) -> Categories {
    let store = storage.store.lock().unwrap();
    let limits = Category::ALL.into_iter().map(|c| (c.as_str().to_string(), json!(store.category_limit(c).ok().flatten()))).collect();
    Categories { default: store.default_category().unwrap_or(Category::Candy).as_str(), limits }
}

impl Titles {
    /// Play time a profile has had with a title today: written, plus counted
    /// in any pane and not yet written.
    fn title_played(&self, storage: &Storage, app: &str, id: &str, profile: &str) -> Result<i64, Error> {
        let day = today();
        let written = storage.store.lock().unwrap().played_ms(app, id, profile, &day)?;
        let mut sessions = self.sessions.lock().unwrap();
        count(&mut sessions);
        let live: i64 = sessions.iter().flatten().filter(|s| s.app == app && s.id == id && s.profile == profile && s.day == day).map(|s| s.title_ms).sum();
        Ok(written + live)
    }

    fn category_played(&self, storage: &Storage, profile: &str, category: Category) -> Result<i64, Error> {
        let day = today();
        let written = storage.store.lock().unwrap().category_played_ms(profile, &day, category)?;
        let mut sessions = self.sessions.lock().unwrap();
        count(&mut sessions);
        let live: i64 = sessions.iter().flatten().filter(|s| s.profile == profile && s.category == category && s.day == day).map(|s| s.category_ms).sum();
        Ok(written + live)
    }

    /// What is left today of a title's own limit and its category's, whichever
    /// is less; `None` when neither has a limit.
    fn remaining(&self, storage: &Storage, app: &str, title: &Title, category: Category, profile: &str) -> Result<Option<i64>, Error> {
        let category_limit = storage.store.lock().unwrap().category_limit(category)?;
        let own = match title.daily_limit_ms {
            Some(limit) => Some(limit - self.title_played(storage, app, &title.id, profile)?),
            None => None,
        };
        let shared = match category_limit {
            Some(limit) => Some(limit - self.category_played(storage, profile, category)?),
            None => None,
        };
        Ok(own.into_iter().chain(shared).min().map(|ms| ms.max(0)))
    }

    /// An allowed title and its category, or none.
    fn lookup(storage: &Storage, app: &str, id: &str) -> Result<Option<(Title, Category)>, Error> {
        let store = storage.store.lock().unwrap();
        let Some(title) = store.title(app, id)? else { return Ok(None) };
        let category = store.title_category(app, id)?.category();
        Ok(Some((title, category)))
    }

    /// A page's `bounce.titles.get`.
    pub fn get(&self, storage: &Storage, app: &str, profile: &str, id: &str) -> Result<serde_json::Value, Error> {
        let Some((title, category)) = Self::lookup(storage, app, id)? else { return Ok(status(id, None, None)) };
        let remaining = self.remaining(storage, app, &title, category, profile)?;
        Ok(status(id, Some(&title), remaining))
    }

    /// A page's `bounce.titles.request`: its status, and if no parent has
    /// allowed it, the question the toolbar now asks. True in the second
    /// value when the toolbar must be told.
    pub fn request(&self, storage: &Storage, pane: Pane, app: &str, profile: &str, id: &str, name: &str) -> Result<(serde_json::Value, bool), Error> {
        let name = bounce_store::normalize_title_name(name)?;
        let reply = self.get(storage, app, profile, id)?;
        if reply["approved"] == json!(true) {
            return Ok((reply, false));
        }
        let request = Request { app: app.into(), id: id.into(), name };
        let mut requests = self.requests.lock().unwrap();
        let changed = requests[pane_index(pane)].as_ref() != Some(&request);
        requests[pane_index(pane)] = Some(request);
        Ok((reply, changed))
    }

    /// A page's `bounce.titles.play`: starts counting play time for a title
    /// a parent allowed, with time left today, or with no ID stops counting.
    pub fn play(&self, storage: &Storage, pane: Pane, app: &str, profile: &str, id: Option<&str>) -> Result<serde_json::Value, (&'static str, String)> {
        let refuse = |e: Error| ("Error", e.to_string());
        self.end(storage, pane);
        self.stops.lock().unwrap()[pane_index(pane)] = None;
        let Some(id) = id else { return Ok(serde_json::Value::Null) };
        let Some((title, category)) = Self::lookup(storage, app, id).map_err(refuse)? else {
            return Err(("Error", "a parent has not allowed this title".into()));
        };
        let remaining = self.remaining(storage, app, &title, category, profile).map_err(refuse)?;
        if remaining == Some(0) {
            return Err(("Error", "no time left for this title today".into()));
        }
        let now = Instant::now();
        self.sessions.lock().unwrap()[pane_index(pane)] = Some(Session {
            app: app.into(),
            id: id.into(),
            profile: profile.into(),
            category,
            own_limit: title.daily_limit_ms,
            title_ms: 0,
            category_ms: 0,
            counted: now,
            flushed: now,
            day: today(),
            shown_minutes: remaining.map(|ms| ms / 60_000),
        });
        Ok(status(id, Some(&title), remaining))
    }

    /// Writes a session's counted time. Its time must be counted first.
    fn flush(storage: &Storage, session: &mut Session) {
        let (title_ms, category_ms) = (std::mem::take(&mut session.title_ms), std::mem::take(&mut session.category_ms));
        let mut store = storage.store.lock().unwrap();
        let written = store
            .add_play_time(&session.app, &session.id, &session.profile, &session.day, title_ms)
            .and_then(|()| store.add_category_time(&session.profile, &session.day, session.category, category_ms));
        if let Err(e) = written {
            eprintln!("titles: play time not saved: {e}");
        }
        session.flushed = Instant::now();
    }

    /// Stops counting play time in a pane: its page stopped, or left.
    pub fn end(&self, storage: &Storage, pane: Pane) {
        let mut sessions = self.sessions.lock().unwrap();
        count(&mut sessions);
        if let Some(mut session) = sessions[pane_index(pane)].take() {
            Self::flush(storage, &mut session);
        }
    }

    /// A pane started loading a new document: whatever its page was playing
    /// or asking for is over.
    pub fn page_left(&self, storage: &Storage, pane: Pane) {
        self.end(storage, pane);
        self.requests.lock().unwrap()[pane_index(pane)] = None;
        self.stops.lock().unwrap()[pane_index(pane)] = None;
    }

    /// A parent changed a category, or a limit: write what each session
    /// counted under the old one, then read what each plays under now.
    fn refresh(&self, storage: &Storage) {
        let mut sessions = self.sessions.lock().unwrap();
        count(&mut sessions);
        for session in sessions.iter_mut().flatten() {
            Self::flush(storage, session);
            if let Ok(Some((title, category))) = Self::lookup(storage, &session.app, &session.id) {
                session.category = category;
                session.own_limit = title.daily_limit_ms;
            }
            session.shown_minutes = None;
        }
    }

    pub fn pane_summary(&self, storage: &Storage, pane: Pane, app: Option<&str>) -> PaneTitles {
        let category = app.and_then(|app| storage.store.lock().unwrap().app_category(app).ok()).map(ChoiceState::from);
        let request = self.requests.lock().unwrap()[pane_index(pane)].clone().filter(|r| Some(r.app.as_str()) == app).map(|r| r.name);
        let session = self.sessions.lock().unwrap()[pane_index(pane)].as_ref().map(|s| (s.app.clone(), s.id.clone(), s.profile.clone()));
        let playing = session.and_then(|(app, id, profile)| {
            let (title, category) = Self::lookup(storage, &app, &id).ok()??;
            // Each in its own statement: a guard in a struct literal lives to its end.
            let choice = storage.store.lock().unwrap().title_category(&app, &id).ok()?;
            let category_limit_ms = storage.store.lock().unwrap().category_limit(category).ok()?;
            let remaining_ms = self.remaining(storage, &app, &title, category, &profile).ok()?;
            Some(Playing { name: title.name.clone(), category: choice.into(), own_limit_ms: title.daily_limit_ms, category_limit_ms, remaining_ms })
        });
        PaneTitles { category, request, playing }
    }
}

/// Tells every pane showing `app` its status for title `id`, as its own profile sees it.
fn push_status<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, app: &str, id: &str) {
    for pane in Pane::ALL {
        let Some(webview) = handle.get_webview(pane.label()) else { continue };
        let url = shared.urls.lock().unwrap()[pane_index(pane)].clone();
        let (token, profile) = {
            let directory = shared.storage.directory.read().unwrap();
            if directory.resolve(&url).is_none_or(|a| a.id != app) {
                continue;
            }
            (directory.token(pane, app).map(str::to_string), directory.profiles[pane_index(pane)].id.clone())
        };
        let Ok(title) = shared.titles.get(&shared.storage, app, &profile, id) else { continue };
        to_shim(&webview, json!({ "t": { "token": token, "title": title } }));
    }
}

/// After a parent changed a category or a limit: each title being played
/// tells its pages what is left of it now.
fn refresh<R: Runtime>(handle: &AppHandle<R>, shared: &Shared) {
    shared.titles.refresh(&shared.storage);
    let playing: Vec<(String, String)> = shared.titles.sessions.lock().unwrap().iter().flatten().map(|s| (s.app.clone(), s.id.clone())).collect();
    for (app, id) in playing {
        push_status(handle, shared, &app, &id);
    }
}

/// Tells a pane's page to stop: its title ran out of time or was disallowed.
/// Its pane reloads after `GRACE` unless the page stops first.
fn stop_pane(shared: &Shared, pane: Pane, app: &str) {
    shared.titles.stops.lock().unwrap()[pane_index(pane)] = Some(Stop { app: app.into(), deadline: Instant::now() + GRACE });
}

/// The app a pane's page is in.
fn pane_app(shared: &Shared, pane: Pane) -> Option<String> {
    let url = shared.urls.lock().unwrap()[pane_index(pane)].clone();
    shared.storage.app_at(&url)
}

/// The pane's request, if its page still shows the app that made it.
fn take_request(shared: &Shared, pane: Pane) -> Result<Request, String> {
    let app = pane_app(shared, pane);
    let mut requests = shared.titles.requests.lock().unwrap();
    match requests[pane_index(pane)].take() {
        Some(request) if Some(&request.app) == app.as_ref() => Ok(request),
        _ => Err("this pane's page is not asking for anything".into()),
    }
}

/// A parent allows what a pane's page asked to play, in its own category or
/// its app's, with a daily limit of its own in minutes or none.
pub fn allow<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, category: Option<Category>, limit_minutes: Option<u32>) -> Result<(), String> {
    let request = take_request(shared, pane)?;
    shared.storage.store.lock().unwrap().allow_title(&request.app, &request.id, &request.name, category, minutes(limit_minutes)).map_err(|e| e.to_string())?;
    push_status(handle, shared, &request.app, &request.id);
    Ok(())
}

/// A parent declines, for now, what a pane's page asked to play.
pub fn dismiss(shared: &Shared, pane: Pane) {
    shared.titles.requests.lock().unwrap()[pane_index(pane)] = None;
}

/// The app and title a pane's page is playing.
fn playing(shared: &Shared, pane: Pane) -> Result<(String, String), String> {
    shared.titles.sessions.lock().unwrap()[pane_index(pane)]
        .as_ref()
        .map(|s| (s.app.clone(), s.id.clone()))
        .ok_or_else(|| "this pane is not playing anything".into())
}

/// A parent changes the own daily limit of the title a pane is playing.
pub fn set_limit<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, limit_minutes: Option<u32>) -> Result<(), String> {
    let (app, id) = playing(shared, pane)?;
    shared.storage.store.lock().unwrap().set_title_limit(&app, &id, minutes(limit_minutes)).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent puts the title a pane is playing in a category, or with `None`
/// lets it inherit its app's.
pub fn set_title_category<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, category: Option<Category>) -> Result<(), String> {
    let (app, id) = playing(shared, pane)?;
    shared.storage.store.lock().unwrap().set_title_category(&app, &id, category).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent puts the app a pane's page is in in a category, or with `None`
/// lets it inherit the household default.
pub fn set_app_category<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, category: Option<Category>) -> Result<(), String> {
    let app = pane_app(shared, pane).ok_or("this page is not in an app")?;
    shared.storage.store.lock().unwrap().set_app_category(&app, category).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent changes the category every app without its own is in.
pub fn set_default_category<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, category: Category) -> Result<(), String> {
    shared.storage.store.lock().unwrap().set_default_category(category).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent changes a category's daily limit, in minutes, or removes it.
pub fn set_category_limit<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, category: Category, limit_minutes: Option<u32>) -> Result<(), String> {
    shared.storage.store.lock().unwrap().set_category_limit(category, minutes(limit_minutes)).map_err(|e| e.to_string())?;
    refresh(handle, shared);
    Ok(())
}

/// A parent stops allowing the title a pane is playing: every pane playing
/// it is told to stop, and its play time is forgotten. Its category keeps
/// the time: that was spent.
pub fn disallow<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane) -> Result<(), String> {
    let (app, id) = playing(shared, pane)?;
    let stopped: Vec<Pane> = {
        let mut sessions = shared.titles.sessions.lock().unwrap();
        count(&mut sessions);
        Pane::ALL
            .into_iter()
            .filter(|p| {
                let slot = &mut sessions[pane_index(*p)];
                let hit = slot.as_ref().is_some_and(|s| s.app == app && s.id == id);
                if hit && let Some(mut session) = slot.take() {
                    Titles::flush(&shared.storage, &mut session);
                }
                hit
            })
            .collect()
    };
    shared.storage.store.lock().unwrap().disallow_title(&app, &id).map_err(|e| e.to_string())?;
    for pane in stopped {
        stop_pane(shared, pane, &app);
    }
    push_status(handle, shared, &app, &id);
    Ok(())
}

/// Counts play time once a `TICK`, writes it every `FLUSH_EVERY`, stops a
/// page whose time ran out, and reloads a pane whose page did not stop.
pub fn spawn<R: Runtime>(handle: AppHandle<R>, shared: Arc<Shared>) {
    std::thread::Builder::new()
        .name("titles".into())
        .spawn(move || {
            loop {
                std::thread::sleep(TICK);
                tick(&handle, &shared);
            }
        })
        .expect("spawn the titles thread");
}

fn tick<R: Runtime>(handle: &AppHandle<R>, shared: &Shared) {
    let storage = &shared.storage;
    let titles = &shared.titles;
    let day = today();
    {
        let mut sessions = titles.sessions.lock().unwrap();
        count(&mut sessions);
        for session in sessions.iter_mut().flatten() {
            if session.day != day || session.flushed.elapsed() >= FLUSH_EVERY {
                Titles::flush(storage, session);
                session.day = day.clone();
            }
        }
    }
    let mut ran_out: Vec<(Pane, String, String)> = Vec::new();
    let mut toolbar = false;
    for pane in Pane::ALL {
        let Some((app, id, profile, category)) =
            titles.sessions.lock().unwrap()[pane_index(pane)].as_ref().map(|s| (s.app.clone(), s.id.clone(), s.profile.clone(), s.category))
        else {
            continue;
        };
        let Ok(Some((title, _))) = Titles::lookup(storage, &app, &id) else { continue };
        let Ok(left) = titles.remaining(storage, &app, &title, category, &profile) else { continue };
        let mut sessions = titles.sessions.lock().unwrap();
        let Some(session) = sessions[pane_index(pane)].as_mut() else { continue };
        if left == Some(0) {
            let mut session = sessions[pane_index(pane)].take().unwrap();
            Titles::flush(storage, &mut session);
            ran_out.push((pane, app, id));
        } else if session.shown_minutes != left.map(|ms| ms / 60_000) {
            session.shown_minutes = left.map(|ms| ms / 60_000);
            toolbar = true;
        }
    }
    for (pane, app, id) in &ran_out {
        stop_pane(shared, *pane, app);
        push_status(handle, shared, app, id);
    }

    // A page that was told to stop and did not: reload its pane, if it still shows that app.
    for pane in Pane::ALL {
        let due = {
            let mut stops = titles.stops.lock().unwrap();
            match &stops[pane_index(pane)] {
                Some(stop) if Instant::now() >= stop.deadline => stops[pane_index(pane)].take(),
                _ => None,
            }
        };
        let Some(stop) = due else { continue };
        let url = shared.urls.lock().unwrap()[pane_index(pane)].clone();
        let same_app = storage.directory.read().unwrap().resolve(&url).is_some_and(|a| a.id == stop.app);
        if same_app && let Some(webview) = handle.get_webview(pane.label()) {
            let _ = webview.eval("location.reload()");
        }
    }

    if toolbar || !ran_out.is_empty() {
        crate::notify_toolbar(handle, shared);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bounce_store::UrlScope;

    fn storage() -> (Storage, std::path::PathBuf, String, String) {
        let dir = std::env::temp_dir().join(format!("bounce-titles-test-{}", bounce_store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = Storage::open(&dir.join("store.sqlite3")).unwrap();
        let app = storage.store.lock().unwrap().add_app("Retro", UrlScope::of_page("https://retro.example/").unwrap()).unwrap();
        storage.reload().unwrap();
        let profile = storage.directory.read().unwrap().profiles[0].id.clone();
        (storage, dir, app.id, profile)
    }

    #[test]
    fn a_title_nobody_allowed_is_asked_for_and_cannot_be_played() {
        let (storage, dir, app, profile) = storage();
        let titles = Titles::default();
        let (reply, ask) = titles.request(&storage, Pane::Left, &app, &profile, "rom", " Game ").unwrap();
        assert_eq!(reply, json!({ "id": "rom", "approved": false, "remainingMs": null }));
        assert!(ask);
        // Asking again for the same thing tells the toolbar nothing new.
        assert!(!titles.request(&storage, Pane::Left, &app, &profile, "rom", "Game").unwrap().1);
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some(&app)).request.as_deref(), Some("Game"));
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some("other app")).request, None);
        assert_eq!(titles.pane_summary(&storage, Pane::Right, Some(&app)).request, None);
        assert!(titles.play(&storage, Pane::Left, &app, &profile, Some("rom")).is_err());
        assert!(titles.request(&storage, Pane::Left, &app, &profile, "rom", "  ").is_err());
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_allowed_title_plays_until_its_time_is_used() {
        let (storage, dir, app, profile) = storage();
        let titles = Titles::default();
        storage.store.lock().unwrap().allow_title(&app, "rom", "Game", None, Some(60_000)).unwrap();
        let reply = titles.play(&storage, Pane::Left, &app, &profile, Some("rom")).unwrap();
        assert_eq!((reply["approved"].clone(), reply["remainingMs"].as_i64().unwrap() > 59_000), (json!(true), true));
        assert_eq!(titles.pane_summary(&storage, Pane::Left, Some(&app)).playing.unwrap().name, "Game");
        titles.end(&storage, Pane::Left);
        assert!(titles.pane_summary(&storage, Pane::Left, Some(&app)).playing.is_none());

        storage.store.lock().unwrap().add_play_time(&app, "rom", &profile, &today(), 60_000).unwrap();
        let (reply, ask) = titles.request(&storage, Pane::Left, &app, &profile, "rom", "Game").unwrap();
        assert_eq!((reply["remainingMs"].as_i64(), ask), (Some(0), false));
        assert!(titles.play(&storage, Pane::Left, &app, &profile, Some("rom")).is_err());
        // Without a limit there is always time.
        storage.store.lock().unwrap().set_title_limit(&app, "rom", None).unwrap();
        assert_eq!(titles.play(&storage, Pane::Left, &app, &profile, Some("rom")).unwrap()["remainingMs"], json!(null));
        // Stopping is a play of nothing.
        assert_eq!(titles.play(&storage, Pane::Left, &app, &profile, None).unwrap(), json!(null));
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_lesser_of_a_titles_limit_and_its_categorys_is_what_is_left() {
        let (storage, dir, app, profile) = storage();
        let titles = Titles::default();
        let day = today();
        {
            let mut store = storage.store.lock().unwrap();
            store.allow_title(&app, "rom", "Game", None, Some(30 * 60_000)).unwrap();
            store.allow_title(&app, "math", "Math", Some(Category::Veggies), None).unwrap();
            store.set_category_limit(Category::Candy, Some(10 * 60_000)).unwrap();
            store.add_category_time(&profile, &day, Category::Candy, 4 * 60_000).unwrap();
        }
        let left = |id: &str| titles.get(&storage, &app, &profile, id).unwrap()["remainingMs"].as_i64();
        // Candy by default: 6 of its category's 10 minutes are left, fewer than the title's 30.
        assert_eq!(left("rom"), Some(6 * 60_000));
        // Veggies, by its own choice, has no limit.
        assert_eq!(left("math"), None);
        // Moving the app to veggies moves the title that inherits from it.
        storage.store.lock().unwrap().set_app_category(&app, Some(Category::Veggies)).unwrap();
        assert_eq!(left("rom"), Some(30 * 60_000));
        storage.store.lock().unwrap().set_category_limit(Category::Veggies, Some(0)).unwrap();
        assert_eq!(left("math"), Some(0));
        assert!(titles.play(&storage, Pane::Left, &app, &profile, Some("math")).is_err());
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn counted_time_is_written_to_the_title_and_its_category_when_play_stops() {
        let (storage, dir, app, profile) = storage();
        let titles = Titles::default();
        storage.store.lock().unwrap().allow_title(&app, "rom", "Game", None, Some(3_600_000)).unwrap();
        titles.play(&storage, Pane::Left, &app, &profile, Some("rom")).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        titles.page_left(&storage, Pane::Left);
        let store = storage.store.lock().unwrap();
        let written = store.played_ms(&app, "rom", &profile, &today()).unwrap();
        assert!(written >= 30, "{written}");
        assert_eq!(store.category_played_ms(&profile, &today(), Category::Candy).unwrap(), written);
        drop(store);
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_profile_in_both_panes_is_counted_once() {
        let (storage, dir, app, profile) = storage();
        let titles = Titles::default();
        {
            let mut store = storage.store.lock().unwrap();
            store.allow_title(&app, "a", "A", None, None).unwrap();
            store.allow_title(&app, "b", "B", None, None).unwrap();
        }
        titles.play(&storage, Pane::Left, &app, &profile, Some("a")).unwrap();
        titles.play(&storage, Pane::Right, &app, &profile, Some("b")).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        titles.end(&storage, Pane::Left);
        titles.end(&storage, Pane::Right);
        let store = storage.store.lock().unwrap();
        let (a, b) = (store.played_ms(&app, "a", &profile, &today()).unwrap(), store.played_ms(&app, "b", &profile, &today()).unwrap());
        let candy = store.category_played_ms(&profile, &today(), Category::Candy).unwrap();
        // Each title counts its own time, but candy counts the overlap once.
        assert!(a >= 50 && b >= 50, "{a} {b}");
        assert!(candy < a + b && candy >= a, "{candy} {a} {b}");
        drop(store);
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
