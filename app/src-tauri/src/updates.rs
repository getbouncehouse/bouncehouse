//! Updating the app itself: one check after launch, a download once someone
//! asks for it, and the install as the app closes. Every update is verified
//! against the key in tauri.conf.json before it is offered to `install`.
//! Contract: docs/specs/release.md -> "Updating an installed app".

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::Shared;
use crate::problems::{Code, Problem, forced, lock, log};

/// Leaves the launch itself alone.
const CHECK_AFTER: Duration = Duration::from_secs(5);
/// Written before an install, which on Windows never returns, and read at the next launch.
const ATTEMPT_FILE: &str = "update.json";

/// The update this run knows of.
#[derive(Default)]
enum Held {
    #[default]
    None,
    /// Not asked for: nothing is downloaded.
    Offered(Update),
    Downloading(Update),
    /// Verified, and installed as the app closes.
    Ready(Update, Vec<u8>),
}

#[derive(Default)]
pub struct Updates(Mutex<Held>);

/// What the toolbar shows of it.
#[derive(Clone, Serialize)]
pub struct Summary {
    version: String,
    status: &'static str,
}

impl Updates {
    pub fn summary(&self) -> Option<Summary> {
        let held = lock(&self.0);
        let (update, status) = match &*held {
            Held::None => return None,
            Held::Offered(update) => (update, "available"),
            Held::Downloading(update) => (update, "downloading"),
            Held::Ready(update, _) => (update, "ready"),
        };
        Some(Summary { version: update.version.clone(), status })
    }

    /// The downloaded update, which this run then no longer holds.
    fn take_ready(&self) -> Option<(Update, Vec<u8>)> {
        let mut held = lock(&self.0);
        match std::mem::take(&mut *held) {
            Held::Ready(update, bytes) => Some((update, bytes)),
            other => {
                *held = other;
                None
            }
        }
    }
}

/// An install that was started: the version it was to leave, and why it didn't, once known.
#[derive(Deserialize, Serialize)]
struct Attempt {
    to: String,
    error: Option<String>,
}

fn attempt_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(ATTEMPT_FILE))
}

fn write_attempt(file: Option<&Path>, attempt: &Attempt) {
    let Some(file) = file else { return };
    if let Err(e) = serde_json::to_vec(attempt).map_err(std::io::Error::from).and_then(|json| std::fs::write(file, json)) {
        log(&format!("update: the attempt was not recorded: {e}"));
    }
}

/// Why the attempt recorded in `json` did not leave `running`. None if it did,
/// or if the record can't be read.
fn failure(json: &[u8], running: &str) -> Option<String> {
    let attempt: Attempt = serde_json::from_slice(json).ok()?;
    if attempt.to == running {
        return None;
    }
    let why = attempt.error.unwrap_or_else(|| "the installer did not finish".into());
    Some(format!("updating from {running} to {}: {why}", attempt.to))
}

/// Reports an update that did not install, or else checks for one. Not both:
/// it would offer again what just failed.
pub fn spawn<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>) {
    let last = attempt_file(&app).and_then(|file| {
        let json = std::fs::read(&file).ok()?;
        let _ = std::fs::remove_file(&file);
        failure(&json, &app.package_info().version.to_string())
    });
    if let Some(error) = forced("update").err().or(last) {
        return crate::report(&app, &shared, Problem::new(Code::Update, None, &error));
    }
    // A development build is not an installed app, so there is nothing to
    // replace, and on Linux Flatpak updates the app.
    if cfg!(any(debug_assertions, target_os = "linux")) {
        return;
    }
    in_background("update-check", move || {
        std::thread::sleep(CHECK_AFTER);
        let found = tauri::async_runtime::block_on(async { app.updater()?.check().await });
        match found {
            Ok(Some(update)) => {
                *lock(&shared.updates.0) = Held::Offered(update);
                crate::notify_toolbar(&app, &shared);
            }
            Ok(None) => {}
            // Offline is ordinary, and the next launch checks again.
            Err(e) => log(&format!("update: the check failed: {e}")),
        }
    });
}

fn in_background(name: &str, work: impl FnOnce() + Send + 'static) {
    if let Err(e) = std::thread::Builder::new().name(name.into()).spawn(work) {
        log(&format!("update: no thread for {name}: {e}"));
    }
}

/// Downloads the update on offer. Asked again while it does, does nothing.
#[tauri::command]
pub fn approve_update<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>) {
    let update = {
        let mut held = lock(&shared.updates.0);
        let Held::Offered(update) = &*held else { return };
        let update = update.clone();
        *held = Held::Downloading(update.clone());
        update
    };
    crate::notify_toolbar(&app, &shared);
    let shared = shared.inner().clone();
    in_background("update-download", move || {
        let downloaded = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}));
        *lock(&shared.updates.0) = match downloaded {
            Ok(bytes) => Held::Ready(update, bytes),
            // Offered again, to try again.
            Err(e) => {
                log(&format!("update: the download failed: {e}"));
                Held::Offered(update)
            }
        };
        crate::notify_toolbar(&app, &shared);
    });
}

/// Installs the downloaded update now and opens the app again.
#[tauri::command]
pub async fn restart_to_update<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>) -> Result<(), String> {
    let Some(ready) = shared.updates.take_ready() else { return Ok(()) };
    match install(&app, ready, true) {
        Ok(()) => app.restart(),
        Err(e) => {
            // Reported now, so the next launch does not report it again.
            if let Some(file) = attempt_file(&app) {
                let _ = std::fs::remove_file(file);
            }
            crate::report(&app, &shared, Problem::new(Code::Update, None, &e));
            Err(e)
        }
    }
}

/// Installs the downloaded update, if there is one, as the app closes.
pub fn install_at_exit<R: Runtime>(app: &AppHandle<R>) {
    let Some(ready) = app.try_state::<Arc<Shared>>().and_then(|shared| shared.updates.take_ready()) else { return };
    // The next launch reports a failure.
    let _ = install(app, ready, false);
}

/// On Windows this ends the app and leaves the installer running, which opens
/// the app again if `reopen`.
fn install<R: Runtime>(app: &AppHandle<R>, (update, bytes): (Update, Vec<u8>), reopen: bool) -> Result<(), String> {
    let file = attempt_file(app);
    let to = update.version.clone();
    log(&format!("update: installing {to}"));
    write_attempt(file.as_deref(), &Attempt { to: to.clone(), error: None });
    update.restart_after_install(reopen).install(bytes).map_err(|e| {
        let error = e.to_string();
        log(&format!("update: the install failed: {error}"));
        write_attempt(file.as_deref(), &Attempt { to, error: Some(error.clone()) });
        error
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_attempt_failed_unless_its_version_is_the_one_running() {
        let attempt = |error: Option<&str>| serde_json::to_vec(&Attempt { to: "0.2.0".into(), error: error.map(Into::into) }).unwrap();
        assert_eq!(failure(&attempt(None), "0.2.0"), None);
        assert_eq!(failure(&attempt(None), "0.1.0").unwrap(), "updating from 0.1.0 to 0.2.0: the installer did not finish");
        assert_eq!(failure(&attempt(Some("no room")), "0.1.0").unwrap(), "updating from 0.1.0 to 0.2.0: no room");
        assert_eq!(failure(b"{", "0.1.0"), None);
    }

    #[test]
    fn nothing_is_shown_or_installed_until_there_is_an_update() {
        let updates = Updates::default();
        assert!(updates.summary().is_none());
        assert!(updates.take_ready().is_none());
    }
}
