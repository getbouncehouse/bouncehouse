//! Titles in an app (`bounce.titles`): a page asks to play one, a parent
//! allows it in the toolbar with a daily limit, and the app counts each
//! profile's play time against that limit and stops the page when it runs out.
//! Contract: docs/specs/titles.md.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bounce_core::Pane;
use bounce_store::{Error, Title};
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
    name: String,
    profile: String,
    limit: Option<i64>,
    /// Play time counted since the last write to the store.
    unflushed_ms: i64,
    /// When play time was last counted, and last written.
    counted: Instant,
    flushed: Instant,
    /// The local day the unflushed time belongs to.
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

/// What a page sees of a title.
fn status(id: &str, title: Option<&Title>, remaining: Option<i64>) -> serde_json::Value {
    json!({ "id": id, "approved": title.is_some(), "remainingMs": title.and(remaining) })
}

/// What the toolbar shows of a pane's titles.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneTitles {
    /// The name of the title this pane's page asked a parent for.
    pub request: Option<String>,
    /// The title this pane's page is playing.
    pub playing: Option<Playing>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playing {
    pub name: String,
    pub limit_ms: Option<i64>,
    pub remaining_ms: Option<i64>,
}

impl Titles {
    /// Play time a profile has had with a title today: written, plus counted
    /// in any pane and not yet written.
    fn played(&self, storage: &Storage, app: &str, id: &str, profile: &str) -> Result<i64, Error> {
        let day = today();
        let written = storage.store.lock().unwrap().played_ms(app, id, profile, &day)?;
        let live: i64 = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .flatten()
            .filter(|s| s.app == app && s.id == id && s.profile == profile && s.day == day)
            .map(|s| s.unflushed_ms + s.counted.elapsed().as_millis() as i64)
            .sum();
        Ok(written + live)
    }

    fn remaining(&self, storage: &Storage, app: &str, title: &Title, profile: &str) -> Result<Option<i64>, Error> {
        let Some(limit) = title.daily_limit_ms else { return Ok(None) };
        Ok(Some((limit - self.played(storage, app, &title.id, profile)?).max(0)))
    }

    /// A page's `bounce.titles.get`.
    pub fn get(&self, storage: &Storage, app: &str, profile: &str, id: &str) -> Result<serde_json::Value, Error> {
        let title = storage.store.lock().unwrap().title(app, id)?;
        let remaining = match &title {
            Some(title) => self.remaining(storage, app, title, profile)?,
            None => None,
        };
        Ok(status(id, title.as_ref(), remaining))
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
        let title = storage.store.lock().unwrap().title(app, id).map_err(refuse)?;
        let Some(title) = title else {
            return Err(("Error", "a parent has not allowed this title".into()));
        };
        let remaining = self.remaining(storage, app, &title, profile).map_err(refuse)?;
        if remaining == Some(0) {
            return Err(("Error", "no time left for this title today".into()));
        }
        let now = Instant::now();
        self.sessions.lock().unwrap()[pane_index(pane)] = Some(Session {
            app: app.into(),
            id: id.into(),
            name: title.name.clone(),
            profile: profile.into(),
            limit: title.daily_limit_ms,
            unflushed_ms: 0,
            counted: now,
            flushed: now,
            day: today(),
            shown_minutes: remaining.map(|ms| ms / 60_000),
        });
        Ok(status(id, Some(&title), remaining))
    }

    /// Writes a session's counted time.
    fn flush(storage: &Storage, session: &mut Session) {
        session.unflushed_ms += session.counted.elapsed().as_millis() as i64;
        session.counted = Instant::now();
        let ms = std::mem::take(&mut session.unflushed_ms);
        if let Err(e) = storage.store.lock().unwrap().add_play_time(&session.app, &session.id, &session.profile, &session.day, ms) {
            eprintln!("titles: play time not saved: {e}");
        }
        session.flushed = Instant::now();
    }

    /// Stops counting play time in a pane: its page stopped, or left.
    pub fn end(&self, storage: &Storage, pane: Pane) {
        if let Some(mut session) = self.sessions.lock().unwrap()[pane_index(pane)].take() {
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

    pub fn pane_summary(&self, storage: &Storage, pane: Pane, app: Option<&str>) -> PaneTitles {
        let request = self.requests.lock().unwrap()[pane_index(pane)].clone().filter(|r| Some(r.app.as_str()) == app).map(|r| r.name);
        let session = self.sessions.lock().unwrap()[pane_index(pane)].as_ref().map(|s| (s.app.clone(), s.id.clone(), s.name.clone(), s.profile.clone(), s.limit));
        let playing = session.map(|(app, id, name, profile, limit)| Playing {
            name,
            limit_ms: limit,
            remaining_ms: limit.map(|limit| (limit - self.played(storage, &app, &id, &profile).unwrap_or(0)).max(0)),
        });
        PaneTitles { request, playing }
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

/// Tells a pane's page to stop: its title ran out of time or was disallowed.
/// Its pane reloads after `GRACE` unless the page stops first.
fn stop_pane(shared: &Shared, pane: Pane, app: &str) {
    shared.titles.stops.lock().unwrap()[pane_index(pane)] = Some(Stop { app: app.into(), deadline: Instant::now() + GRACE });
}

/// The pane's request, if its page still shows the app that made it.
fn take_request(shared: &Shared, pane: Pane) -> Result<Request, String> {
    let url = shared.urls.lock().unwrap()[pane_index(pane)].clone();
    let app = shared.storage.directory.read().unwrap().resolve(&url).map(|a| a.id.clone());
    let mut requests = shared.titles.requests.lock().unwrap();
    match requests[pane_index(pane)].take() {
        Some(request) if Some(&request.app) == app.as_ref() => Ok(request),
        _ => Err("this pane's page is not asking for anything".into()),
    }
}

/// A parent allows what a pane's page asked to play, with a daily limit in
/// minutes or none.
pub fn allow<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, limit_minutes: Option<u32>) -> Result<(), String> {
    let request = take_request(shared, pane)?;
    shared.storage.store.lock().unwrap().allow_title(&request.app, &request.id, &request.name, minutes(limit_minutes)).map_err(|e| e.to_string())?;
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

/// A parent changes the daily limit of the title a pane is playing.
pub fn set_limit<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane, limit_minutes: Option<u32>) -> Result<(), String> {
    let (app, id) = playing(shared, pane)?;
    let limit = minutes(limit_minutes);
    shared.storage.store.lock().unwrap().set_title_limit(&app, &id, limit).map_err(|e| e.to_string())?;
    for session in shared.titles.sessions.lock().unwrap().iter_mut().flatten() {
        if session.app == app && session.id == id {
            session.limit = limit;
            session.shown_minutes = None;
        }
    }
    push_status(handle, shared, &app, &id);
    Ok(())
}

/// A parent stops allowing the title a pane is playing: every pane playing
/// it is told to stop, and its play time is forgotten.
pub fn disallow<R: Runtime>(handle: &AppHandle<R>, shared: &Shared, pane: Pane) -> Result<(), String> {
    let (app, id) = playing(shared, pane)?;
    let stopped: Vec<Pane> = {
        let mut sessions = shared.titles.sessions.lock().unwrap();
        Pane::ALL
            .into_iter()
            .filter(|p| {
                let slot = &mut sessions[pane_index(*p)];
                let hit = slot.as_ref().is_some_and(|s| s.app == app && s.id == id);
                if hit {
                    *slot = None;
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
    let mut ran_out: Vec<(Pane, String, String)> = Vec::new();
    let mut toolbar = false;
    for pane in Pane::ALL {
        let mut sessions = titles.sessions.lock().unwrap();
        let Some(session) = sessions[pane_index(pane)].as_mut() else { continue };
        if session.day != day || session.flushed.elapsed() >= FLUSH_EVERY {
            Titles::flush(storage, session);
            session.day = day.clone();
        }
        let Some(limit) = session.limit else { continue };
        let (app, id, profile) = (session.app.clone(), session.id.clone(), session.profile.clone());
        drop(sessions);
        let left = (limit - titles.played(storage, &app, &id, &profile).unwrap_or(0)).max(0);
        let mut sessions = titles.sessions.lock().unwrap();
        let Some(session) = sessions[pane_index(pane)].as_mut() else { continue };
        if left == 0 {
            let mut session = sessions[pane_index(pane)].take().unwrap();
            drop(sessions);
            Titles::flush(storage, &mut session);
            ran_out.push((pane, app, id));
        } else if session.shown_minutes != Some(left / 60_000) {
            session.shown_minutes = Some(left / 60_000);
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
        storage.store.lock().unwrap().allow_title(&app, "rom", "Game", Some(60_000)).unwrap();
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
    fn counted_time_is_written_when_play_stops() {
        let (storage, dir, app, profile) = storage();
        let titles = Titles::default();
        storage.store.lock().unwrap().allow_title(&app, "rom", "Game", Some(3_600_000)).unwrap();
        titles.play(&storage, Pane::Left, &app, &profile, Some("rom")).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        titles.page_left(&storage, Pane::Left);
        let written = storage.store.lock().unwrap().played_ms(&app, "rom", &profile, &today()).unwrap();
        assert!(written >= 30, "{written}");
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
