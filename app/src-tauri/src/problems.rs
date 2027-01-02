//! What isn't working: each failure the app starts or runs on through, with a
//! stable code a parent can search for and the details to paste into an
//! issue; the log those and every panic go to; and the failures a developer
//! can force. Contract: docs/specs/startup.md.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use bounce_core::Pane;
use serde::{Deserialize, Serialize};

/// Where a parent searches for a code, and files an issue.
pub const ISSUES: &str = "github.com/playbouncehouse/bouncehouse/issues";
/// The variable that forces failures: a comma-separated list of `FORCEABLE`.
pub const FORCE_VAR: &str = "BOUNCEHOUSE_FAIL";
/// What `FORCE_VAR` may name.
pub const FORCEABLE: [&str; 19] = [
    "store", "profile-left", "profile-right", "profile-third", "profile-fourth", "pane-left", "pane-right", "pane-third", "pane-fourth", "pads",
    "pads-panic", "play-time", "history", "kid-safe", "update", "toolbar", "webview", "window", "crash",
];
const LOG_FILE: &str = "bouncehouse.log";
/// A log over this many bytes is moved aside to `bouncehouse.old.log` before the next line.
const LOG_MAX_BYTES: u64 = 1 << 20;

/// A failure's stable code: what a parent searches the issues for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Code {
    #[serde(rename = "BH-STORE-OPEN")]
    StoreOpen,
    #[serde(rename = "BH-PROFILE-OPEN")]
    ProfileOpen,
    #[serde(rename = "BH-PANE-OPEN")]
    PaneOpen,
    #[serde(rename = "BH-PADS")]
    Pads,
    #[serde(rename = "BH-PLAY-TIME")]
    PlayTime,
    #[serde(rename = "BH-HISTORY")]
    History,
    #[serde(rename = "BH-KID-SAFE")]
    KidSafe,
    #[serde(rename = "BH-UPDATE")]
    Update,
    #[serde(rename = "BH-TOOLBAR")]
    Toolbar,
    #[serde(rename = "BH-WEBVIEW")]
    Webview,
    #[serde(rename = "BH-WINDOW")]
    Window,
    #[serde(rename = "BH-START")]
    Start,
    #[serde(rename = "BH-CRASH")]
    Crash,
}

impl Code {
    #[cfg(test)]
    pub const ALL: [Code; 13] =
        [Code::StoreOpen, Code::ProfileOpen, Code::PaneOpen, Code::Pads, Code::PlayTime, Code::History, Code::KidSafe, Code::Update, Code::Toolbar, Code::Webview, Code::Window, Code::Start, Code::Crash];

    pub fn as_str(self) -> &'static str {
        match self {
            Code::StoreOpen => "BH-STORE-OPEN",
            Code::ProfileOpen => "BH-PROFILE-OPEN",
            Code::PaneOpen => "BH-PANE-OPEN",
            Code::Pads => "BH-PADS",
            Code::PlayTime => "BH-PLAY-TIME",
            Code::History => "BH-HISTORY",
            Code::KidSafe => "BH-KID-SAFE",
            Code::Update => "BH-UPDATE",
            Code::Toolbar => "BH-TOOLBAR",
            Code::Webview => "BH-WEBVIEW",
            Code::Window => "BH-WINDOW",
            Code::Start => "BH-START",
            Code::Crash => "BH-CRASH",
        }
    }

    /// Whether the app stops: nothing is left to use.
    pub fn fatal(self) -> bool {
        matches!(self, Code::Webview | Code::Window | Code::Start | Code::Crash)
    }

    /// What isn't working, then what still does and what was kept, for a parent.
    fn words(self, pane: Option<Pane>) -> (String, &'static str) {
        let pane = pane.map_or_else(|| "A".to_string(), |pane| format!("The {pane}"));
        match self {
            Code::StoreOpen => (
                "Saving and daily time limits are off.".into(),
                "Bounce House couldn't open its saved data, so games can't save progress in Bounce House, players can't be added or changed, and daily play-time limits are off: games aren't asked about or stopped. Games still play in every pane. The saved data was left as it was, so a fix can bring it back.",
            ),
            Code::ProfileOpen => (
                format!("{pane} pane is on a temporary player."),
                "Bounce House couldn't open this player's sign-ins and site data, so the pane uses a temporary set that is gone when Bounce House closes. Games still play there, and progress saved in Bounce House still goes to the player. Their data was left as it was.",
            ),
            Code::PaneOpen => (format!("{pane} pane couldn't open."), "Bounce House couldn't show a web page there. Everything else still works."),
            Code::PlayTime => (
                "Daily play-time limits are off.".into(),
                "Bounce House stopped counting play time, so games aren't stopped when their time is up until it is opened again. Games still play, and progress still saves.",
            ),
            Code::History => (
                "Children's history and time limits are off.".into(),
                "Bounce House stopped keeping the sites children visit, and their time limits and bedtimes are off, until it is opened again. What was kept before is still there, and everything else still works.",
            ),
            Code::KidSafe => (
                "Web pages can't open.".into(),
                "Bounce House couldn't start kid safe, the part that keeps adult sites out, and it doesn't open web pages without it. Opening Bounce House again may fix it. Players and saved progress are as they were.",
            ),
            Code::Update => (
                "The update didn't install.".into(),
                "Bounce House is still the version it was, and everything in it still works. It offers the update again the next time it is opened.",
            ),
            Code::Pads => ("Controllers are off.".into(), "Bounce House couldn't read game controllers. The panes still work with a mouse and keyboard."),
            Code::Toolbar => (
                "The toolbar couldn't open.".into(),
                "The panes still work, and controllers are shared out between them, but you can't type an address or change players until Bounce House is fixed.",
            ),
            Code::Webview => (
                "Bounce House can't show web pages on this computer.".into(),
                if cfg!(windows) {
                    "It needs the Microsoft Edge WebView2 Runtime. Installing Bounce House again installs it."
                } else {
                    "It couldn't open the system's web view."
                },
            ),
            Code::Window => ("Bounce House couldn't open its window.".into(), "Nothing else could start without it."),
            Code::Start => ("Bounce House couldn't start.".into(), "Nothing else could start."),
            Code::Crash => ("Bounce House stopped because of a bug.".into(), "Opening it again should work. A report was saved to its log."),
        }
    }
}

/// One thing that isn't working, as the toolbar and the native message box show it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Problem {
    pub code: Code,
    /// The pane it is about, if one.
    pub pane: Option<String>,
    /// What isn't working, in a few words.
    pub title: String,
    /// What still works, and what was kept.
    pub body: String,
    /// What to paste into an issue: the code, the error, and the versions.
    pub details: String,
    /// The issue search for the code.
    pub search: String,
}

impl Problem {
    /// The problem, logged.
    pub fn new(code: Code, pane: Option<Pane>, error: &str) -> Problem {
        let (title, body) = code.words(pane);
        let problem = Problem {
            code,
            pane: pane.map(|pane| pane.to_string()),
            title,
            body: body.into(),
            details: details(code, pane, error),
            search: search_url(code),
        };
        log(&format!("{}{}: {error}", code.as_str(), pane.map(|pane| format!(" ({pane} pane)")).unwrap_or_default()));
        problem
    }

    /// What a parent is told to do, ahead of the details.
    pub fn what_to_do(&self) -> String {
        format!(
            "Go to {ISSUES} and search for {}. There may already be a fix. If not, open an issue and paste this:",
            self.code.as_str()
        )
    }

    /// The whole problem as plain text, for a native message box.
    pub fn text(&self) -> String {
        format!("{} {}\n\n{}\n\n{}", self.title, self.body, self.what_to_do(), self.details)
    }
}

/// The issue search for a code, which finds open and closed issues that name it.
pub fn search_url(code: Code) -> String {
    format!("https://{ISSUES}?q=is%3Aissue%20%22{}%22", code.as_str())
}

fn details(code: Code, pane: Option<Pane>, error: &str) -> String {
    let mut lines = vec![format!("Code: {}", code.as_str())];
    if let Some(pane) = pane {
        lines.push(format!("Pane: {pane}"));
    }
    lines.push(format!("Error: {}", error.trim()));
    lines.push(format!("Bounce House: {}", env!("CARGO_PKG_VERSION")));
    lines.push(format!("OS: {}", crate::alert::os_version()));
    lines.push(format!("Webview: {}", webview_version()));
    lines.push(format!("Log: {}", log_path().display()));
    redact(&lines.join("\n"))
}

fn webview_version() -> String {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION
        .get_or_init(|| {
            let engine = if cfg!(windows) { "WebView2" } else { "WebKit" };
            match tauri::webview_version() {
                Ok(version) => format!("{engine} {version}"),
                Err(e) => format!("{engine}, version unknown ({e})"),
            }
        })
        .clone()
}

/// The user's home directory, which names them.
fn home() -> Option<String> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var(var).ok().filter(|home| home.len() > 1)
}

/// `text` with the home directory written as `~`, so a pasted path never names the user.
pub fn redact(text: &str) -> String {
    home().map_or_else(|| text.to_string(), |home| redact_home(text, home.trim_end_matches(['/', '\\'])))
}

/// `text` with every `home` written as `~`, matching either slash and ASCII
/// letters in either case, as Windows paths do.
pub fn redact_home(text: &str, home: &str) -> String {
    let (bytes, needle) = (text.as_bytes(), home.as_bytes());
    if needle.is_empty() {
        return text.to_string();
    }
    let same = |a: u8, b: u8| a.eq_ignore_ascii_case(&b) || (matches!(a, b'/' | b'\\') && matches!(b, b'/' | b'\\'));
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes.len() - i >= needle.len() && bytes[i..i + needle.len()].iter().zip(needle).all(|(a, b)| same(*a, *b)) {
            out.push(b'~');
            i += needle.len();
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    // Only whole matches of a valid UTF-8 needle were replaced, at character boundaries.
    String::from_utf8(out).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());

/// Logs from now on go to `dir`: the app's data directory's `logs`.
pub fn set_log_dir(dir: PathBuf) {
    let _ = LOG_DIR.set(dir);
}

/// The log file: in the app's data directory once known, the temp directory before.
pub fn log_path() -> PathBuf {
    LOG_DIR.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("bouncehouse")).join(LOG_FILE)
}

/// Appends a line to the log, and to stderr. Never fails: a log that can't
/// be written is skipped.
pub fn log(line: &str) {
    eprintln!("{line}");
    let _held = lock(&LOG_LOCK);
    let path = log_path();
    let Some(dir) = path.parent() else { return };
    let _ = std::fs::create_dir_all(dir);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_MAX_BYTES) {
        let _ = std::fs::rename(&path, dir.join("bouncehouse.old.log"));
    }
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "[{ms}] {}", redact(line));
    }
}

/// Logs every panic, with its thread and a backtrace, before the default
/// hook runs. A panic on the main thread ends the app, so it also shows the
/// native message box first.
pub fn install_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
        log(&format!("panic on the {thread} thread: {info}\n{}", std::backtrace::Backtrace::force_capture()));
        default(info);
        if thread == "main" {
            static SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !SHOWN.swap(true, std::sync::atomic::Ordering::SeqCst) {
                crate::alert::show(&Problem::new(Code::Crash, None, &info.to_string()));
            }
        }
    }));
}

/// The failures `FORCE_VAR` names, read once.
fn forced_list() -> &'static [String] {
    static FORCED: OnceLock<Vec<String>> = OnceLock::new();
    FORCED.get_or_init(|| {
        let list: Vec<String> =
            std::env::var(FORCE_VAR).unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        for name in &list {
            if !FORCEABLE.contains(&name.as_str()) {
                log(&format!("{FORCE_VAR}: no failure called {name:?}; it forces one of {}", FORCEABLE.join(", ")));
            }
        }
        list
    })
}

/// Fails as if `what` had, when `FORCE_VAR` names it.
pub fn forced(what: &str) -> Result<(), String> {
    debug_assert!(FORCEABLE.contains(&what), "{what} is not forceable");
    if forced_list().iter().any(|name| name == what) { Err(format!("forced by {FORCE_VAR}={what}")) } else { Ok(()) }
}

/// A mutex's guard, even after a thread panicked holding it: what it guards
/// is replaced whole or is a value on its own, never left half-written.
pub fn lock<T: ?Sized>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn read<T: ?Sized>(lock: &RwLock<T>) -> RwLockReadGuard<'_, T> {
    lock.read().unwrap_or_else(PoisonError::into_inner)
}

pub fn write<T: ?Sized>(lock: &RwLock<T>) -> RwLockWriteGuard<'_, T> {
    lock.write().unwrap_or_else(PoisonError::into_inner)
}

/// What a caught panic said.
pub fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "a panic with no message".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_home_directory_becomes_a_tilde_in_either_slash_and_case() {
        let home = r"C:\Users\Sam Smith";
        assert_eq!(redact_home(r"C:\Users\Sam Smith\AppData\x.db", home), r"~\AppData\x.db");
        assert_eq!(redact_home("c:/users/sam smith/AppData", home), "~/AppData");
        assert_eq!(redact_home(r"\\?\C:\Users\Sam Smith\a and C:\Users\Sam Smith\b", home), r"\\?\~\a and ~\b");
        assert_eq!(redact_home(r"C:\Users\Sam", home), r"C:\Users\Sam");
        assert_eq!(redact_home("/Users/zoë/Library/x", "/Users/zoë"), "~/Library/x");
        assert_eq!(redact_home("/Users/ZOË/Library/x", "/Users/zoë"), "/Users/ZOË/Library/x");
        assert_eq!(redact_home("anything", ""), "anything");
    }

    #[test]
    fn details_name_the_code_the_error_and_the_versions_and_never_the_home_directory() {
        let problem = Problem::new(Code::StoreOpen, None, &format!("bad file at {}", PathBuf::from(home().unwrap()).join("x").display()));
        let details = &problem.details;
        assert!(details.starts_with("Code: BH-STORE-OPEN\nError: bad file at ~"), "{details}");
        for line in ["Bounce House: ", "OS: ", "Webview: ", "Log: "] {
            assert!(details.contains(line), "{details}");
        }
        assert!(!details.contains(&home().unwrap()));
        assert_eq!(problem.search, "https://github.com/playbouncehouse/bouncehouse/issues?q=is%3Aissue%20%22BH-STORE-OPEN%22");
        assert!(problem.text().contains("search for BH-STORE-OPEN. There may already be a fix."));
        let pane = Problem::new(Code::ProfileOpen, Some(Pane::Right), "no");
        assert_eq!((pane.pane.as_deref(), pane.title.as_str()), (Some("right"), "The right pane is on a temporary player."));
        assert!(pane.details.contains("\nPane: right\n"));
    }

    #[test]
    fn every_code_is_distinct_searchable_and_read_back_from_its_name() {
        let names: Vec<&str> = Code::ALL.iter().map(|code| code.as_str()).collect();
        for (i, code) in Code::ALL.iter().enumerate() {
            assert!(names[i].starts_with("BH-") && !names[..i].contains(&names[i]));
            assert_eq!(serde_json::to_value(code).unwrap(), names[i]);
            assert_eq!(serde_json::from_value::<Code>(names[i].into()).unwrap(), *code);
            let (title, body) = code.words(None);
            assert!(!title.is_empty() && !body.is_empty());
        }
        assert!(serde_json::from_value::<Code>("BH-NOPE".into()).is_err());
    }

    #[test]
    fn a_poisoned_lock_still_gives_its_value() {
        let mutex = std::sync::Arc::new(Mutex::new(1));
        let rw = std::sync::Arc::new(RwLock::new(2));
        let (m, r) = (mutex.clone(), rw.clone());
        let _ = std::thread::spawn(move || {
            let _a = m.lock().unwrap();
            let _b = r.write().unwrap();
            panic!("poison both");
        })
        .join();
        assert!(mutex.is_poisoned() && rw.is_poisoned());
        *lock(&mutex) += 1;
        *write(&rw) += 1;
        assert_eq!((*lock(&mutex), *read(&rw)), (2, 3));
    }

    #[test]
    fn nothing_is_forced_unless_named() {
        // The test run sets no BOUNCEHOUSE_FAIL.
        for what in FORCEABLE {
            assert_eq!(forced(what), Ok(()));
        }
    }

    #[test]
    fn a_panic_message_is_read_from_either_kind_of_payload() {
        let caught = std::panic::catch_unwind(|| panic!("plain")).unwrap_err();
        assert_eq!(panic_message(&*caught), "plain");
        let caught = std::panic::catch_unwind(|| panic!("{}", String::from("formatted"))).unwrap_err();
        assert_eq!(panic_message(&*caught), "formatted");
    }
}
