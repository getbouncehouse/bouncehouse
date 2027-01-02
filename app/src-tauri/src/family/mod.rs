//! This computer and its family: joining one with a phone, keeping its
//! people as the server has them, opening the locked ones, and starting
//! again when an adult removes it. Contract: docs/specs/family-data.md.

mod server;

pub use server::kept_as;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bounce_core::Pane;
use bounce_store::{Favorite, FamilyPerson, Hint, Joined, KeptBlocked, KeptVisit};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Runtime, State, Webview};

use crate::problems::{lock, log};
use crate::{Shared, notify_toolbar, parse_pane, storage};
use server::{Changed, Choices, Failure, Invitee, NewPerson, Reading, Server, Token, Verified};

/// How often the server is asked whether a QR code on the screen was scanned.
const ASK_EVERY: Duration = Duration::from_secs(2);
/// How long after a lost answer it is asked for again.
const RETRY_AFTER: Duration = Duration::from_secs(5);
const SYNC_EVERY: Duration = Duration::from_secs(60);
/// The same, while a child here waits to hear whether they get more time.
const ANSWER_EVERY: Duration = Duration::from_secs(10);
/// A little less, so that each timed sync sends, and others soon after it don't.
const SEND_AFTER: Duration = Duration::from_secs(55);
/// Visits, or blocked pages, the server takes at once.
const MOST_SENT: usize = 500;
/// A window can come to the front many times in a row: on Windows, going from
/// one pane to another may count.
const FRONT_AFTER: Duration = Duration::from_secs(5);
/// How long someone who signs in waits for the family's news.
const CHECK_WAIT: Duration = Duration::from_secs(2);
/// How long a child waits for their history from every computer.
const READ_WAIT: Duration = Duration::from_secs(5);
/// Days a child's time on each site is added up over, today included.
const READ_DAYS: i64 = 7;
/// Visits read from this computer at once, as many as the server answers with.
const READ_VISITS: usize = 100;
const TALLY_EVERY: Duration = Duration::from_secs(10);
/// The keychain's account name for this computer's token.
const TOKEN: &str = "family-token";
/// What a child's card says, before its code: `server/src/Family.tsx` prints it.
const CARD: &str = "bouncehouse:card:";

/// Where joining a family stands. Nothing here changes until Finish is answered.
#[derive(Clone, Default, Serialize)]
#[serde(tag = "step", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Step {
    #[default]
    None,
    Starting,
    Scan { url: String },
    Digits,
    /// The digits are sent. `waiting`: no answer yet, so they are sent again.
    Checking { waiting: bool },
    Match {
        /// The adult's own profile, and none in a new family.
        you: Option<i64>,
        name: String,
        is_admin: bool,
        people: Vec<Person>,
        /// The profiles already on this computer.
        profiles: Vec<Here>,
        /// Why they are asked again.
        message: Option<String>,
        /// The digits that were right, for asking again who is in the family.
        #[serde(skip)]
        digits: String,
    },
    Finishing { waiting: bool },
    Failed { why: Why, message: String },
    /// Joined, but these people's invitations could not be sent.
    NotInvited { names: Vec<String> },
    /// An adult removed this computer, and it starts again.
    Left,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    Ended,
    Wrong,
    Offline,
    /// For another reason, the server's or this computer's, which the message says.
    Refused,
}

/// Someone in the family already.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    id: i64,
    name: String,
    avatar: String,
    color: String,
    is_child: bool,
}

/// A profile on this computer, and what tells an adult whose it was.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Here {
    id: i64,
    nickname: String,
    avatar: String,
    color: String,
    played_ms: Option<i64>,
    saves: i64,
    sites: Vec<(String, i64)>,
}

/// An adult's profile a pane is asking to open.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opening {
    person: i64,
    /// What its QR code holds, once the server has said.
    url: Option<String>,
    error: Option<String>,
}

/// The choices for the server, and what only this computer needs with them.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct Setup {
    choices: Choices,
    /// Whose each profile kept is, by this computer's number for its person.
    keep: Vec<(i64, Whose)>,
    /// For asking again who is in the family, if that has changed.
    digits: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Whose {
    /// The adult who is joining this computer.
    You,
    /// Someone in the family, by its number for them.
    Known(i64),
    /// A child being added, by their place among `children`.
    New(usize),
}

/// Someone as the adult made them on the screen.
#[derive(Deserialize)]
pub struct Made {
    name: String,
    avatar: String,
    color: String,
}

/// Someone in the family already, changed there.
#[derive(Deserialize)]
pub struct MadeKnown {
    id: i64,
    #[serde(flatten)]
    made: Made,
}

/// All the adult chose there. `you`: for an adult new to the family.
#[derive(Deserialize)]
pub struct Chosen {
    you: Option<Made>,
    children: Vec<Made>,
    changed: Vec<MadeKnown>,
    invitations: Vec<Invitee>,
    keep: Vec<(i64, Whose)>,
}

#[derive(Default)]
pub struct Families {
    step: Mutex<Step>,
    openings: Mutex<[Option<Opening>; Pane::COUNT]>,
    /// Counts what makes work already under way for a screen moot: another
    /// try at joining, or another opening in that pane.
    joining: AtomicU64,
    opening: [AtomicU64; Pane::COUNT],
    /// One sync at a time, and none while a join is being taken.
    syncing: tokio::sync::Mutex<()>,
    wake: tokio::sync::Notify,
    /// When the last sync began.
    synced: Mutex<Option<Instant>>,
    /// Whether the server said, in the last sync, that it keeps the history.
    keeps_history: AtomicBool,
    token: Mutex<Option<Token>>,
}

/// What the toolbar shows of it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    joined: bool,
    #[serde(flatten)]
    step: Step,
}

impl Families {
    pub fn summary(&self, joined: bool) -> Summary {
        Summary { joined, step: lock(&self.step).clone() }
    }

    pub fn opening(&self, pane: Pane) -> Option<Opening> {
        lock(&self.openings)[pane.index()].clone()
    }

    /// Whether the screens for joining cover the panes.
    pub fn covers(&self) -> bool {
        !matches!(*lock(&self.step), Step::None)
    }

    /// Syncs soon: something changed here.
    pub fn changed(&self) {
        self.wake.notify_one();
    }

    /// Someone is back at the window: syncs soon, unless one has just begun.
    pub fn came_to_front(&self) {
        if lock(&self.synced).is_none_or(|at| at.elapsed() >= FRONT_AFTER) {
            self.changed();
        }
    }

    /// The token, from the keychain the first time.
    fn token<R: Runtime>(&self, app: &AppHandle<R>) -> Result<Token, String> {
        let mut token = lock(&self.token);
        if token.is_none() {
            let text = keychain(app)?.get_password().map_err(|e| format!("the keychain: {e}"))?;
            *token = Some(Token::parse(&text).ok_or("the keychain's token is not one")?);
        }
        token.clone().ok_or_else(|| "no token".into())
    }

    fn keep_token<R: Runtime>(&self, app: &AppHandle<R>, new: Option<Token>) -> Result<(), String> {
        let entry = keychain(app)?;
        match &new {
            Some(token) => entry.set_password(token.text()).map_err(|e| format!("the keychain: {e}"))?,
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => log(&format!("family: the token stays in the keychain: {e}")),
            },
        }
        *lock(&self.token) = new;
        Ok(())
    }
}

/// Kept under the bundle identifier, as the app's data directory is.
fn keychain<R: Runtime>(app: &AppHandle<R>) -> Result<keyring::Entry, String> {
    keyring::Entry::new(&app.config().identifier, &kept_as(TOKEN)).map_err(|e| format!("the keychain: {e}"))
}

/// One server for the run.
fn server() -> Result<&'static Server, String> {
    static SERVER: std::sync::OnceLock<Result<Server, String>> = std::sync::OnceLock::new();
    SERVER.get_or_init(Server::new).as_ref().map_err(Clone::clone)
}

fn set_step<R: Runtime>(app: &AppHandle<R>, shared: &Shared, step: Step) {
    *lock(&shared.families.step) = step;
    crate::cover::hide_panes(app, shared, shared.families.covers());
    notify_toolbar(app, shared);
}

/// Whether what began as try `attempt` is still what the screen is for.
fn current(shared: &Shared, attempt: u64) -> bool {
    shared.families.joining.load(Ordering::SeqCst) == attempt
}

fn failed(e: &Failure) -> Step {
    if let Failure::Local(why) = e {
        log(&format!("family: joining failed here: {why}"));
    }
    let why = match e {
        Failure::Offline(_) => Why::Offline,
        e if e.is("ended") => Why::Ended,
        e if e.is("wrong") => Why::Wrong,
        Failure::Refused { .. } | Failure::Local(_) => Why::Refused,
    };
    Step::Failed { why, message: e.message() }
}

/// Why Finish came to nothing. The server may have added this computer before
/// the computer itself failed.
fn unfinished(e: &Failure) -> Step {
    match (failed(e), e) {
        (Step::Failed { why, message }, Failure::Local(_)) => Step::Failed { why, message: format!("{message} If your phone lists this computer in your family, remove it there first.") },
        (step, _) => step,
    }
}

// --- Joining ------------------------------------------------------------------

/// Shows a QR code to join a family with, a new one each time.
#[tauri::command]
pub async fn start_joining<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>) -> Result<(), String> {
    let shared = shared.inner().clone();
    shared.storage.refuse_unsaved()?;
    let name = {
        let store = lock(&shared.storage.store);
        let taken = store.membership().map_err(|e| e.to_string())?.is_some() || store.joining().map_err(|e| e.to_string())?.is_some();
        if taken {
            return Err("this computer is already in a family".into());
        }
        store.device_name().map_err(|e| e.to_string())?
    };
    let attempt = shared.families.joining.fetch_add(1, Ordering::SeqCst) + 1;
    set_step(&app, &shared, Step::Starting);
    let token = Token::new();
    let started = async {
        shared.families.keep_token(&app, Some(token.clone())).map_err(|e| {
            log(&format!("family: {e}"));
            Failure::Refused { code: String::new(), message: "This computer’s keychain said no, and Bounce House keeps its key to your family there.".into() }
        })?;
        server().map_err(Failure::Offline)?.start(&token, &name).await
    }
    .await;
    if !current(&shared, attempt) {
        return Ok(());
    }
    match started {
        Ok(url) => {
            set_step(&app, &shared, Step::Scan { url });
            tauri::async_runtime::spawn(await_scan(app, shared, token, attempt));
        }
        Err(e) => {
            if let Failure::Offline(why) = &e {
                log(&format!("family: no pairing: {why}"));
            }
            set_step(&app, &shared, failed(&e));
        }
    }
    Ok(())
}

async fn await_scan<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>, token: Token, attempt: u64) {
    loop {
        tokio::time::sleep(ASK_EVERY).await;
        if !current(&shared, attempt) {
            return;
        }
        let Ok(server) = server() else { return };
        let claimed = server.claimed(&token).await;
        if !current(&shared, attempt) {
            return;
        }
        match claimed {
            Ok(true) => return set_step(&app, &shared, Step::Digits),
            Err(e @ (Failure::Refused { .. } | Failure::Local(_))) => return set_step(&app, &shared, failed(&e)),
            Ok(false) | Err(Failure::Offline(_)) => {}
        }
    }
}

/// Leaves the screens for joining. Not once Finish was pressed: the server
/// may have this computer in the family already.
#[tauri::command]
pub async fn cancel_joining<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>) -> Result<(), String> {
    let shared = shared.inner().clone();
    if matches!(*lock(&shared.families.step), Step::Finishing { .. }) {
        return Err("this computer is joining the family".into());
    }
    shared.families.joining.fetch_add(1, Ordering::SeqCst);
    set_step(&app, &shared, Step::None);
    // Past joining, the token is the family's.
    if shared.storage.joined() {
        return Ok(());
    }
    if let Ok(token) = shared.families.token(&app) {
        shared.families.keep_token(&app, None)?;
        // It runs out by itself if this doesn't arrive.
        if let Ok(server) = server() {
            let _ = server.cancel(&token).await;
        }
    }
    Ok(())
}

/// Sends the two digits on the phone, again until there is an answer.
#[tauri::command]
pub async fn send_digits<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, digits: String) -> Result<(), String> {
    let shared = shared.inner().clone();
    if !matches!(*lock(&shared.families.step), Step::Digits) {
        return Err("nothing is asking for the digits".into());
    }
    let attempt = shared.families.joining.load(Ordering::SeqCst);
    check_digits(&app, &shared, &digits, attempt, None).await;
    Ok(())
}

/// What asking the server takes. Without it, asking again is no use.
fn key<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> Result<(Token, &'static Server), Failure> {
    Ok((shared.families.token(app).map_err(Failure::Local)?, server().map_err(Failure::Local)?))
}

async fn check_digits<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, digits: &str, attempt: u64, message: Option<String>) {
    set_step(app, shared, Step::Checking { waiting: false });
    loop {
        let answer = match key(app, shared) {
            Ok((token, server)) => server.digits(&token, digits).await,
            Err(e) => Err(e),
        };
        if !current(shared, attempt) {
            return;
        }
        let step = match answer.and_then(|verified| matching(shared, verified, message.clone(), digits).map_err(Failure::Local)) {
            Ok(step) => step,
            Err(Failure::Offline(_)) => {
                set_step(app, shared, Step::Checking { waiting: true });
                tokio::time::sleep(RETRY_AFTER).await;
                if !current(shared, attempt) {
                    return;
                }
                continue;
            }
            Err(e) => failed(&e),
        };
        return set_step(app, shared, step);
    }
}

fn matching(shared: &Shared, verified: Verified, message: Option<String>, digits: &str) -> Result<Step, String> {
    let store = lock(&shared.storage.store);
    let here = |p: bounce_store::Person| {
        let Hint { played_ms, saves, sites } = store.hint(p.id).map_err(|e| e.to_string())?;
        Ok(Here { id: p.id, nickname: p.nickname, avatar: p.avatar, color: p.color, played_ms, saves, sites })
    };
    let profiles = store.people().map_err(|e| e.to_string())?.into_iter().map(here).collect::<Result<_, String>>()?;
    let person = |p: FamilyPerson| Person { id: p.id, name: p.name, avatar: p.avatar, color: bounce_store::color_text(p.color), is_child: p.is_child };
    let people = verified.people.into_iter().map(person).collect();
    Ok(Step::Match { you: verified.you, name: verified.name, is_admin: verified.is_admin, people, profiles, message, digits: digits.into() })
}

/// Joins the family, with whose each profile kept is. The rest are deleted,
/// once the server has answered.
#[tauri::command]
pub async fn finish_joining<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, chosen: Chosen) -> Result<(), String> {
    let shared = shared.inner().clone();
    let Step::Match { you, people, digits, .. } = lock(&shared.families.step).clone() else {
        return Err("nothing is being matched".into());
    };
    let here = lock(&shared.storage.store).people().map_err(|e| e.to_string())?;
    let keys = here.into_iter().map(|p| (p.id, p.player_key)).collect();
    let setup = choose(you, &people, digits, &keys, chosen)?;
    let kept = serde_json::to_string(&setup).map_err(|e| e.to_string())?;
    lock(&shared.storage.store).set_joining(Some(&kept)).map_err(|e| e.to_string())?;
    let attempt = shared.families.joining.load(Ordering::SeqCst);
    finish(app, shared, setup, attempt).await;
    Ok(())
}

/// What the server is asked for. `keys`: the `player_key` of each profile here,
/// which goes with it to someone new, so that no page takes them for another player.
fn choose(you: Option<i64>, people: &[Person], digits: String, keys: &HashMap<i64, [u8; 16]>, chosen: Chosen) -> Result<Setup, String> {
    let number = |color: &str| bounce_store::color_number(color).map_err(|e| e.to_string());
    let key = |whose: Whose| chosen.keep.iter().find(|(_, theirs)| *theirs == whose).and_then(|(here, _)| keys.get(here).copied()).unwrap_or_else(bounce_store::random_key);
    let person = |made: &Made, whose: Whose| Ok::<_, String>(NewPerson { player_key: server::encode(&key(whose)), name: made.name.trim().into(), avatar: made.avatar.clone(), color: number(&made.color)? });
    let you = match (you, &chosen.you) {
        (Some(_), _) => None,
        (None, Some(made)) => Some(person(made, Whose::You)?),
        (None, None) => return Err("nobody was made for the adult".into()),
    };
    let children = chosen.children.iter().enumerate().map(|(at, made)| person(made, Whose::New(at))).collect::<Result<_, _>>()?;
    let changed = |MadeKnown { id, made }: &MadeKnown| Ok::<_, String>(Changed { id: *id, name: made.name.trim().into(), avatar: made.avatar.clone(), color: number(&made.color)? });
    let changed = chosen.changed.iter().map(changed).collect::<Result<_, _>>()?;
    let known = people.iter().map(|p| p.id).collect();
    Ok(Setup { choices: Choices { you, children, changed, invitations: chosen.invitations, known }, keep: chosen.keep, digits })
}

/// The server's answer, with each profile kept given to its person's number.
fn joined(setup: &Setup, finished: server::Finished) -> Result<Joined, String> {
    let by_key = |key: &str| finished.people.iter().find(|p| server::encode(&p.player_key) == key).map(|p| p.id);
    let person = |whose: Whose| match whose {
        Whose::You => Some(finished.you),
        Whose::Known(id) => Some(id),
        Whose::New(at) => by_key(&setup.choices.children.get(at)?.player_key),
    };
    let keep = setup.keep.iter().map(|(here, whose)| Some((*here, person(*whose)?))).collect::<Option<_>>();
    Ok(Joined { membership: finished.membership, keep: keep.ok_or("the server's answer leaves someone out")?, people: finished.people, zones: finished.zones })
}

/// Asks until the server answers, however long that takes: it may have made
/// the family already. A failure of this computer's own is shown instead, and
/// ends the try: the screen has no Cancel while it asks.
async fn finish<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>, setup: Setup, attempt: u64) {
    set_step(&app, &shared, Step::Finishing { waiting: false });
    let forget = |shared: &Shared| {
        if let Err(e) = lock(&shared.storage.store).set_joining(None) {
            log(&format!("family: the choices were not forgotten: {e}"));
        }
    };
    loop {
        let answer = match key(&app, &shared) {
            Ok((token, server)) => server.finish(&token, &setup.choices).await,
            Err(e) => Err(e),
        };
        let taken = match answer {
            Ok(mut finished) => {
                let (names, heard) = (std::mem::take(&mut finished.not_invited), finished.heard.clone());
                let _alone = shared.families.syncing.lock().await;
                joined(&setup, finished).and_then(|joined| crate::join_family(&app, &shared, &joined, &heard)).map(|()| names).map_err(Failure::Local)
            }
            Err(e) => Err(e),
        };
        match taken {
            Ok(names) => {
                set_step(&app, &shared, if names.is_empty() { Step::None } else { Step::NotInvited { names } });
                return shared.families.changed();
            }
            Err(Failure::Offline(e)) => {
                log(&format!("family: no answer to Finish: {e}"));
                set_step(&app, &shared, Step::Finishing { waiting: true });
                tokio::time::sleep(RETRY_AFTER).await;
            }
            // The family is not the one that was matched: ask who is in it now.
            Err(e) if e.is("changed") => {
                forget(&shared);
                return Box::pin(check_digits(&app, &shared, &setup.digits, attempt, Some(e.message()))).await;
            }
            Err(e) => {
                forget(&shared);
                return set_step(&app, &shared, unfinished(&e));
            }
        }
    }
}

// --- In a family -----------------------------------------------------------------

/// Counts the sites each person has open, until this computer joins a family:
/// what tells whose each profile is when it does.
fn spawn_tally<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(TALLY_EVERY).await;
            if shared.storage.joined() {
                // It may leave the family later in this run.
                continue;
            }
            for (person, domain) in crate::sites_on_screen(&app, &shared) {
                if let Err(e) = lock(&shared.storage.store).tally(person, &domain, TALLY_EVERY.as_millis() as i64) {
                    log(&format!("family: a site was not counted: {e}"));
                }
            }
        }
    });
}

/// Finishes a join the last run left without an answer, then syncs at once,
/// after a change, when the window comes to the front, and every `SYNC_EVERY`.
pub fn spawn<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>) {
    spawn_tally(app.clone(), shared.clone());
    tauri::async_runtime::spawn(async move {
        let left = lock(&shared.storage.store).joining().ok().flatten();
        if let Some(setup) = left.and_then(|text| serde_json::from_str::<Setup>(&text).ok()) {
            let attempt = shared.families.joining.load(Ordering::SeqCst);
            finish(app.clone(), shared.clone(), setup, attempt).await;
        }
        let mut sent: Option<Instant> = None;
        loop {
            sync(&app, &shared).await;
            if sent.is_none_or(|at| at.elapsed() >= SEND_AFTER) {
                sent = Some(Instant::now());
                send_history(&app, &shared).await;
            }
            crate::erase_profile(&app, &shared).await;
            tokio::select! {
                () = shared.families.wake.notified() => {}
                () = tokio::time::sleep(if shared.covers.is_waiting() { ANSWER_EVERY } else { SYNC_EVERY }) => {}
            }
        }
    });
}

async fn sync<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    let _alone = shared.families.syncing.lock().await;
    *lock(&shared.families.synced) = Some(Instant::now());
    let (membership, looks, rules_version) = {
        let store = lock(&shared.storage.store);
        let Ok(Some(membership)) = store.membership() else { return };
        let (Ok(looks), Ok(rules_version)) = (store.looks(), store.rules_version()) else { return };
        (membership, looks, rules_version)
    };
    // Without its token it can neither sync nor be told it was removed: it stays as it is.
    let (token, server) = match (shared.families.token(app), server()) {
        (Ok(token), Ok(server)) => (token, server),
        (Err(e), _) | (_, Err(e)) => return log(&format!("family: no sync: {e}")),
    };
    match server.sync(&token, membership.family, &looks, rules_version).await {
        Ok(server::Synced { name, people, keeps_history, rules, counted, zones, heard }) => {
            shared.families.keeps_history.store(keeps_history, Ordering::SeqCst);
            let taken = crate::take_people(app, shared, &name, &people, &looks);
            if let Err(e) = &taken {
                log(&format!("family: a sync was not taken: {e}"));
            }
            // Only after the people, whom they name: a rule for a child who is
            // not here yet would be dropped, and its version not sent again.
            if let Some(rules) = rules.filter(|_| taken.is_ok()) {
                let taken = lock(&shared.storage.store).take_rules(&rules).map_err(|e| e.to_string());
                if let Err(e) = taken.and_then(|()| shared.storage.reload(None).map_err(|e| e.to_string())) {
                    log(&format!("family: the rules were not taken: {e}"));
                }
                // Whether a page is starred comes with them.
                notify_toolbar(app, shared);
                // And limits, and time an adult gave.
                crate::cover::soon(app, shared);
            }
            // Each time, for a page that would not close the last.
            crate::blocked::apply(app, shared);
            let mut store = lock(&shared.storage.store);
            if let Err(e) = store.take_time_zones(&zones).and_then(|()| shared.storage.time.heard(&mut store, &heard)) {
                log(&format!("family: the time was not taken: {e}"));
            }
            // After the people and the time zones, which it goes by. Of the day
            // the server took it for, however late the answer.
            if let Some(zones) = shared.storage.time.zones()
                && let Err(e) = store.take_elsewhere(&zones, heard.server_ms, &counted)
            {
                log(&format!("family: what other computers counted was not taken: {e}"));
            }
        }
        // The one answer that erases the family here.
        Err(e) if e.is("removed") => match crate::leave_family(app, shared) {
            Ok(()) => {
                let _ = shared.families.keep_token(app, None);
                set_step(app, shared, Step::Left);
            }
            Err(e) => log(&format!("family: not erased: {e}")),
        },
        Err(Failure::Offline(_)) => {}
        Err(e) => log(&format!("family: the server refused a sync: {}", e.message())),
    }
}

/// Sends what has counted since it was last sent. What gets no answer is sent
/// again the next time. Never logs what it sends.
async fn send_history<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    while shared.families.keeps_history.load(Ordering::SeqCst) {
        let (Ok(membership), Ok(token), Ok(server)) = (membership(shared), shared.families.token(app), server()) else { return };
        let unsent = {
            let store = lock(&shared.storage.store);
            store.unsent_visits(MOST_SENT).and_then(|visits| Ok((visits, store.unsent_blocked(MOST_SENT)?)))
        };
        let (visits, blocked) = match unsent {
            Ok(unsent) => unsent,
            Err(e) => return log(&format!("history: what to send was not read: {e}")),
        };
        let sent = async {
            if !visits.is_empty() {
                server.send_visits(&token, membership.family, &visits).await?;
                lock(&shared.storage.store).sent_visits(&visits).map_err(|e| Failure::Local(e.to_string()))?;
            }
            if !blocked.is_empty() {
                server.send_blocked(&token, membership.family, &blocked).await?;
                lock(&shared.storage.store).sent_blocked(&blocked).map_err(|e| Failure::Local(e.to_string()))?;
            }
            Ok(())
        };
        match sent.await {
            Ok(()) => {}
            // The next sync hears of a removal, or that the server keeps none.
            Err(Failure::Offline(_)) => return,
            Err(Failure::Local(e)) => return log(&format!("history: not marked as sent: {e}")),
            Err(e) => return log(&format!("history: the server refused it: {}", e.message())),
        }
        if visits.len() < MOST_SENT && blocked.len() < MOST_SENT {
            return;
        }
    }
}

/// Asks the family's adults for the page that a pane's blocked page is about.
/// Which one that is, and who asks, is read here and never taken from the page.
#[tauri::command]
pub async fn ask_for_page<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, webview: Webview<R>) -> Result<(), String> {
    let about = crate::blocked::about(&webview, &shared).ok_or("This page isn’t blocked any more. Reload it.")?;
    let person = shared.storage.person(about.person)?.family_id.ok_or("only a child of the family asks")?;
    let asked = server::Asked { person, page: about.page, activity: about.activity, blocks: about.blocks };
    server()?.ask_for_page(&shared.families.token(&app)?, membership(&shared)?.family, &asked).await.map_err(|e| e.message())?;
    // For the page to know it was asked for, whenever it opens again.
    let shared = shared.inner().clone();
    tauri::async_runtime::spawn(async move { sync(&app, &shared).await });
    Ok(())
}

/// Asks the family's adults to give a child more time. In this computer's number for them.
pub async fn ask_for_time<R: Runtime>(app: &AppHandle<R>, shared: &Shared, person: i64) -> Result<(), String> {
    let person = shared.storage.person(person)?.family_id.ok_or("only a child of the family asks")?;
    server()?.ask_for_time(&shared.families.token(app)?, membership(shared)?.family, person).await.map_err(|e| e.message())
}

/// Stars a page for the child in a pane, or takes its star away. What is here
/// changes only by the sync that follows, so it is never ahead of the server.
pub async fn star<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane, favorite: &Favorite, is_starred: bool) -> Result<(), String> {
    let person = shared.storage.pane_person(pane).ok_or("nobody is in that pane")?;
    let person = shared.storage.person(person)?.family_id.ok_or("only a child of the family stars a page")?;
    server()?.star(&shared.families.token(app)?, membership(shared)?.family, person, favorite, is_starred).await.map_err(|e| e.message())?;
    sync(app, shared).await;
    Ok(())
}

/// What the child in a pane was kept from, for that child: from every
/// computer, or from this one while the server can't be reached.
#[tauri::command]
pub async fn read_blocked<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, before: Option<Value>) -> Result<Value, String> {
    let shared = shared.inner().clone();
    let person = shared.storage.pane_person(parse_pane(&pane)?).ok_or("nobody is in that pane")?;
    let child = shared.storage.person(person)?;
    let family_id = child.family_id.filter(|_| child.is_child).ok_or("only a child has history")?;
    let was_here = before.as_ref().is_some_and(|key| key["here"] == true);
    if !was_here && shared.families.keeps_history.load(Ordering::SeqCst) {
        let asked = async {
            if before.is_none() {
                send_history(&app, &shared).await;
            }
            let (token, server) = (shared.families.token(&app).map_err(Failure::Offline)?, server().map_err(Failure::Offline)?);
            server.read_blocked(&token, membership(&shared).map_err(Failure::Offline)?.family, family_id, before.as_ref()).await
        };
        match tokio::time::timeout(READ_WAIT, asked).await {
            Ok(Ok(read)) => return Ok(read),
            Ok(Err(e @ Failure::Refused { .. })) => return Err(e.message()),
            _ => {}
        }
    }
    if before.is_some() && !was_here {
        return Err(Failure::Offline(String::new()).message());
    }
    let key = before.as_ref().and_then(|key| Some((key["blockedMs"].as_i64()?, key["blockedId"].as_i64()?)));
    let blocked = lock(&shared.storage.store).blocked(person, key, READ_VISITS).map_err(|e| e.to_string())?;
    let before = blocked.last().filter(|_| blocked.len() == READ_VISITS).map(|b| json!({ "here": true, "blockedMs": b.at_ms, "blockedId": b.id }));
    let one = |b: &KeptBlocked| json!({
        "blockedMs": b.at_ms, "deviceId": 0, "blockedId": b.id, "site": b.page.site, "url": b.page.url, "reason": b.reason, "times": b.times, "activity": b.activity,
    });
    Ok(json!({ "blocked": blocked.iter().map(one).collect::<Value>(), "before": before }))
}

/// The history of the child in a pane, for that child: from every computer, or
/// from this one while the server can't be reached. `before` is the last
/// answer's, for the visits that follow it. Nobody else's can be asked for.
#[tauri::command]
pub async fn read_history<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, before: Option<Value>) -> Result<Value, String> {
    let shared = shared.inner().clone();
    let person = shared.storage.pane_person(parse_pane(&pane)?).ok_or("nobody is in that pane")?;
    let child = shared.storage.person(person)?;
    let family_id = child.family_id.filter(|_| child.is_child).ok_or("only a child has history")?;
    let zones = shared.storage.time.zones().ok_or("this computer is not in a family")?;
    let now_ms = shared.storage.time.now().moment_ms;
    let time_zones: Value = lock(&shared.storage.store).time_zones().map_err(|e| e.to_string())?.into_iter().map(|(from, name)| json!({ "fromMs": from, "name": name })).collect();
    let answer = |mut answer: Value, here: bool| {
        answer["timeZones"] = time_zones.clone();
        answer["here"] = here.into();
        answer
    };
    if before.is_none() {
        crate::history::keep(&shared);
    }
    let was_here = before.as_ref().is_some_and(|key| key["here"] == true);
    if !was_here && shared.families.keeps_history.load(Ordering::SeqCst) {
        let today = zones.day(now_ms);
        let dates = before.is_none().then(|| (date(today - READ_DAYS + 1), date(today)));
        let reading = Reading { person: family_id, before: before.clone(), dates };
        let asked = async {
            // What it has just seen too.
            if before.is_none() {
                send_history(&app, &shared).await;
            }
            let (token, server) = (shared.families.token(&app).map_err(Failure::Offline)?, server().map_err(Failure::Offline)?);
            server.read_visits(&token, membership(&shared).map_err(Failure::Offline)?.family, &reading).await
        };
        match tokio::time::timeout(READ_WAIT, asked).await {
            Ok(Ok(read)) => return Ok(answer(read, false)),
            Ok(Err(e @ Failure::Refused { .. })) => return Err(e.message()),
            _ => {}
        }
    }
    // The rest of what the server began with can't be told from here.
    if before.is_some() && !was_here {
        return Err(Failure::Offline(String::new()).message());
    }
    let store = lock(&shared.storage.store);
    let key = before.as_ref().and_then(|key| Some((key["startedMs"].as_i64()?, key["visitId"].as_i64()?)));
    let visits = store.visits(person, key, READ_VISITS).map_err(|e| e.to_string())?;
    let since = match key {
        Some(_) => None,
        None => {
            let first = zones.day(now_ms) - READ_DAYS + 1;
            let mut visits = store.visits_since(person, now_ms - (READ_DAYS + 1) * 86_400_000).map_err(|e| e.to_string())?;
            visits.retain(|v| zones.day(v.started_ms) >= first);
            Some(visits)
        }
    };
    Ok(answer(from_here(&visits, since.as_deref()), true))
}

/// A day since 1970-01-01, as the server writes dates.
fn date(day: i64) -> String {
    (chrono::NaiveDate::default() + chrono::Duration::days(day)).format("%Y-%m-%d").to_string()
}

/// This computer's visits in the server's words: a page of them, and the time
/// on each site over `since`, most first.
fn from_here(visits: &[KeptVisit], since: Option<&[KeptVisit]>) -> Value {
    let time = since.map(|since| {
        let mut sites: Vec<(i64, &str, i64, i64)> = vec![];
        for v in since {
            match sites.iter_mut().find(|(id, ..)| *id == v.site_id) {
                Some((_, _, ms, count)) => (*ms, *count) = (*ms + v.active_ms, *count + 1),
                None => sites.push((v.site_id, &v.site, v.active_ms, 1)),
            }
        }
        sites.sort_by_key(|(id, _, ms, _)| (-ms, *id));
        let sites: Value = sites.into_iter().map(|(id, domain, ms, visits)| json!({ "id": id, "domain": domain, "activeMs": ms, "visits": visits })).collect();
        json!({ "totalMs": since.iter().map(|v| v.unshared_ms).sum::<i64>(), "sites": sites })
    });
    let before = visits.last().filter(|_| visits.len() == READ_VISITS).map(|v| json!({ "here": true, "startedMs": v.started_ms, "visitId": v.id }));
    let one = |v: &KeptVisit| json!({
        "startedMs": v.started_ms, "deviceId": 0, "visitId": v.id, "lastMs": v.last_ms, "activeMs": v.active_ms,
        "site": { "id": v.site_id, "domain": v.site }, "url": v.url, "title": v.title,
    });
    json!({ "time": time, "visits": visits.iter().map(one).collect::<Value>(), "before": before })
}

/// Hears the family's news before someone signs in, unless that takes long:
/// then what is here decides, and the next sync goes on trying.
pub async fn check<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    if shared.storage.joined() && tokio::time::timeout(CHECK_WAIT, sync(app, shared)).await.is_err() {
        shared.families.changed();
    }
}

/// Asks for the family's news soon, for a screen that goes on meanwhile.
#[tauri::command]
pub fn check_family(shared: State<'_, Arc<Shared>>) {
    shared.families.changed();
}

fn membership(shared: &Shared) -> Result<bounce_store::Membership, String> {
    lock(&shared.storage.store).membership().map_err(|e| e.to_string())?.ok_or_else(|| "this computer is not in a family".into())
}

/// Asks the family's admins to add someone.
#[tauri::command]
pub async fn request_person<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, name: String, email: Option<String>) -> Result<(), String> {
    let family = membership(&shared)?.family;
    server()?.request(&shared.families.token(&app)?, family, &name, email.as_deref()).await.map_err(|e| e.message())
}

/// Shows a QR code that opens an adult's profile in a pane once their phone says so.
#[tauri::command]
pub async fn ask_to_open<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, person: i64) -> Result<(), String> {
    let shared = shared.inner().clone();
    let (pane, family) = (parse_pane(&pane)?, membership(&shared)?.family);
    let theirs = shared.storage.person(person)?.family_id.ok_or("that profile is not the family's")?;
    let attempt = shared.families.opening[pane.index()].fetch_add(1, Ordering::SeqCst) + 1;
    let show = |url: Option<String>, error: Option<String>| {
        lock(&shared.families.openings)[pane.index()] = Some(Opening { person, url, error });
        notify_toolbar(&app, &shared);
    };
    show(None, None);
    let asked = async {
        let (token, server) = (shared.families.token(&app).map_err(Failure::Offline)?, server().map_err(Failure::Offline)?);
        let (code, url) = server.open(&token, family, theirs).await?;
        Ok::<_, Failure>((token, server, code, url))
    }
    .await;
    if shared.families.opening[pane.index()].load(Ordering::SeqCst) != attempt {
        return Ok(());
    }
    match asked {
        Ok((token, server, code, url)) => {
            show(Some(url), None);
            tauri::async_runtime::spawn(await_opening(app, shared.clone(), pane, attempt, (server, token, family), theirs, code));
        }
        Err(e) => show(None, Some(e.message())),
    }
    Ok(())
}

async fn await_opening<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>, pane: Pane, attempt: u64, (server, token, family): (&'static Server, Token, i64), theirs: i64, code: String) {
    let live = || shared.families.opening[pane.index()].load(Ordering::SeqCst) == attempt;
    let end = |error: Option<String>| {
        let mut openings = lock(&shared.families.openings);
        openings[pane.index()] = error.and_then(|error| openings[pane.index()].take().map(|o| Opening { url: None, error: Some(error), ..o }));
    };
    loop {
        tokio::time::sleep(ASK_EVERY).await;
        if !live() {
            return;
        }
        let opened = server.opened(&token, family, &code).await;
        if !live() {
            return;
        }
        match opened {
            Ok(None) | Err(Failure::Offline(_)) => continue,
            Ok(Some(id)) if id == theirs => {
                check(&app, &shared).await;
                if !live() {
                    return;
                }
                let here = shared.storage.by_family_id(id);
                let switched = here.ok_or_else(|| "that profile is gone".to_string()).and_then(|here| crate::switch_pane(&app, &shared, pane, Some(here)));
                end(switched.err());
            }
            Ok(Some(_)) => end(Some("That was another profile. Try again.".into())),
            Err(e) => end(Some(e.message())),
        }
        return notify_toolbar(&app, &shared);
    }
}

#[tauri::command]
pub fn cancel_opening<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    stop_opening(&shared, pane);
    notify_toolbar(&app, &shared);
    Ok(())
}

/// A pane no longer asks for a profile, so an answer on its way opens nothing.
pub fn stop_opening(shared: &Shared, pane: Pane) {
    shared.families.opening[pane.index()].fetch_add(1, Ordering::SeqCst);
    lock(&shared.families.openings)[pane.index()] = None;
}

/// Opens the profile of the child whose card a camera saw. The computer knows
/// the cards, so this needs no internet.
#[tauri::command]
pub async fn show_card<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, text: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let code = text.strip_prefix(CARD).and_then(server::decode).ok_or("That’s not a Bounce House card.")?;
    check(&app, &shared).await;
    let child = shared.storage.by_card(&code).ok_or("That card doesn’t work here. It may be an old one.")?;
    let result = crate::switch_pane(&app, &shared, pane, Some(child));
    notify_toolbar(&app, &shared);
    result
}

/// Whether a person's profile is locked: one that does not open with a press.
pub fn locked(shared: &Shared, person: i64) -> bool {
    shared.storage.people().iter().any(|p| p.id == person && p.opens != storage::Opens::Click)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(name: &str, avatar: &str) -> Made {
        Made { name: name.into(), avatar: avatar.into(), color: "#010203".into() }
    }

    fn chosen(you: Option<Made>, children: Vec<Made>, keep: Vec<(i64, Whose)>) -> Chosen {
        Chosen { you, children, changed: vec![], invitations: vec![], keep }
    }

    fn keys() -> HashMap<i64, [u8; 16]> {
        [(5, [5; 16]), (6, [6; 16])].into()
    }

    fn known(id: i64) -> Person {
        Person { id, name: "A".into(), avatar: "🦊".into(), color: "#000000".into(), is_child: id != 1 }
    }

    fn person(id: i64, key: &str) -> FamilyPerson {
        FamilyPerson { id, player_key: server::decode(key).unwrap(), is_child: true, mode: Some(bounce_rules::Mode::Adventure), kid_safe: true, name: "A".into(), card_code: None, avatar: "🦊".into(), color: 0, last_changed_ms: 0 }
    }

    #[test]
    fn only_an_adult_new_to_the_family_is_made() {
        let Setup { choices, .. } = choose(None, &[], "08".into(), &keys(), chosen(Some(made(" Dana ", "🐸")), vec![made("Mia", "🦄")], vec![])).unwrap();
        let you = choices.you.unwrap();
        assert_eq!((you.name.as_str(), you.avatar.as_str(), you.color), ("Dana", "🐸", 0x010203));
        assert_ne!(choices.children[0].player_key, you.player_key);
        assert!(choose(None, &[], "08".into(), &keys(), chosen(None, vec![], vec![])).is_err());
        let Setup { choices, .. } = choose(Some(1), &[known(1), known(2)], "08".into(), &keys(), chosen(Some(made("Dana", "🐸")), vec![], vec![])).unwrap();
        assert!(choices.you.is_none());
        assert_eq!(choices.known, [1, 2]);
    }

    #[test]
    fn a_person_given_to_someone_new_stays_the_same_player() {
        let keep = vec![(5, Whose::You), (6, Whose::New(1))];
        let Setup { choices, .. } = choose(None, &[], "08".into(), &keys(), chosen(Some(made("Dana", "🐸")), vec![made("Leo", "🦊"), made("Mia", "🦄")], keep)).unwrap();
        assert_eq!(choices.you.unwrap().player_key, server::encode(&[5; 16]));
        assert_eq!(choices.children[1].player_key, server::encode(&[6; 16]));
        assert!(![5, 6].map(|n| server::encode(&[n; 16])).contains(&choices.children[0].player_key));
    }

    #[test]
    fn the_toolbars_choices_are_read() {
        let chosen: Chosen = serde_json::from_str(r##"{"you":null,"children":[],"changed":[{"id":2,"name":"Mimi","avatar":"🐳","color":"#0000ff"}],"invitations":[{"name":"Alex","email":"a@b.test","makesAdmin":true}],"keep":[[1,{"known":2}]]}"##).unwrap();
        let Setup { choices, keep, .. } = choose(Some(1), &[known(1), known(2)], "08".into(), &keys(), chosen).unwrap();
        assert_eq!(choices.changed, [Changed { id: 2, name: "Mimi".into(), avatar: "🐳".into(), color: 255 }]);
        // As the server reads them.
        let sent = serde_json::to_value(&choices).unwrap();
        assert_eq!(sent["changed"], serde_json::json!([{ "id": 2, "name": "Mimi", "avatar": "🐳", "color": 255 }]));
        assert_eq!(sent["invitations"], serde_json::json!([{ "name": "Alex", "email": "a@b.test", "makesAdmin": true }]));
        assert_eq!(keep, [(1, Whose::Known(2))]);
    }

    #[test]
    fn choices_outlive_the_app_and_find_their_people_in_the_answer() {
        let keep = vec![(5, Whose::New(1)), (6, Whose::Known(2)), (7, Whose::You)];
        let setup = choose(Some(1), &[known(1), known(2)], "08".into(), &keys(), chosen(None, vec![made("Mia", "🦊"), made("Mia", "🦊")], keep)).unwrap();
        let again: Setup = serde_json::from_str(&serde_json::to_string(&setup).unwrap()).unwrap();
        // Two children of one name are told apart by their keys, whatever the order.
        let keys = [&again.choices.children[1].player_key, &again.choices.children[0].player_key];
        let finished = |people| server::Finished { membership: bounce_store::Membership { family: 3, device: 4 }, you: 1, people, not_invited: vec![], zones: vec![], heard: crate::time::Heard { server_ms: 0, asked_ms: 0, answered_ms: 0 } };
        let answer = finished(vec![person(8, keys[0]), person(9, keys[1])]);
        assert_eq!(joined(&again, answer).unwrap().keep, [(5, 8), (6, 2), (7, 1)]);
        assert!(joined(&again, finished(vec![])).is_err());
    }

    #[test]
    fn the_toolbar_hears_the_step_and_what_it_holds() {
        let families = Families::default();
        assert_eq!(serde_json::to_value(families.summary(true)).unwrap(), serde_json::json!({ "joined": true, "step": "none" }));
        *lock(&families.step) = failed(&Failure::Refused { code: "wrong".into(), message: "No.".into() });
        assert_eq!(serde_json::to_value(families.summary(false)).unwrap(), serde_json::json!({ "joined": false, "step": "failed", "why": "wrong", "message": "No." }));
        assert!(families.covers());
        // A failure of this computer's own is never taken for the internet's, or shown in its own words.
        let shown = |step: Step| serde_json::to_value(step).unwrap();
        let local = Failure::Local("the keychain: locked".into());
        assert_eq!(shown(failed(&local)), serde_json::json!({ "step": "failed", "why": "refused", "message": "Something went wrong on this computer. Try again." }));
        assert!(shown(unfinished(&local))["message"].as_str().unwrap().ends_with("remove it there first."));
        let whose: Vec<(i64, Whose)> = serde_json::from_str(r#"[[1,"you"],[2,{"known":4}],[3,{"new":0}]]"#).unwrap();
        assert_eq!(whose, [(1, Whose::You), (2, Whose::Known(4)), (3, Whose::New(0))]);
    }

    #[test]
    fn this_computers_history_reads_as_the_servers() {
        let visit = |id: i64, site_id: i64, active_ms: i64, unshared_ms: i64| KeptVisit {
            id, started_ms: id, last_ms: id + active_ms, active_ms, unshared_ms, site_id, site: format!("s{site_id}.com"), url: None, title: None,
        };
        let visits = [visit(3, 1, 10, 10), visit(2, 2, 50, 0), visit(1, 1, 20, 20)];
        let read = from_here(&visits, Some(&visits));
        assert_eq!(read["time"], json!({ "totalMs": 30, "sites": [{ "id": 2, "domain": "s2.com", "activeMs": 50, "visits": 1 }, { "id": 1, "domain": "s1.com", "activeMs": 30, "visits": 2 }] }));
        assert_eq!((read["visits"][0]["visitId"].as_i64(), &read["before"]), (Some(3), &Value::Null));
        let full: Vec<_> = (0..READ_VISITS as i64).rev().map(|id| visit(id, 1, 1, 1)).collect();
        assert_eq!(from_here(&full, None), json!({ "time": null, "visits": from_here(&full, None)["visits"], "before": { "here": true, "startedMs": 0, "visitId": 0 } }));
        assert_eq!(date(20_818), "2026-12-31");
    }
}
