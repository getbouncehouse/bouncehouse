//! The bridge between a page's `window.bounce` and the local store: the
//! document-start script each pane runs, the one call a pane may make, and the
//! changes pushed back to the panes that can see an entry.
//! Contract: docs/specs/app-storage.md.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock, mpsc};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use bounce_core::{Pane, Split};
use bounce_store::{App, Error, Owner, Profile, ProfileEdit, Slot, Store, UrlScope, Value};
use serde::Deserialize;
use serde_json::json;
use tauri::ipc::{Invoke, InvokeBody};
use tauri::{AppHandle, Manager, Runtime, Webview};

use crate::native::{DocumentScript, SCRIPT_MARKER};
use crate::problems::{lock, read, write};
use crate::Shared;

/// The function `shim/bounce.js` is; called with a pane's apps, it defines `bounce`.
const BOUNCE_SHIM: &str = include_str!("../shim/bounce.js");
/// The only command a pane may call.
pub const CALL: &str = "bounce_call";
/// The global the shim takes answers and changes through.
const STORE_GLOBAL: &str = "__bouncehouseStore";

/// What stamping a call needs, kept out of the database so the main thread
/// never waits on it.
pub(crate) struct Directory {
    apps: Vec<App>,
    /// Every profile, oldest first.
    profiles: Vec<Profile>,
    /// The profile each pane is on, and none on "Who's playing?". Several may be on one.
    panes: [Option<i64>; Pane::COUNT],
    /// (pane, app ID) -> what a document of that app in that pane must send.
    /// Made fresh each run and each time the pane's webview is replaced, and
    /// never the app's ID.
    tokens: HashMap<(usize, i64), String>,
}

impl Directory {
    fn load(store: &Store, tokens: HashMap<(usize, i64), String>) -> Result<Directory, Error> {
        let pane = |pane: Pane| store.pane_profile(number(pane));
        let panes = [pane(Pane::Left)?, pane(Pane::Right)?, pane(Pane::Third)?, pane(Pane::Fourth)?];
        let (profiles, apps) = (store.profiles()?, store.apps()?);
        let mut directory = Directory { apps, profiles, panes, tokens };
        directory.tokens.retain(|(_, app), _| directory.apps.iter().any(|a| a.id == *app));
        for app in &directory.apps {
            for pane in 0..Pane::COUNT {
                directory.tokens.entry((pane, app.id)).or_insert_with(|| uuid_like());
            }
        }
        Ok(directory)
    }

    pub(crate) fn token(&self, pane: Pane, app: i64) -> Option<&str> {
        self.tokens.get(&(pane.index(), app)).map(String::as_str)
    }

    /// The profile a pane is on.
    pub(crate) fn profile(&self, pane: Pane) -> Option<&Profile> {
        let id = self.panes[pane.index()]?;
        self.profiles.iter().find(|profile| profile.id == id)
    }

    /// The panes on a profile.
    fn panes_on(&self, profile: i64) -> Vec<Pane> {
        Pane::ALL.into_iter().filter(|pane| self.panes[pane.index()] == Some(profile)).collect()
    }

    /// The token to tell a pane of a change with, if the page it shows at
    /// `url` sees the entry: it is in the app, and the entry is the
    /// computer's or the pane is on the profile that wrote it.
    fn hears(&self, pane: Pane, url: &str, app: i64, area: Area, writer: i64) -> Option<&str> {
        let in_app = self.resolve(url).is_some_and(|a| a.id == app);
        let sees = in_app && (area == Area::Shared || self.panes[pane.index()] == Some(writer));
        sees.then(|| self.token(pane, app)).flatten()
    }

    pub(crate) fn resolve(&self, url: &str) -> Option<&App> {
        bounce_store::resolve(&self.apps, url)
    }
}

/// What the store calls a pane: they are numbered from 1.
fn number(pane: Pane) -> i64 {
    pane.index() as i64 + 1
}

fn uuid_like() -> String {
    bounce_store::new_id().replace('-', "")
}

type Job = Box<dyn FnOnce() + Send>;

pub struct Storage {
    pub(crate) store: Mutex<Store>,
    pub(crate) directory: RwLock<Directory>,
    /// Each pane's script in the webview the pane has now.
    scripts: Mutex<[Arc<DocumentScript>; Pane::COUNT]>,
    /// Held while a pane's webview is replaced, one pane at a time, and while
    /// scripts are installed, so none lands in a webview it wasn't made for.
    pub switching: Mutex<()>,
    /// Store work runs on one thread, in the order the calls arrived; on the
    /// calling thread if that one could not start.
    jobs: Option<Mutex<mpsc::Sender<Job>>>,
    /// The scope of the page that last offered itself as an app in each pane,
    /// this run. Nothing but a person's answer turns one into an app.
    offers: Mutex<[Option<UrlScope>; Pane::COUNT]>,
    /// False when the store could not be opened and this run is on
    /// a store in memory: nothing it is asked to keep would outlive the run.
    pub saving: bool,
}

/// In a family an adult's profile opens only with their phone, so no pane
/// starts on one.
fn lock_adults(store: &mut Store) -> Result<(), Error> {
    if store.membership()?.is_none() {
        return Ok(());
    }
    let adults: Vec<i64> = store.profiles()?.iter().filter(|p| !p.is_child).map(|p| p.id).collect();
    for pane in Pane::ALL {
        if store.pane_profile(number(pane))?.is_some_and(|id| adults.contains(&id)) {
            store.set_pane_profile(number(pane), None)?;
        }
    }
    Ok(())
}

/// What this computer is called in its own settings: what an adult sees it
/// listed as on their phone.
fn computer_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    let name = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok().and_then(|o| String::from_utf8(o.stdout).ok());
    #[cfg(not(target_os = "macos"))]
    let name = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).ok();
    // The server takes 40 characters.
    name.map(|name| name.trim().chars().take(40).collect::<String>()).filter(|name| !name.is_empty())
}

/// What a person sees when they ask to keep something while saving is off.
const NOT_SAVING: &str = "saving is off: Bounce House couldn't open its saved data, so this can't be kept";

impl Storage {
    /// The store at `path`. On an error the file is as it was:
    /// nothing here deletes, moves or rewrites one that would not open.
    pub fn open(path: &Path) -> Result<Storage, String> {
        let device = computer_name().unwrap_or_else(|| "This computer".into());
        let failed = |e: Error| format!("{e} ({})", path.display());
        let mut store = Store::open(path, &device).map_err(failed)?;
        lock_adults(&mut store).map_err(failed)?;
        Storage::new(store, true).map_err(failed)
    }

    /// A store in memory, for a run whose store would not open:
    /// every pane on the pilot profile, no apps, and nothing kept.
    pub fn unsaved() -> Storage {
        let store = Store::open_in_memory().expect("an empty store in memory opens");
        Storage::new(store, false).expect("an empty store in memory loads")
    }

    fn new(store: Store, saving: bool) -> Result<Storage, Error> {
        let directory = Directory::load(&store, HashMap::new())?;
        let (jobs, work) = mpsc::channel::<Job>();
        let thread = std::thread::Builder::new().name("store".into()).spawn(move || {
            for job in work {
                // One call that panics fails alone; the calls after it still run.
                if let Err(panic) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job)) {
                    crate::problems::log(&format!("storage: a call panicked: {}", crate::problems::panic_message(&*panic)));
                }
            }
        });
        if let Err(e) = &thread {
            crate::problems::log(&format!("storage: no store thread, so calls run as they arrive: {e}"));
        }
        Ok(Storage {
            store: Mutex::new(store),
            directory: RwLock::new(directory),
            scripts: Default::default(),
            switching: Mutex::new(()),
            jobs: thread.ok().map(|_| Mutex::new(jobs)),
            offers: Default::default(),
            saving,
        })
    }

    /// Runs store work after every call that arrived before it.
    fn run(&self, job: Job) {
        match &self.jobs {
            Some(jobs) => {
                if let Err(mpsc::SendError(job)) = lock(jobs).send(job) {
                    job();
                }
            }
            None => job(),
        }
    }

    pub(crate) fn refuse_unsaved(&self) -> Result<(), String> {
        if self.saving { Ok(()) } else { Err(NOT_SAVING.into()) }
    }

    /// Reads the apps, the profiles and each pane's profile again after one
    /// changed. A pane whose webview was replaced gets new tokens.
    pub(crate) fn reload(&self, replaced: Option<Pane>) -> Result<(), Error> {
        let store = lock(&self.store);
        let mut directory = write(&self.directory);
        let mut tokens = std::mem::take(&mut directory.tokens);
        tokens.retain(|(pane, _), _| Some(*pane) != replaced.map(Pane::index));
        *directory = Directory::load(&store, tokens)?;
        Ok(())
    }

    /// The profile a pane is on. None on "Who's playing?", where it has no webview.
    pub fn pane_profile(&self, pane: Pane) -> Option<i64> {
        read(&self.directory).profile(pane).map(|p| p.id)
    }

    /// A profile, by this computer's number for it.
    pub fn profile(&self, id: i64) -> Result<Profile, String> {
        read(&self.directory).profiles.iter().find(|p| p.id == id).cloned().ok_or_else(|| Error::NoSuchProfile.to_string())
    }

    /// This computer's number for a profile the family calls `id`.
    pub fn by_family_id(&self, id: i64) -> Option<i64> {
        read(&self.directory).profiles.iter().find(|p| p.family_id == Some(id)).map(|p| p.id)
    }

    /// The child whose card holds `code`.
    pub fn by_card(&self, code: &[u8; 16]) -> Option<i64> {
        read(&self.directory).profiles.iter().find(|p| p.card_code.as_ref() == Some(code)).map(|p| p.id)
    }

    /// The bytes that name a profile's browsing data on this computer.
    pub fn browsing(&self, profile: i64) -> Result<[u8; 16], String> {
        self.profile(profile).map(|p| p.browsing_id)
    }

    /// The bytes that name a profile's temporary browsing data, apart from
    /// every profile's own.
    #[cfg(windows)]
    pub fn temporary_browsing(&self, profile: i64) -> Result<[u8; 16], String> {
        let mut name = self.browsing(profile)?;
        name[0] ^= 0xff;
        Ok(name)
    }

    /// Whether kid safe is on for a profile. For one that isn't here, it is.
    #[cfg(any(windows, target_os = "macos"))]
    pub fn kid_safe(&self, profile: i64) -> bool {
        read(&self.directory).profiles.iter().find(|p| p.id == profile).is_none_or(|p| p.kid_safe)
    }

    /// Turns kid safe on or off for a profile.
    pub fn set_kid_safe(&self, profile: i64, on: bool) -> Result<(), String> {
        self.refuse_unsaved()?;
        lock(&self.store).set_kid_safe(profile, on).map_err(|e| e.to_string())?;
        self.reload(None).map_err(|e| e.to_string())
    }

    /// A new profile, on no pane yet. Its ID.
    pub fn add_profile(&self) -> Result<i64, String> {
        self.refuse_unsaved()?;
        let added = lock(&self.store).add_profile().map_err(|e| e.to_string())?;
        self.reload(None).map_err(|e| e.to_string())?;
        Ok(added.id)
    }

    /// Records which profile a pane is on, or that it asks who is playing, for
    /// this run and the next.
    pub fn assign(&self, pane: Pane, profile: Option<i64>) -> Result<(), String> {
        lock(&self.store).set_pane_profile(number(pane), profile).map_err(|e| e.to_string())?;
        self.reload(None).map_err(|e| e.to_string())
    }

    /// How the window was last split. Side by side until someone picks.
    pub fn split(&self) -> Split {
        let split = lock(&self.store).split().unwrap_or_else(|e| {
            crate::problems::log(&format!("storage: {e}"));
            None
        });
        split.and_then(|name| Split::from_name(&name)).unwrap_or_default()
    }

    /// Remembers how the window is split. A failure costs only the memory of it.
    pub fn remember_split(&self, split: Split) {
        if let Err(e) = lock(&self.store).set_split(split.name()) {
            crate::problems::log(&format!("storage: {e}"));
        }
    }

    /// After a pane's webview was replaced by a new one, or closed: nothing issued to
    /// the old one's documents holds, and the new one has no script yet.
    pub fn pane_replaced(&self, pane: Pane) {
        lock(&self.scripts)[pane.index()] = Default::default();
        lock(&self.offers)[pane.index()] = None;
        if let Err(e) = self.reload(Some(pane)) {
            crate::problems::log(&format!("storage: {e}"));
        }
    }

    /// Whether this computer is in a family.
    pub fn joined(&self) -> bool {
        lock(&self.store).membership().is_ok_and(|m| m.is_some())
    }

    /// Every profile, oldest first, as the toolbar shows them.
    pub fn profiles(&self) -> Vec<ProfileSummary> {
        let directory = read(&self.directory);
        let summary = |p: &Profile| ProfileSummary {
            id: p.id,
            nickname: p.nickname.clone(),
            color: p.color.clone(),
            avatar: p.avatar.clone(),
            opens: match (p.family_id, p.is_child, p.card_code) {
                (Some(_), false, _) => Opens::Phone,
                (_, true, Some(_)) => Opens::Card,
                _ => Opens::Click,
            },
        };
        directory.profiles.iter().map(summary).collect()
    }

    /// The script that defines `bounce` in a pane's documents: the shim,
    /// called with every app as this pane's profile sees it.
    fn document_script(&self, pane: Pane, invoke_key: &str) -> String {
        let directory = read(&self.directory);
        let Some(profile) = directory.profile(pane) else { return String::new() };
        let apps: Vec<_> = directory
            .apps
            .iter()
            .map(|app| {
                json!({
                    "origin": app.scope.origin,
                    "path": app.scope.path,
                    "token": directory.token(pane, app.id),
                    "player": {
                        "id": bounce_store::player_id(&profile.player_key, &app.player_key),
                        "color": profile.color,
                        "avatar": profile.avatar,
                    },
                })
            })
            .collect();
        format!("{SCRIPT_MARKER}{BOUNCE_SHIM}({});", json!({ "key": invoke_key, "apps": apps }))
    }

    /// Installs a pane's current script, for the documents it creates from now on.
    pub fn install_script<R: Runtime>(&self, app: &AppHandle<R>, pane: Pane) {
        let Some(webview) = app.get_webview(pane.label()) else { return };
        let script = self.document_script(pane, app.invoke_key());
        let slot = lock(&self.scripts)[pane.index()].clone();
        if let Err(e) = slot.set(&webview, script) {
            crate::problems::log(&format!("storage: no bounce script in the {pane} pane: {e}"));
        }
    }

    pub fn install_scripts<R: Runtime>(&self, app: &AppHandle<R>) {
        for pane in Pane::ALL {
            self.install_script(app, pane);
        }
    }

    /// The ID of the app a URL is in.
    pub fn app_at(&self, url: &str) -> Option<i64> {
        read(&self.directory).resolve(url).map(|app| app.id)
    }

    /// What the toolbar shows of a pane: its profile, and the app its page is in.
    pub fn pane_summary(&self, pane: Pane, url: &str) -> PaneSummary {
        let directory = read(&self.directory);
        let app = directory.resolve(url);
        PaneSummary {
            profile: directory.profile(pane).map(|p| p.id),
            app: app.map(|app| app.title.clone()),
            offered: app.is_none() && self.offered(pane, url),
            origin: app.map(|app| app.scope.origin.clone()).or_else(|| UrlScope::of_page(url).map(|scope| scope.origin)),
        }
    }

    /// Whether the page at `url` in a pane has offered itself as an app.
    fn offered(&self, pane: Pane, url: &str) -> bool {
        let scope = UrlScope::of_page(url);
        scope.is_some() && lock(&self.offers)[pane.index()] == scope
    }
}

#[derive(Clone, serde::Serialize)]
pub struct ProfileSummary {
    pub id: i64,
    pub nickname: String,
    pub color: String,
    pub avatar: String,
    pub opens: Opens,
}

/// What puts a pane on a profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Opens {
    Click,
    /// An adult's own, in a family.
    Phone,
    Card,
}

#[derive(Clone, serde::Serialize)]
pub struct PaneSummary {
    /// The profile this pane is on. None: it asks who is playing.
    pub profile: Option<i64>,
    /// The title of the app this pane's page is in.
    pub app: Option<String>,
    /// Whether this pane's page, in no app, has offered itself as one.
    pub offered: bool,
    /// The origin of that app, or of this pane's page.
    pub origin: Option<String>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Op {
    Get,
    Set,
    Delete,
    Keys,
    /// `bounce.titles`: docs/specs/titles.md.
    TitleGet,
    TitleRequest,
    TitlePlay,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Area {
    Storage,
    Shared,
}

impl Area {
    fn name(self) -> &'static str {
        match self {
            Area::Storage => "storage",
            Area::Shared => "shared",
        }
    }
}

/// What a page sends. None of it says who is calling.
#[derive(Deserialize)]
struct Call {
    token: String,
    doc: String,
    id: u64,
    op: Op,
    /// Which entries: for every op but a title's.
    area: Option<Area>,
    key: Option<String>,
    /// A title's ID and name.
    title: Option<String>,
    name: Option<String>,
    json: Option<String>,
    b64: Option<String>,
    prefix: Option<String>,
}

/// An error as the page will see it: the name it is thrown under, and why.
type Refusal = (&'static str, String);

fn refusal(error: Error) -> Refusal {
    let name = match error {
        Error::BadKey | Error::BadValue => "TypeError",
        Error::QuotaExceeded => "QuotaExceededError",
        _ => "Error",
    };
    (name, error.to_string())
}

fn wire(value: &Value) -> serde_json::Value {
    match value {
        Value::Json(text) => json!({ "json": text }),
        Value::Bytes(bytes) => json!({ "b64": BASE64.encode(bytes) }),
    }
}

pub(crate) fn to_shim<R: Runtime>(webview: &Webview<R>, message: serde_json::Value) {
    let _ = webview.eval(format!("window.{STORE_GLOBAL}&&window.{STORE_GLOBAL}({message})"));
}

fn answer<R: Runtime>(webview: &Webview<R>, call: &Call, result: Result<serde_json::Value, Refusal>) {
    let mut reply = match result {
        Ok(reply) => reply,
        Err((name, message)) => json!({ "e": { "name": name, "message": message } }),
    };
    reply["doc"] = json!(call.doc);
    reply["id"] = json!(call.id);
    to_shim(webview, json!({ "r": reply }));
}

/// The one call a pane may make. The app and the profile come from the pane
/// and its top-level URL as this message arrives, on the main thread; the
/// store work then runs in order on the store thread.
pub fn call<R: Runtime>(invoke: Invoke<R>) {
    let webview = invoke.message.webview();
    let Some(pane) = Pane::from_label(webview.label()) else { return };
    let InvokeBody::Json(payload) = invoke.message.payload() else { return };
    let shared = webview.state::<Arc<Shared>>().inner().clone();
    let storage = &shared.storage;
    if payload.get("op").and_then(|op| op.as_str()) == Some("offer") {
        // Which page offered is read here, never sent. While saving is off
        // nothing could be added, so nothing is offered.
        if storage.saving
            && let Some(scope) = webview.url().ok().and_then(|url| UrlScope::of_page(url.as_str())) {
            lock(&storage.offers)[pane.index()] = Some(scope);
            crate::notify_toolbar(webview.app_handle(), &shared);
        }
        return;
    }
    let Ok(call) = serde_json::from_value::<Call>(payload.clone()) else { return };

    let stamped = webview.url().ok().and_then(|url| {
        let directory = read(&storage.directory);
        let app = directory.resolve(url.as_str())?;
        // A document must be of the app its pane's URL says: one that was
        // unloaded, or that moved its URL into another app's scope, is not.
        let profile = directory.profile(pane)?.id;
        (directory.token(pane, app.id) == Some(call.token.as_str())).then_some((app.id, profile))
    });
    let Some((app, profile)) = stamped else {
        answer(&webview, &call, Err(("Error", "this document is not inside an app".into())));
        return;
    };

    let job_shared = shared.clone();
    if matches!(call.op, Op::TitleGet | Op::TitleRequest | Op::TitlePlay) {
        let job: Job = Box::new(move || title_call(&webview, &job_shared, pane, app, profile, &call));
        storage.run(job);
        return;
    }
    let Some(area) = call.area else {
        answer(&webview, &call, Err(("TypeError", "no such area".into())));
        return;
    };
    let job: Job = Box::new(move || {
        let storage = &job_shared.storage;
        let owner = match area {
            Area::Storage => Owner::Profile(profile),
            Area::Shared => Owner::Shared,
        };
        let slot = Slot { app, owner };
        // What other documents hear, if this call changed an entry.
        let mut changed: Option<serde_json::Value> = None;
        let result = (|| -> Result<serde_json::Value, Refusal> {
            let mut store = lock(&storage.store);
            let key = || call.key.as_deref().ok_or(("TypeError", "a key is a string".to_string()));
            match call.op {
                Op::Get => {
                    let value = store.get(slot, key()?).map_err(refusal)?;
                    Ok(json!({ "v": value.as_ref().map(wire) }))
                }
                Op::Set => {
                    let value = match (&call.json, &call.b64) {
                        (Some(text), None) => Value::Json(text.clone()),
                        (None, Some(b64)) => Value::Bytes(BASE64.decode(b64).map_err(|_| refusal(Error::BadValue))?),
                        _ => return Err(refusal(Error::BadValue)),
                    };
                    store.set(slot, key()?, &value).map_err(refusal)?;
                    changed = Some(wire(&value));
                    Ok(json!({}))
                }
                Op::Delete => {
                    if store.delete(slot, key()?).map_err(refusal)? {
                        changed = Some(serde_json::Value::Null);
                    }
                    Ok(json!({}))
                }
                Op::Keys => Ok(json!({ "keys": store.keys(slot, call.prefix.as_deref()).map_err(refusal)? })),
                Op::TitleGet | Op::TitleRequest | Op::TitlePlay => Err(("Error", "a title call reached the entries".into())),
            }
        })();
        answer(&webview, &call, result);
        if let Some(value) = changed {
            let key = call.key.as_deref().unwrap_or_default();
            push_change(&webview.app_handle().clone(), storage, app, area, profile, key, &call.doc, value);
        }
    });
    storage.run(job);
}

/// A page's `bounce.titles` call, on the store thread.
fn title_call<R: Runtime>(webview: &Webview<R>, shared: &Arc<Shared>, pane: Pane, app: i64, profile: i64, call: &Call) {
    let titles = &shared.titles;
    let storage = &shared.storage;
    let id = call.title.as_deref();
    let checked = || -> Result<&str, Refusal> {
        let id = id.ok_or(("TypeError", "a title ID is a string".to_string()))?;
        bounce_store::check_title_id(id).map_err(|e| ("TypeError", e.to_string()))?;
        Ok(id)
    };
    let result = match call.op {
        Op::TitleGet => checked().and_then(|id| titles.get(storage, app, profile, id).map_err(refusal)),
        Op::TitleRequest => checked().and_then(|id| {
            let name = call.name.as_deref().ok_or(("TypeError", "a title name is a string".to_string()))?;
            let (reply, ask) = titles.request(storage, pane, app, profile, id, name).map_err(|e| match e {
                Error::BadTitle => ("TypeError", e.to_string()),
                e => refusal(e),
            })?;
            if ask {
                crate::notify_toolbar(webview.app_handle(), shared);
            }
            Ok(reply)
        }),
        Op::TitlePlay => {
            let id = if id.is_some() { checked().map(Some) } else { Ok(None) };
            let result = id.and_then(|id| titles.play(storage, pane, app, profile, id));
            crate::notify_toolbar(webview.app_handle(), shared);
            result
        }
        _ => Err(("Error", "not a title call".into())),
    };
    answer(webview, call, result.map(|title| json!({ "title": title })));
}

/// Tells every pane whose document can see an entry that it changed. The
/// document that wrote it drops the message itself.
#[allow(clippy::too_many_arguments)]
fn push_change<R: Runtime>(
    handle: &AppHandle<R>,
    storage: &Storage,
    app: i64,
    area: Area,
    writer: i64,
    key: &str,
    from: &str,
    value: serde_json::Value,
) {
    for pane in Pane::ALL {
        let Some(webview) = handle.get_webview(pane.label()) else { continue };
        // Asked before the directory is locked: the answer comes from the main thread.
        let Ok(url) = webview.url() else { continue };
        let token = read(&storage.directory).hears(pane, url.as_str(), app, area, writer).map(str::to_string);
        let Some(token) = token else { continue };
        to_shim(&webview, json!({ "c": { "token": token, "area": area.name(), "key": key, "from": from, "v": value } }));
    }
}

fn pane_url<R: Runtime>(handle: &AppHandle<R>, pane: Pane) -> Option<String> {
    Some(handle.get_webview(pane.label())?.url().ok()?.to_string())
}

/// After the apps or a profile changed: every pane gets its new script, then
/// each pane `stale` picks reloads, so its document is one the script made.
fn apply<R: Runtime>(handle: &AppHandle<R>, storage: &Storage, stale: impl Fn(Pane, &str) -> bool) -> Result<(), String> {
    let reload: Vec<Pane> = Pane::ALL.into_iter().filter(|pane| pane_url(handle, *pane).is_some_and(|url| stale(*pane, &url))).collect();
    storage.reload(None).map_err(|e| e.to_string())?;
    // Not while a pane's webview is being replaced, which resets its script slot.
    let one_at_a_time = lock(&storage.switching);
    storage.install_scripts(handle);
    drop(one_at_a_time);
    for pane in reload {
        if let Some(webview) = handle.get_webview(pane.label()) {
            let _ = webview.eval("location.reload()");
        }
    }
    Ok(())
}

/// What to call the page a pane shows: its title, or failing that its address.
pub fn page_title<R: Runtime>(handle: &AppHandle<R>, pane: Pane) -> Result<String, String> {
    let webview = handle.get_webview(pane.label()).ok_or("pane is not open")?;
    let url = webview.url().map_err(|e| e.to_string())?;
    let address = || UrlScope::of_page(url.as_str()).map_or_else(|| url.to_string(), |scope| format!("{}{}", scope.origin, scope.path));
    Ok(crate::native::document_title(&webview).unwrap_or_else(address).chars().take(200).collect())
}

/// Adds the page a pane shows as an app, once that page has offered itself:
/// its origin and directory as the scope, its title as the title.
pub fn add_app<R: Runtime>(handle: &AppHandle<R>, storage: &Storage, pane: Pane) -> Result<(), String> {
    storage.refuse_unsaved()?;
    let webview = handle.get_webview(pane.label()).ok_or("pane is not open")?;
    let url = webview.url().map_err(|e| e.to_string())?;
    let scope = UrlScope::of_page(url.as_str()).ok_or("this page cannot be an app")?;
    if !storage.offered(pane, url.as_str()) {
        return Err("this page has not asked to save here".into());
    }
    let title = page_title(handle, pane)?;
    let added = lock(&storage.store).add_app(&title, scope).map_err(|e| e.to_string())?;
    apply(handle, storage, |_, url| url::Url::parse(url).is_ok_and(|url| added.scope.contains(&url)))
}

/// Removes the app the page a pane shows is in, and every entry it had.
pub fn remove_app<R: Runtime>(handle: &AppHandle<R>, storage: &Storage, pane: Pane) -> Result<(), String> {
    let url = pane_url(handle, pane).ok_or("pane is not open")?;
    let (removed, apps) = {
        let directory = read(&storage.directory);
        (directory.resolve(&url).ok_or("this page is not in an app")?.id, directory.apps.clone())
    };
    lock(&storage.store).remove_app(removed).map_err(|e| e.to_string())?;
    apply(handle, storage, |_, url| bounce_store::resolve(&apps, url).is_some_and(|app| app.id == removed))
}

/// Changes the nickname, the color or the avatar of the profile a pane is
/// on. Every pane on it showing an app reloads if the app would see a change.
pub fn set_profile<R: Runtime>(handle: &AppHandle<R>, storage: &Storage, pane: Pane, edit: ProfileEdit<'_>) -> Result<(), String> {
    storage.refuse_unsaved()?;
    let (profile, on, apps) = {
        let directory = read(&storage.directory);
        let profile = directory.profile(pane).ok_or("nobody is playing in that pane")?.id;
        (profile, directory.panes_on(profile), directory.apps.clone())
    };
    lock(&storage.store).edit_profile(profile, edit).map_err(|e| e.to_string())?;
    let seen = edit.color.is_some() || edit.avatar.is_some();
    apply(handle, storage, |p, url| seen && on.contains(&p) && bounce_store::resolve(&apps, url).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory() -> (Store, Directory) {
        let mut store = Store::open_in_memory().unwrap();
        store.add_app("Game", UrlScope::of_page("https://game.example/play/").unwrap()).unwrap();
        let directory = Directory::load(&store, HashMap::new()).unwrap();
        (store, directory)
    }

    const PAGE: &str = "https://game.example/play/level2.html";

    #[test]
    fn both_panes_start_on_the_pilot_profile_and_are_one_player() {
        let (store, directory) = directory();
        let pilot = store.profiles().unwrap().remove(0);
        assert_eq!(directory.profiles, vec![pilot.clone()]);
        assert_eq!((directory.profile(Pane::Left), directory.profile(Pane::Right)), (Some(&pilot), Some(&pilot)));
        assert_eq!(directory.panes_on(pilot.id), Pane::ALL);
        // The same records the next time the app starts.
        assert_eq!(Directory::load(&store, HashMap::new()).unwrap().panes, directory.panes);
    }

    #[test]
    fn a_change_reaches_the_panes_whose_page_sees_the_entry() {
        let (mut store, directory) = directory();
        let app = directory.apps[0].id;
        let pilot = directory.profile(Pane::Left).unwrap().id;
        // Both panes on one profile: each hears the other's writes, by its own token.
        for area in [Area::Storage, Area::Shared] {
            for pane in Pane::ALL {
                assert_eq!(directory.hears(pane, PAGE, app, area, pilot), directory.token(pane, app));
            }
        }
        assert_eq!(directory.hears(Pane::Right, "https://other.example/", app, Area::Shared, pilot), None);

        // The right pane on a profile of its own: only the computer's entries cross.
        let other = store.add_profile().unwrap();
        store.set_pane_profile(2, Some(other.id)).unwrap();
        let directory = Directory::load(&store, directory.tokens).unwrap();
        assert_eq!(directory.profile(Pane::Right), Some(&other));
        assert_eq!(directory.panes_on(pilot), [Pane::Left, Pane::Third, Pane::Fourth]);
        assert_eq!(directory.hears(Pane::Right, PAGE, app, Area::Storage, pilot), None);
        assert_eq!(directory.hears(Pane::Left, PAGE, app, Area::Storage, other.id), None);
        assert!(directory.hears(Pane::Right, PAGE, app, Area::Storage, other.id).is_some());
        assert!(directory.hears(Pane::Right, PAGE, app, Area::Shared, pilot).is_some());
    }

    #[test]
    fn a_pane_whose_webview_was_replaced_gets_new_tokens() {
        let dir = std::env::temp_dir().join(format!("bounce-switch-test-{}", bounce_store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = Storage::open(&dir.join("store.sqlite3")).unwrap();
        let app = lock(&storage.store).add_app("Game", UrlScope::of_page(PAGE).unwrap()).unwrap().id;
        storage.reload(None).unwrap();
        let token = |pane| read(&storage.directory).token(pane, app).unwrap().to_string();
        let (left, right) = (token(Pane::Left), token(Pane::Right));
        lock(&storage.offers)[1] = UrlScope::of_page("https://other.example/");

        let added = storage.add_profile().unwrap();
        assert!(storage.assign(Pane::Right, Some(99)).is_err());
        storage.assign(Pane::Right, Some(added)).unwrap();
        storage.pane_replaced(Pane::Right);
        assert_eq!(token(Pane::Left), left);
        assert_ne!(token(Pane::Right), right);
        assert!(!storage.offered(Pane::Right, "https://other.example/"));
        assert_eq!(storage.pane_profile(Pane::Right), Some(added));
        assert_ne!(storage.browsing(added), storage.browsing(storage.pane_profile(Pane::Left).unwrap()));
        assert_eq!(storage.pane_summary(Pane::Right, PAGE).profile, Some(added));
        assert_eq!(storage.profiles().iter().map(|p| p.nickname.as_str()).collect::<Vec<_>>(), ["Player 1", "Player 2"]);
        assert!(storage.browsing(99).is_err());
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_token_is_per_pane_and_per_app_and_lasts_while_the_app_does() {
        let (mut store, directory) = directory();
        let app = directory.apps[0].id;
        let left = directory.token(Pane::Left, app).unwrap().to_string();
        assert_ne!(Some(left.as_str()), directory.token(Pane::Right, app));
        assert_eq!(directory.token(Pane::Left, 99), None);

        let other = store.add_app("Other", UrlScope::of_page("https://other.example/").unwrap()).unwrap();
        let directory = Directory::load(&store, directory.tokens).unwrap();
        assert_eq!(directory.token(Pane::Left, app), Some(left.as_str()));
        assert!(directory.token(Pane::Left, other.id).is_some());

        store.remove_app(app).unwrap();
        let directory = Directory::load(&store, directory.tokens).unwrap();
        assert_eq!(directory.token(Pane::Left, app), None);
        assert_eq!(directory.resolve("https://game.example/play/x").map(|a| a.id), None);
        assert_eq!(directory.resolve("https://other.example/x").map(|a| a.id), Some(other.id));
    }

    #[test]
    fn an_offer_is_for_one_pane_and_the_scope_it_came_from() {
        let dir = std::env::temp_dir().join(format!("bounce-offer-test-{}", bounce_store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = Storage::open(&dir.join("store.sqlite3")).unwrap();
        let page = "https://game.example/play/index.html";
        assert!(!storage.offered(Pane::Left, page));
        lock(&storage.offers)[0] = UrlScope::of_page(page);
        assert!(storage.offered(Pane::Left, "https://game.example/play/level2.html?x"));
        assert!(!storage.offered(Pane::Right, page));
        assert!(!storage.offered(Pane::Left, "https://game.example/other/"));
        assert!(!storage.offered(Pane::Left, "https://evil.example/play/index.html"));
        assert!(!storage.offered(Pane::Left, "about:blank"));
        let summary = storage.pane_summary(Pane::Left, page);
        assert!(summary.offered && summary.app.is_none());
        assert_eq!(summary.origin.as_deref(), Some("https://game.example"));
        // Once it is an app there is nothing left to offer.
        lock(&storage.store).add_app("Game", UrlScope::of_page(page).unwrap()).unwrap();
        storage.reload(None).unwrap();
        let summary = storage.pane_summary(Pane::Left, page);
        assert!(!summary.offered && summary.app.as_deref() == Some("Game"));
        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bounce-{name}-{}", bounce_store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_store_that_will_not_open_is_left_as_it_was() {
        let dir = temp_dir("corrupt");
        let path = dir.join("household.sqlite3");
        let garbage: Vec<u8> = b"not a database, but a family's saves a fix could bring back".iter().copied().cycle().take(8192).collect();
        std::fs::write(&path, &garbage).unwrap();
        let error = Storage::open(&path).err().unwrap();
        assert!(error.contains("not a database") && error.contains("household.sqlite3"), "{error}");
        assert_eq!(std::fs::read(&path).unwrap(), garbage);
        assert!(!dir.join("household.sqlite3-wal").exists());

        // A directory where the file should be.
        std::fs::create_dir(dir.join("store.sqlite3")).unwrap();
        assert!(Storage::open(&dir.join("store.sqlite3")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unsaved_store_browses_on_the_pilot_profile_and_keeps_nothing() {
        let storage = Storage::unsaved();
        assert!(!storage.saving);
        let pilot = storage.pane_profile(Pane::Left).unwrap();
        assert_eq!(storage.browsing(pilot).unwrap(), bounce_store::PILOT_BROWSING_ID);
        assert_eq!(storage.pane_profile(Pane::Right), Some(pilot));
        assert!(storage.add_profile().unwrap_err().starts_with("saving is off"));
        assert_eq!(storage.profiles().len(), 1);
        // No apps, so no page has `bounce`, and the toolbar shows no app.
        assert!(read(&storage.directory).apps.is_empty());
        assert_eq!(storage.pane_summary(Pane::Left, PAGE).app, None);
        // Work still runs in order, and one that panics fails alone.
        let (done, heard) = mpsc::channel();
        storage.run(Box::new(|| panic!("one bad call")));
        storage.run(Box::new(move || done.send(()).unwrap()));
        heard.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
    }

    #[test]
    fn errors_reach_the_page_under_the_names_the_api_promises() {
        assert_eq!(refusal(Error::BadKey).0, "TypeError");
        assert_eq!(refusal(Error::BadValue).0, "TypeError");
        assert_eq!(refusal(Error::QuotaExceeded).0, "QuotaExceededError");
        assert_eq!(refusal(Error::NoSuchApp).0, "Error");
    }

    #[test]
    fn a_call_is_read_from_what_the_shim_sends() {
        let call: Call = serde_json::from_str(r#"{"token":"t","doc":"d","id":3,"op":"set","area":"shared","key":"k","b64":"AQL/"}"#).unwrap();
        assert!(call.op == Op::Set && call.area == Some(Area::Shared) && call.json.is_none());
        assert_eq!(BASE64.decode(call.b64.unwrap()).unwrap(), [1, 2, 255]);
        let call: Call = serde_json::from_str(r#"{"token":"t","doc":"d","id":4,"op":"title_request","title":"abc","name":"Game"}"#).unwrap();
        assert!(call.op == Op::TitleRequest && call.area.is_none() && call.title.as_deref() == Some("abc"));
        assert!(serde_json::from_str::<Call>(r#"{"token":"t","doc":"d","id":3,"op":"drop","area":"shared"}"#).is_err());
        assert!(serde_json::from_str::<Call>(r#"{"token":"t","doc":"d","id":3,"op":"get","area":"toolbar"}"#).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn every_profile_names_temporary_browsing_data_of_its_own() {
        let storage = Storage::unsaved();
        let pilot = storage.pane_profile(Pane::Left).unwrap();
        assert_eq!(storage.temporary_browsing(pilot), storage.temporary_browsing(pilot));
        assert_ne!(storage.temporary_browsing(pilot), storage.browsing(pilot));
    }

    #[test]
    fn in_a_family_no_pane_starts_on_an_adults_profile() {
        let person = |id: i64, is_child| bounce_store::FamilyProfile {
            id, player_key: [id as u8; 16], is_child, adult_id: (!is_child).then_some(1), kid_safe: true, name: "A".into(),
            card_code: is_child.then_some([1; 16]), avatar: "🦊".into(), color: 0, last_changed_ms: 0,
        };
        let mut store = Store::open_in_memory().unwrap();
        let membership = bounce_store::Membership { family: 1, device: 1 };
        // Before it joins, a pane starts where it was.
        lock_adults(&mut store).unwrap();
        assert!(store.pane_profile(1).unwrap().is_some());
        store.join(&bounce_store::Joined { membership, profiles: vec![person(1, false), person(2, true)], keep: vec![] }).unwrap();
        let ids: Vec<i64> = store.profiles().unwrap().iter().map(|p| p.id).collect();
        store.set_pane_profile(1, Some(ids[0])).unwrap();
        store.set_pane_profile(2, Some(ids[1])).unwrap();
        lock_adults(&mut store).unwrap();
        assert_eq!((store.pane_profile(1).unwrap(), store.pane_profile(2).unwrap()), (None, Some(ids[1])));
        let storage = Storage::new(store, true).unwrap();
        assert_eq!(storage.profiles().iter().map(|p| p.opens).collect::<Vec<_>>(), [Opens::Phone, Opens::Card]);
        // A pane with nobody in it has no player, so its documents get no `bounce`.
        assert_eq!(storage.document_script(Pane::Left, "key"), "");
    }
}
