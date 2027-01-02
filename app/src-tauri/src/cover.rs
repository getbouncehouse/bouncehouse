//! Stops a child whose time is up: covers their pane with a page of the app's
//! own, over the page there, which stays as it was, silent and without input,
//! and uncovers it when there is time again. Warns them shortly before.
//! Contract: docs/specs/family-data.md -> "When time runs out".

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, TryLockError};
use std::time::{Duration, Instant};

use bounce_core::{Layout, Pane, Rect};
use bounce_history::{Toward, Zones};
use bounce_input::Changed;
use bounce_limits::{Kind, Limits, Reason, Stop, Used, Warnings};
use bounce_rules::{Mode, Rules};
use serde::Serialize;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, State, Url, Webview};

use crate::problems::{lock, log, read};
use crate::{START_PAGE, Shared, WINDOW, family, native, own_pages};

/// How long a warning stays over a page.
const WARN_FOR: Duration = Duration::from_secs(10);
/// The size of a warning, in logical pixels: what `app/src/warning.css` lays out.
const WARNING_SIZE: (f64, f64) = (380.0, 52.0);

#[derive(Default)]
pub struct Covers {
    panes: Mutex<[InPane; Pane::COUNT]>,
    /// Set for the rest of the run once nothing counts time any more.
    stopped: AtomicBool,
    /// Whether the store's last answer was an error, which is logged once.
    failing: AtomicBool,
}

#[derive(Default)]
struct InPane {
    cover: Option<Cover>,
    warnings: Warnings,
    /// When the warning over the page opened.
    warned: Option<Instant>,
}

struct Cover {
    person: i64,
    told: Told,
    /// The child asked, and no sync has said so yet.
    asked: bool,
}

/// What a cover tells the child.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Told {
    what: What,
    /// When there is more. None: not within a week.
    more: Option<More>,
    /// The child's last ask of the day.
    asked: Option<Asked>,
    /// Whether the start page has something that may still open.
    elsewhere: bool,
}

/// What ran out.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "name")]
enum What {
    Bedtime,
    Day,
    Candy,
    /// By its name.
    Activity(String),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct More {
    at_ms: i64,
    /// Where the family is then.
    zone: &'static str,
    /// Days from today.
    days: i64,
    /// Whether that is as the day begins.
    is_midnight: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Asked {
    /// None: no adult has answered.
    is_allowed: Option<bool>,
    message: Option<String>,
    said_by: Option<String>,
}

/// What stops the child in a pane next, and what a cover would say.
struct Next {
    person: i64,
    stop: Stop,
    told: Told,
}

fn cover_label(pane: Pane) -> String {
    format!("cover-{pane}")
}

fn warning_label(pane: Pane) -> String {
    format!("warning-{pane}")
}

/// The pane a cover is over.
fn pane_of<R: Runtime>(webview: &Webview<R>) -> Result<Pane, String> {
    webview.label().strip_prefix("cover-").and_then(Pane::from_name).ok_or_else(|| "only a cover asks that".into())
}

impl Covers {
    pub fn is_on(&self, pane: Pane) -> bool {
        lock(&self.panes)[pane.index()].cover.is_some()
    }

    /// Whether a child is at a cover here, waiting for an adult's answer.
    pub fn is_waiting(&self) -> bool {
        lock(&self.panes).iter().filter_map(|pane| pane.cover.as_ref()).any(|cover| cover.asked || cover.told.asked.as_ref().is_some_and(|ask| ask.is_allowed.is_none()))
    }
}

/// What a pane's pointer is over: its cover, or its page.
pub fn top<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane) -> Option<Webview<R>> {
    if shared.covers.is_on(pane) { app.get_webview(&cover_label(pane)) } else { app.get_webview(pane.label()) }
}

/// Where everything over the panes goes.
pub fn places(layout: &Layout) -> impl Iterator<Item = (String, Rect)> {
    Pane::ALL.map(|pane| [(cover_label(pane), layout.pane(pane)), (warning_label(pane), warning_rect(layout.pane(pane)))]).into_iter().flatten()
}

/// At the top of its pane, in the middle.
fn warning_rect(pane: Rect) -> Rect {
    let (width, height) = (WARNING_SIZE.0.min(pane.width), WARNING_SIZE.1.min(pane.height));
    Rect { x: pane.x + ((pane.width - width) / 2.0).round(), y: pane.y, width, height }
}

/// What the store and the rules say of the child in a pane. None: nobody is
/// limited there, or nothing stops them for a week.
fn next(shared: &Shared, zones: &Zones, now_ms: i64, pane: Pane) -> Result<Option<Next>, String> {
    let Some((person, page)) = crate::history::in_pane(shared, pane) else { return Ok(None) };
    let on = page.map(|(_, on)| on);
    // The recorder before the store, as everywhere.
    let (limits, used, asked) = {
        let recorder = shared.history.recorder();
        let store = lock(&shared.storage.store);
        let read = || Ok((store.limits(person)?, store.used(person, zones, now_ms, recorder.not_kept(person))?, store.time_ask(person, zones, now_ms)?));
        read().map_err(|e: bounce_store::Error| e.to_string())?
    };
    // Also when nothing stops them, or something else does first: a limit
    // removed and set again warns again.
    lock(&shared.covers.panes)[pane.index()].warnings.forget_far(person, &limits, zones, now_ms, &used);
    let Some(stop) = limits.stop(zones, now_ms, &used, on) else { return Ok(None) };
    let directory = read(&shared.storage.directory);
    let (Some((mode, rules)), Some(wishes)) = (directory.rules(pane), directory.wishes(pane)) else { return Ok(None) };
    let named = |id: i64| rules.activities.iter().find(|activity| activity.id == id).map(|activity| activity.name.clone());
    let what = match stop.reason {
        Reason::Bedtime => What::Bedtime,
        Reason::Used(Kind::Day) => What::Day,
        Reason::Used(Kind::Candy) => What::Candy,
        Reason::Used(Kind::Activity(id)) => What::Activity(named(id).unwrap_or_default()),
    };
    let more = limits.more_at(zones, now_ms, &used, on).map(|at_ms| More {
        at_ms,
        zone: zones.name(at_ms),
        days: zones.day(at_ms) - zones.day(now_ms),
        is_midnight: zones.day(at_ms - 1) != zones.day(at_ms),
    });
    // A yes that has ended is over: the child may ask again.
    let asked = asked.filter(|ask| ask.is_allowed != Some(true)).map(|ask| Asked { is_allowed: ask.is_allowed, message: ask.message, said_by: ask.said_by });
    let starred = wishes.favorites.iter().filter(|_| *mode == Mode::Adventure).filter_map(|favorite| favorite.page.url.as_deref());
    let elsewhere = may_open(rules, starred, &limits, zones, now_ms, &used);
    Ok(Some(Next { person, stop, told: Told { what, more, asked, elsewhere } }))
}

/// Whether something the start page shows may open now.
fn may_open<'a>(rules: &Rules, starred: impl Iterator<Item = &'a str>, limits: &Limits, zones: &Zones, now_ms: i64, used: &Used) -> bool {
    let plays = |on: Option<Toward>| limits.stop(zones, now_ms, used, on).is_none_or(|stop| stop.at_ms > now_ms);
    let at = |current: Option<i64>, url: &str| Url::parse(url).ok().map(|url| rules.toward(rules.activity_at(current, &url), &url));
    // The start page itself stops only for what stops everything.
    plays(None) && rules.activities.iter().filter_map(|activity| at(Some(activity.id), &activity.start_url)).chain(starred.filter_map(|url| at(None, url))).any(|on| plays(Some(on)))
}

/// Covers, uncovers and warns in each pane as its child's time now says.
/// Waits for nobody: while a pane is being replaced, the next call does it.
pub fn check<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    let _one_at_a_time = match shared.storage.switching.try_lock() {
        Ok(held) => held,
        Err(TryLockError::Poisoned(held)) => held.into_inner(),
        Err(TryLockError::WouldBlock) => return,
    };
    let Some(zones) = shared.storage.time.zones() else { return };
    if shared.covers.stopped.load(Ordering::SeqCst) {
        return;
    }
    let now_ms = shared.storage.time.now().moment_ms;
    for pane in Pane::ALL {
        let Some(page) = app.get_webview(pane.label()) else { continue };
        let next = match next(shared, &zones, now_ms, pane) {
            Ok(next) => next,
            // Each pane stays as it is.
            Err(e) => {
                if !shared.covers.failing.swap(true, Ordering::SeqCst) {
                    log(&format!("limits: what is left was not read: {e}"));
                }
                return;
            }
        };
        match next {
            Some(Next { person, stop, told }) if stop.at_ms <= now_ms => cover(app, shared, pane, &page, person, told),
            next => {
                uncover(app, shared, pane);
                let minutes = next.as_ref().and_then(|next| lock(&shared.covers.panes)[pane.index()].warnings.due(next.person, next.stop, now_ms));
                if let (Some(Next { told, .. }), Some(minutes)) = (next, minutes) {
                    warn(app, shared, pane, &told.what, minutes);
                }
            }
        }
        if lock(&shared.covers.panes)[pane.index()].warned.take_if(|at| at.elapsed() >= WARN_FOR).is_some() {
            close(app, &warning_label(pane));
        }
    }
    shared.covers.failing.store(false, Ordering::SeqCst);
}

/// Checks at once, as what a pane shows or what an adult said has changed. Not
/// on this thread, which may be the main one.
pub fn soon<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    let (app, shared) = (app.clone(), shared.clone());
    tauri::async_runtime::spawn_blocking(move || check(&app, &shared));
}

/// Nothing counts time any more, so nothing stops a child either.
pub fn stop<R: Runtime>(app: &AppHandle<R>, shared: &Shared) {
    let _one_at_a_time = lock(&shared.storage.switching);
    shared.covers.stopped.store(true, Ordering::SeqCst);
    Pane::ALL.into_iter().for_each(|pane| uncover(app, shared, pane));
}

fn close<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(webview) = app.get_webview(label)
        && let Err(e) = webview.close()
    {
        log(&format!("limits: {label} did not close: {e}"));
    }
}

/// Opens one of the app's own pages over a pane: the webview added last is on top.
fn open<R: Runtime>(app: &AppHandle<R>, shared: &Shared, label: &str, page: &str, focused: bool) -> Result<(), String> {
    let window = app.get_window(WINDOW).ok_or("the window is not open")?;
    let layout = crate::layout(&window, shared).map_err(|e| e.to_string())?;
    let (_, rect) = places(&layout).find(|(one, _)| one == label).ok_or("no such place")?;
    // The page's own background, so it does not flash another before it draws.
    let background = match window.theme() {
        Ok(tauri::Theme::Dark) => tauri::window::Color(0x12, 0x12, 0x12, 0xff),
        _ => tauri::window::Color(0xff, 0xff, 0xff, 0xff),
    };
    let builder = crate::webview_builder(shared, label, page).background_color(background).focused(focused);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.initialization_script(crate::POINTER_SHIM);
    window.add_child(builder, LogicalPosition::new(rect.x, rect.y), LogicalSize::new(rect.width, rect.height)).map(drop).map_err(|e| e.to_string())
}

/// Covers a pane, or tells the child there what has changed.
fn cover<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane, page: &Webview<R>, person: i64, told: Told) {
    let label = cover_label(pane);
    let (is_new, changed) = {
        let cover = &mut lock(&shared.covers.panes)[pane.index()].cover;
        let (is_new, changed) = (cover.is_none(), cover.as_ref().is_some_and(|cover| cover.told != told));
        let asked = !changed && cover.as_ref().is_some_and(|cover| cover.asked);
        *cover = Some(Cover { person, told, asked });
        (is_new, changed)
    };
    if is_new {
        // From here neither the recorder nor an app's title counts time there.
        crate::history::look(shared, pane);
        shared.titles.pause(pane, true);
        let changed = lock(&shared.router).set_resting(pane, true);
        // The page sees every button let go, and its pointer let go and gone.
        rest(app, shared, pane, page, changed);
        native::silence(page, true);
        close_warning(app, shared, pane);
        // It would end up under the cover.
        crate::close_panel(app, shared, false);
    }
    if let Some(cover) = app.get_webview(&label) {
        if changed {
            let _ = cover.eval("window.__bouncehouseRefresh?.()");
        }
        return;
    }
    let focused = native::has_keyboard(page);
    if let Err(e) = open(app, shared, &label, "cover.html", focused) {
        // The page stays hidden, and the next check tries again.
        log(&format!("limits: the {pane} pane's cover did not open: {e}"));
    }
    let _ = page.hide();
    native::freeze(page);
}

/// The last thing a page is sent before it is covered.
fn rest<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane, page: &Webview<R>, changed: Changed) {
    let mut pointers = lock(&shared.pointers);
    let (pointer, shown) = &mut pointers[pane.index()];
    let released = pointer.step(None, [0.0; 2], shared.started.elapsed());
    if !released.is_empty() {
        native::point(page, released);
    }
    if std::mem::take(shown) {
        native::draw_pointer(page, None);
    }
    drop(pointers);
    if changed.any() {
        crate::push_snapshot(app, shared, pane);
    }
}

/// Gives a pane its page back, as it was.
fn uncover<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane) {
    if lock(&shared.covers.panes)[pane.index()].cover.take().is_none() {
        return;
    }
    shared.titles.pause(pane, false);
    let label = cover_label(pane);
    let focused = app.get_webview(&label).is_some_and(|cover| native::has_keyboard(&cover));
    if let Some(page) = app.get_webview(pane.label()) {
        native::silence(&page, false);
        let _ = page.show();
        if focused {
            let _ = page.set_focus();
        }
    }
    close(app, &label);
    lock(&shared.pointers)[pane.index()].1 = false;
    let changed = lock(&shared.router).set_resting(pane, false);
    crate::push_snapshots(app, shared, changed);
    crate::history::look(shared, pane);
}

/// A pane's webview closed: nothing is over it any more.
pub fn gone<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane) {
    let was = std::mem::take(&mut lock(&shared.covers.panes)[pane.index()]);
    if was.cover.is_some() {
        close(app, &cover_label(pane));
        shared.titles.pause(pane, false);
        lock(&shared.router).set_resting(pane, false);
    }
    if was.warned.is_some() {
        close(app, &warning_label(pane));
    }
}

fn close_warning<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane) {
    if lock(&shared.covers.panes)[pane.index()].warned.take().is_some() {
        close(app, &warning_label(pane));
    }
}

/// Says over a page how long is left, in a webview that takes no keys.
fn warn<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane, what: &What, minutes: i64) {
    close_warning(app, shared, pane);
    let Some(mut page) = own_pages(app).and_then(|own| own.join("warning.html").ok()) else { return };
    let (kind, name) = match what {
        What::Bedtime => ("bedtime", ""),
        What::Day => ("day", ""),
        What::Candy => ("candy", ""),
        What::Activity(name) => ("activity", name.as_str()),
    };
    page.query_pairs_mut().append_pair("kind", kind).append_pair("name", name).append_pair("minutes", &minutes.to_string());
    let page = format!("warning.html?{}", page.query().unwrap_or_default());
    match open(app, shared, &warning_label(pane), &page, false) {
        Ok(()) => lock(&shared.covers.panes)[pane.index()].warned = Some(Instant::now()),
        Err(e) => log(&format!("limits: the {pane} pane's warning did not open: {e}")),
    }
}

/// Hides what is over the panes, and the pages not covered, while the
/// toolbar's page has the whole window, and shows them again.
pub fn hide_panes<R: Runtime>(app: &AppHandle<R>, shared: &Shared, hide: bool) {
    for webview in Pane::ALL.into_iter().filter_map(|pane| top(app, shared, pane)) {
        let _ = if hide { webview.hide() } else { webview.show() };
    }
}

/// What a cover says.
#[tauri::command]
pub fn cover_page<R: Runtime>(webview: Webview<R>, shared: State<'_, Arc<Shared>>) -> Option<impl Serialize + use<R>> {
    let pane = pane_of(&webview).ok()?;
    lock(&shared.covers.panes)[pane.index()].cover.as_ref().map(|cover| cover.told.clone())
}

/// Asks the family's adults for more time, for the child under a cover.
#[tauri::command]
pub async fn cover_ask<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, webview: Webview<R>) -> Result<(), String> {
    let pane = pane_of(&webview)?;
    let person = lock(&shared.covers.panes)[pane.index()].cover.as_ref().map(|cover| cover.person).ok_or("there is time again")?;
    family::ask_for_time(&app, &shared, person).await?;
    if let Some(cover) = lock(&shared.covers.panes)[pane.index()].cover.as_mut().filter(|cover| cover.person == person) {
        cover.asked = true;
    }
    // Hears of it at once, and then asks for the answer.
    shared.families.changed();
    Ok(())
}

/// Leaves the page under a cover for the pane's start page, as the child asks.
#[tauri::command]
pub async fn cover_start<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<(), String> {
    let pane = pane_of(&webview)?;
    let start = own_pages(&app).and_then(|own| own.join(START_PAGE).ok()).ok_or("the app has no start page")?;
    app.get_webview(pane.label()).ok_or("pane is not open")?.navigate(start).map_err(|e| e.to_string())
}

/// Ends what is under a cover, and asks who is playing there.
#[tauri::command]
pub async fn cover_leave<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, webview: Webview<R>) -> Result<(), String> {
    crate::leave(&app, &shared, pane_of(&webview)?)
}

#[cfg(test)]
mod tests {
    use bounce_limits::{Limit, Night};
    use bounce_rules::{Activity, Place};

    use super::*;

    /// Noon on a Monday in UTC.
    const NOON: i64 = 1_799_064_000_000;

    #[test]
    fn the_start_page_is_offered_only_for_what_may_open_there() {
        let zones = Zones::new([(0, "UTC")]).unwrap();
        let activity = |id, host: &str, is_candy| Activity { id, name: host.into(), start_url: format!("https://{host}/"), places: vec![Place::parse(host).unwrap()], is_candy, is_own: false };
        let both = Rules { activities: vec![activity(1, "games.example", true), activity(2, "math.example", false)], blocks: vec![] };
        let limit = |kind| Limit { kind, school_ms: Some(60_000), weekend_ms: None, is_own: false };
        let candy = Limits { limits: vec![limit(Kind::Candy)], ..Limits::default() };
        let used = Used { day_ms: 60_000, candy_ms: 60_000, ..Used::default() };
        let may = |rules: &Rules, starred: &[&str], limits: &Limits| may_open(rules, starred.iter().copied(), limits, &zones, NOON, &used);
        assert!(may(&both, &[], &candy));
        let games = Rules { activities: both.activities[..1].to_vec(), blocks: vec![] };
        // A favorite in no activity is candy.
        assert!(!may(&games, &["https://a.example/"], &candy));
        // One activity's time leaves the others, and every favorite.
        let game = Limits { limits: vec![Limit { school_ms: Some(0), ..limit(Kind::Activity(1)) }], ..Limits::default() };
        assert_eq!((may(&both, &[], &game), may(&games, &[], &game), may(&games, &["https://a.example/"], &game)), (true, false, true));
        // Nothing opens once the day's time is used up, or at bedtime.
        let day = Limits { limits: vec![limit(Kind::Day)], ..Limits::default() };
        let night = Some(Night { from: 0, until: 60 });
        let bedtime = Limits { bedtimes: vec![bounce_limits::Bedtime { school: night, weekend: night, is_own: false }], ..Limits::default() };
        assert_eq!((may(&both, &[], &day), may(&both, &[], &bedtime)), (false, false));
    }

    #[test]
    fn a_warning_stays_inside_its_pane() {
        let pane = Rect { x: 500.0, y: 80.0, width: 640.0, height: 400.0 };
        assert_eq!(warning_rect(pane), Rect { x: 630.0, y: 80.0, width: 380.0, height: 52.0 });
        let small = Rect { width: 200.0, height: 30.0, ..pane };
        assert_eq!(warning_rect(small), small);
    }
}
