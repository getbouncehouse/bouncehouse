//! The Bounce House window: a trusted toolbar webview that fills it, drawing the
//! title bar and each pane's bar, and one to four pane webviews over it, each
//! on the browsing profile chosen for it, with gamepads routed between them. It starts whatever fails, with less:
//! docs/specs/startup.md.

mod alert;
mod blocked;
#[cfg(windows)]
mod controller_identity;
mod cover;
mod family;
mod gamepad;
mod history;
#[cfg(any(windows, target_os = "macos"))]
mod kidsafe;
mod native;
mod problems;
mod start;
mod storage;
mod time;
mod titles;
mod updates;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bounce_core::{Layout, Pane, Split};
use bounce_input::{Changed, PadId, PadSummary, Pointer, Route, Router};
use problems::{Code, Problem, forced, lock};
use serde::Serialize;
use tauri::webview::{PageLoadEvent, PermissionKind, PermissionResponse, Webview, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Runtime, State, Url, WebviewUrl, WindowEvent};

/// The document-start script every pane runs in every frame.
const GAMEPAD_SHIM: &str = include_str!("../shim/gamepad.js");
/// The document-start script that draws a pane's pointer, in its top frame,
/// where the app does not draw it itself.
#[cfg(not(target_os = "macos"))]
const POINTER_SHIM: &str = include_str!("../shim/pointer.js");
/// The page a pane opens on: shows what the pane's Gamepad API sees.
const START_PAGE: &str = "padtest.html";
const TOOLBAR: &str = "toolbar";
/// The panel that picks how the window is split, open only while it is used.
const SCREENS: &str = "screens";
/// A press on the panel's button while it is open takes the focus from the
/// panel, which closes it, and then asks to open it: not this soon.
const SCREENS_REOPEN: Duration = Duration::from_millis(250);
const WINDOW: &str = "main";
/// How long erasing one profile may take.
const ERASE_WAIT: Duration = Duration::from_secs(10);
/// How often an open panel is checked for the keyboard.
#[cfg(target_os = "macos")]
const PANEL_CHECK: Duration = Duration::from_millis(100);

/// State shared by the commands and the gamepad thread.
pub struct Shared {
    router: Mutex<Router>,
    identities: Mutex<Vec<(PadId, String)>>,
    appearances: Mutex<std::collections::BTreeMap<PadId, (String, String)>>,
    /// Each pane's pointer, while a pad there is being a mouse, and whether
    /// it is drawn.
    pointers: Mutex<[(Pointer, bool); Pane::COUNT]>,
    /// Where the window's size last put everything.
    layout: Mutex<Option<Layout>>,
    started: Instant,
    /// The address of each pane's page, as its webview last told it: read
    /// here without waiting for the main thread.
    urls: Mutex<[String; Pane::COUNT]>,
    split: Mutex<Split>,
    /// Where each pane was when a split with fewer closed it.
    was_at: Mutex<[Option<Url>; Pane::COUNT]>,
    /// Whether the panel that picks a split is open, and when it last closed.
    screens: Mutex<(bool, Option<Instant>)>,
    storage: storage::Storage,
    titles: titles::Titles,
    history: history::History,
    blocking: blocked::Blocking,
    covers: cover::Covers,
    updates: updates::Updates,
    families: family::Families,
    /// What isn't working this run: one per code and pane.
    problems: Mutex<Vec<Problem>>,
    /// Each pane open on a temporary profile in place of its own.
    temporary: Mutex<[bool; Pane::COUNT]>,
    /// Whether the toolbar shows what isn't working, over the panes' room.
    report_open: AtomicBool,
    /// Each open bar reports its height independently.
    grown: Mutex<[f64; Pane::COUNT]>,
    /// The proxies the panes' connections go through.
    #[cfg(any(windows, target_os = "macos"))]
    proxies: kidsafe::Proxies,
    /// The address each pane is opening, until a page there starts: WebView2
    /// gives the last page's as its own till then.
    #[cfg(windows)]
    opening: Mutex<[Option<Url>; Pane::COUNT]>,
}

impl Shared {
    fn new(storage: storage::Storage) -> Shared {
        Shared {
            router: Mutex::new(Router::new()),
            identities: Mutex::default(),
            appearances: Mutex::default(),
            pointers: Mutex::default(),
            layout: Mutex::new(None),
            started: Instant::now(),
            urls: Mutex::default(),
            split: Mutex::new(storage.split()),
            was_at: Mutex::default(),
            screens: Mutex::new((false, None)),
            storage,
            titles: titles::Titles::default(),
            history: history::History::default(),
            blocking: blocked::Blocking::default(),
            covers: cover::Covers::default(),
            updates: updates::Updates::default(),
            families: family::Families::default(),
            problems: Mutex::new(Vec::new()),
            temporary: Mutex::default(),
            report_open: AtomicBool::new(false),
            grown: Mutex::new([0.0; Pane::COUNT]),
            #[cfg(any(windows, target_os = "macos"))]
            proxies: Default::default(),
            #[cfg(windows)]
            opening: Mutex::default(),
        }
    }

    /// Records a problem in place of any earlier one with its code and pane.
    fn report(&self, problem: Problem) {
        let mut problems = lock(&self.problems);
        problems.retain(|p| (p.code, &p.pane) != (problem.code, &problem.pane));
        problems.push(problem);
    }

    /// A pane's webview closed: its page counts no more time, and the
    /// toolbar shows no address for it until another page loads there.
    fn page_gone<R: Runtime>(&self, app: &AppHandle<R>, pane: Pane) {
        cover::gone(app, self, pane);
        self.titles.page_left(&self.storage, pane);
        lock(&self.urls)[pane.index()].clear();
        blocked::left(self, pane);
        history::look(self, pane);
    }

    /// A pane's webview says its address is `url`, with or without a new
    /// document. True if that is news.
    fn page_at(&self, pane: Pane, url: &Url) -> bool {
        {
            let shown = &mut lock(&self.urls)[pane.index()];
            if shown == url.as_str() {
                return false;
            }
            *shown = url.to_string();
        }
        blocked::shows(self, pane, url);
        history::look(self, pane);
        true
    }

    /// A pane opened, on its own profile or a temporary one: what was wrong
    /// with the webview it had no longer is.
    fn pane_opened(&self, pane: Pane, temporary: bool) {
        lock(&self.temporary)[pane.index()] = temporary;
        let name = pane.to_string();
        lock(&self.problems).retain(|p| p.pane.as_ref() != Some(&name));
    }
}

/// Records a problem and tells the toolbar.
pub(crate) fn report<R: Runtime>(app: &AppHandle<R>, shared: &Shared, problem: Problem) {
    shared.report(problem);
    notify_toolbar(app, shared);
}

#[derive(Clone, Serialize)]
struct PaneState {
    url: String,
    #[serde(flatten)]
    summary: storage::PaneSummary,
    #[serde(flatten)]
    titles: titles::PaneTitles,
    /// Whether this pane is on a temporary profile, its own having failed to open.
    temporary: bool,
    /// Whether the child here starred this page. None: there is nothing to star.
    starred: Option<bool>,
    /// The adult's profile this pane, with nobody in it, is asking to open.
    opening: Option<family::Opening>,
}

#[derive(Clone, Serialize)]
struct ToolbarPad {
    #[serde(flatten)]
    pad: PadSummary,
    identity: Option<String>,
}

/// What the toolbar shows.
#[derive(Clone, Serialize)]
struct ToolbarState {
    pads: Vec<ToolbarPad>,
    /// Everyone, oldest first.
    people: Vec<storage::PersonSummary>,
    /// Each pane by its name: while it is closed, who is in it and nothing of a page.
    left: PaneState,
    right: PaneState,
    third: PaneState,
    fourth: PaneState,
    /// How the window is split: a `Split`'s name.
    split: &'static str,
    /// Whether the panel that picks a split is open.
    screens: bool,
    categories: titles::Categories,
    /// False while the store could not be opened.
    saving: bool,
    /// What isn't working, oldest first.
    problems: Vec<Problem>,
    /// A newer version of the app, once a check has found one.
    update: Option<updates::Summary>,
    family: family::Summary,
}

fn toolbar_state(shared: &Shared) -> ToolbarState {
    let pads = lock(&shared.router).pads();
    let pads = {
        let identities = lock(&shared.identities);
        pads.into_iter().map(|pad| {
            let identity = identities.iter().find(|(id, _)| *id == pad.id).map(|(_, key)| key.clone());
            ToolbarPad { pad, identity }
        }).collect()
    };
    let urls = lock(&shared.urls).clone();
    let temporary = *lock(&shared.temporary);
    let state = |pane: Pane| {
        let url = urls[pane.index()].clone();
        let app = shared.storage.app_at(&url);
        let titles = shared.titles.pane_summary(&shared.storage, pane, app);
        PaneState { summary: shared.storage.pane_summary(pane, &url), titles, starred: start::starred(shared, pane, &url), url, temporary: temporary[pane.index()], opening: shared.families.opening(pane) }
    };
    let [left, right, third, fourth] = Pane::ALL.map(state);
    let problems = lock(&shared.problems).clone();
    let categories = titles::categories(&shared.storage);
    let (split, screens) = (lock(&shared.split).name(), lock(&shared.screens).0);
    ToolbarState { pads, people: shared.storage.people(), left, right, third, fourth, split, screens, categories, saving: shared.storage.saving, problems, update: shared.updates.summary(), family: shared.families.summary(shared.storage.joined()) }
}

/// Tell the toolbar, and only the toolbar, what changed.
pub(crate) fn notify_toolbar<R: Runtime>(app: &AppHandle<R>, shared: &Shared) {
    let _ = app.emit_to(EventTarget::webview(TOOLBAR), "state", toolbar_state(shared));
    push_appearances(app, shared);
}

/// Send each changed pane its whole snapshot.
/// A covered one was sent its pads at rest, and hears again once it is uncovered.
pub(crate) fn push_snapshots<R: Runtime>(app: &AppHandle<R>, shared: &Shared, changed: Changed) {
    changed.panes().filter(|pane| !shared.covers.is_on(*pane)).for_each(|pane| push_snapshot(app, shared, pane));
}

fn push_snapshot<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane) {
    let snapshot = serde_json::to_string(&lock(&shared.router).snapshot(pane));
    if let (Some(webview), Ok(json)) = (app.get_webview(pane.label()), snapshot) {
        let _ = webview.eval(format!("window.__bouncehousePads&&window.__bouncehousePads({json})"));
    }
}

/// Whether a pushed stick is moving a pointer, which takes steps in time.
pub(crate) fn pointers_moving(shared: &Shared) -> bool {
    let router = lock(&shared.router);
    Pane::ALL.into_iter().any(|pane| router.pointer_input(pane).is_some_and(|input| input.moving()))
}

/// Carries each pane's pointer to now: sends its webview what the pointer did,
/// and draws it there, again if `resend`.
pub(crate) fn drive_pointers<R: Runtime>(app: &AppHandle<R>, shared: &Shared, resend: bool) {
    let Some(layout) = *lock(&shared.layout) else { return };
    // Held to the end, so what two threads send stays in order.
    let mut pointers = lock(&shared.pointers);
    for pane in Pane::ALL {
        let input = lock(&shared.router).pointer_input(pane);
        let (pointer, shown) = &mut pointers[pane.index()];
        if input.is_none() && !*shown {
            continue;
        }
        let rect = layout.pane(pane);
        let events = pointer.step(input, [rect.width, rect.height], shared.started.elapsed());
        let show = input.is_some();
        let redraw = resend || show != *shown || !events.is_empty();
        *shown = show;
        let Some(webview) = cover::top(app, shared, pane) else { continue };
        if redraw {
            native::draw_pointer(&webview, pointer.at().filter(|_| show).map(|[x, y]| native::Arrow { x, y, held: pointer.held() }));
        }
        if !events.is_empty() {
            native::point(&webview, events);
        }
    }
}

fn parse_pane(pane: &str) -> Result<Pane, String> {
    Pane::from_name(pane).ok_or_else(|| format!("no pane {pane:?}"))
}

#[tauri::command]
fn get_state(shared: State<'_, Arc<Shared>>) -> ToolbarState {
    toolbar_state(&shared)
}

/// Moves the panes down while the toolbar shows what isn't working, and gives
/// them the room back after.
#[tauri::command]
fn show_report<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, open: bool) {
    shared.report_open.store(open, Ordering::SeqCst);
    if let Some(window) = app.get_window(WINDOW) {
        let _ = apply_layout(&window, &shared);
    }
}

/// Gives a pane's bar the height what is open in it needs, out of that pane's
/// own room. Zero restores that pane's usual bar.
#[tauri::command]
fn grow_bar<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, height: f64) -> Result<(), String> {
    let index = parse_pane(&pane)?.index();
    let height = if height.is_finite() { height } else { 0.0 };
    let previous = std::mem::replace(&mut lock(&shared.grown)[index], height);
    if previous != height
        && let Some(window) = app.get_window(WINDOW)
    {
        apply_layout(&window, &shared).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Opens the panel that picks how the window is split, or closes it.
#[tauri::command]
async fn toggle_screens<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>) -> Result<(), String> {
    if app.get_webview(SCREENS).is_some() {
        close_panel(&app, &shared, true);
        return Ok(());
    }
    if lock(&shared.screens).1.is_some_and(|closed| closed.elapsed() < SCREENS_REOPEN) {
        return Ok(());
    }
    let opened = open_panel(&app, &shared);
    if let Err(e) = &opened {
        problems::log(&format!("screens: the panel did not open: {e}"));
    }
    opened
}

/// Closes that panel. `refocus` gives the keyboard back to the toolbar, unless
/// the panel closed because something else took it.
#[tauri::command]
async fn close_screens<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, refocus: bool) -> Result<(), String> {
    close_panel(&app, &shared, refocus);
    Ok(())
}

/// What every webview of the app is built from, on one of the app's own
/// pages: on Windows all must have the one proxy (`kidsafe::Proxies::address`).
fn webview_builder<R: Runtime>(shared: &Shared, label: &str, page: &str) -> WebviewBuilder<R> {
    // Only the toolbar sees through the camera, to read a child's card. A Mac
    // asks for the whole app at once, so a page in a pane is told no there.
    let trusted = label == TOOLBAR;
    let builder = WebviewBuilder::new(label, WebviewUrl::App(page.into())).on_permission_request(move |_, kind| match kind {
        PermissionKind::Camera if trusted => PermissionResponse::Allow,
        PermissionKind::Camera | PermissionKind::Microphone if cfg!(target_os = "macos") => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    });
    #[cfg(windows)]
    let builder = builder.proxy_url(shared.proxies.address());
    #[cfg(not(windows))]
    let _ = shared;
    builder
}

/// Built anew each time: the webview added last is the one on top, and a pane
/// that is replaced is added again.
fn open_panel<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) -> Result<(), String> {
    let window = app.get_window(WINDOW).ok_or("the window is not open")?;
    let rect = layout(&window, shared).map_err(|e| e.to_string())?.screens;
    // The panel's own background, so it does not flash another before it draws.
    let background = match window.theme() {
        Ok(tauri::Theme::Dark) => tauri::window::Color(0x2a, 0x28, 0x26, 0xff),
        _ => tauri::window::Color(0xff, 0xff, 0xff, 0xff),
    };
    let builder = webview_builder(shared, SCREENS, "screens.html").background_color(background);
    let panel = window
        .add_child(builder, LogicalPosition::new(rect.x, rect.y), LogicalSize::new(rect.width, rect.height))
        .map_err(|e| e.to_string())?;
    native::round_corners(&panel, 12.0);
    lock(&shared.screens).0 = true;
    notify_toolbar(app, shared);
    panel.set_focus().map_err(|e| e.to_string())?;
    // The panel closes itself when its page loses the focus, but on a Mac a
    // page has none to lose while another app is in front.
    #[cfg(target_os = "macos")]
    {
        let (app, shared) = (app.clone(), shared.clone());
        std::thread::spawn(move || {
            while let Some(panel) = app.get_webview(SCREENS) {
                if !native::has_keyboard(&panel) {
                    return close_panel(&app, &shared, false);
                }
                std::thread::sleep(PANEL_CHECK);
            }
        });
    }
    Ok(())
}

fn close_panel<R: Runtime>(app: &AppHandle<R>, shared: &Shared, refocus: bool) {
    let Some(panel) = app.get_webview(SCREENS) else { return };
    if let Err(e) = panel.close() {
        problems::log(&format!("screens: the panel did not close: {e}"));
    }
    *lock(&shared.screens) = (false, Some(Instant::now()));
    if let Some(toolbar) = app.get_webview(TOOLBAR).filter(|_| refocus) {
        let _ = toolbar.set_focus();
    }
    notify_toolbar(app, shared);
}

/// Splits the window another way, and remembers it.
#[tauri::command]
async fn set_split<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, split: String) -> Result<(), String> {
    let split = Split::from_name(&split).ok_or_else(|| format!("no split {split:?}"))?;
    close_panel(&app, &shared, true);
    let result = change_split(&app, &shared, split);
    notify_toolbar(&app, &shared);
    result
}

/// Closing a pane ends its page, so it makes no sound and counts no play time
/// unseen; opening it again loads the address it was at, on its own profile.
/// A pane open before and after is only resized.
fn change_split<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, split: Split) -> Result<(), String> {
    let _one_at_a_time = lock(&shared.storage.switching);
    let window = app.get_window(WINDOW).ok_or("the window is not open")?;
    let was = std::mem::replace(&mut *lock(&shared.split), split);
    if was == split {
        return Ok(());
    }
    let mut closed = Ok(());
    for pane in Pane::ALL.into_iter().filter(|pane| was.shows(*pane) && !split.shows(*pane)) {
        if let Some(webview) = app.get_webview(pane.label()) {
            let url = pane_site(app, &webview);
            if let Err(e) = webview.close() {
                // It stays, with no room in the window, until its screen is back.
                closed = Err(format!("the {pane} pane did not close: {e}"));
                continue;
            }
            lock(&shared.was_at)[pane.index()] = url;
        }
        shared.page_gone(app, pane);
        shared.pane_opened(pane, false);
        shared.storage.pane_replaced(pane);
    }
    let changed = lock(&shared.router).set_open(split.open());
    // Carry on past it: the split is already recorded, so its panes must open.
    let laid_out = apply_layout(&window, shared).map_err(|e| format!("the panes could not be laid out: {e}"));
    for pane in Pane::ALL.into_iter().filter(|pane| split.shows(*pane) && !was.shows(*pane)) {
        if app.get_webview(pane.label()).is_some() {
            continue;
        }
        open_pane_or_temporary(&window, shared, pane);
        shared.storage.pane_replaced(pane);
        let url = lock(&shared.was_at)[pane.index()].take();
        load_after_script(app, shared, pane, url);
    }
    push_snapshots(app, shared, changed);
    drive_pointers(app, shared, false);
    shared.storage.remember_split(split);
    laid_out.and(closed)
}

/// A new pane's webview opened on the start page. It goes to an address only
/// once its storage script is in, so that page's document runs it.
fn load_after_script<R: Runtime>(app: &AppHandle<R>, shared: &Shared, pane: Pane, url: Option<Url>) {
    shared.storage.install_script(app, pane);
    if let (Some(webview), Some(url)) = (app.get_webview(pane.label()), url) {
        let _ = webview.navigate(url);
    }
}

/// Opens the issue search for a problem's code in the system browser. Takes
/// a code, never a URL, so the toolbar can open nothing else.
#[tauri::command]
fn open_issue_search(code: Code) -> Result<(), String> {
    alert::open_url(&problems::search_url(code))
}

/// Puts a problem's details on the system clipboard. Takes the problem's
/// code and pane, never text, so the toolbar can copy nothing else.
#[tauri::command]
fn copy_details(shared: State<'_, Arc<Shared>>, code: Code, pane: Option<String>) -> Result<(), String> {
    let details = lock(&shared.problems).iter().find(|p| p.code == code && p.pane == pane).map(|p| p.details.clone());
    alert::copy(&details.ok_or("no such problem")?)
}

// Only the toolbar resolves saved preferences. A check page learns the
// display number, illustration and paint for its own Gamepad API indices.
#[tauri::command]
fn set_pad_appearance<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pad: u32, family: String, fill: String) {
    lock(&shared.appearances).insert(PadId(pad), (family, fill));
    push_appearances(&app, &shared);
}

fn push_appearances<R: Runtime>(app: &AppHandle<R>, shared: &Shared) {
    let Some(check) = own_pages(app).and_then(|base| base.join(START_PAGE).ok()) else { return };
    let urls = lock(&shared.urls).clone();
    for pane in Pane::ALL {
        if urls[pane.index()] != check.as_str() { continue; }
        let styles: Vec<_> = {
            let router = lock(&shared.router);
            let mut appearances = lock(&shared.appearances);
            let pads = router.pads();
            appearances.retain(|id, _| pads.iter().any(|p| p.id == *id));
            appearances.iter().filter_map(|(&id, (family, fill))| {
                let index = router.pad_index(pane, id)?;
                Some(serde_json::json!({"index": index, "number": id.0 + 1, "family": family, "fill": fill}))
            }).collect()
        };
        if let Some(view) = app.get_webview(pane.label())
            && let Ok(url) = serde_json::to_string(check.as_str())
            && let Ok(json) = serde_json::to_string(&styles)
        {
            let _ = view.eval(format!("if(location.href==={url})window.__bouncehouseAppearance?.({json})"));
        }
    }
}

#[tauri::command]
fn set_route<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pad: u32, route: Route) {
    let changed = lock(&shared.router).set_route(PadId(pad), route);
    push_snapshots(&app, &shared, changed);
    drive_pointers(&app, &shared, false);
    notify_toolbar(&app, &shared);
}

/// Makes a pad a mouse in the panes it is routed to, or a pad again.
#[tauri::command]
fn set_pointer<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pad: u32, pointer: bool) {
    let changed = lock(&shared.router).set_pointer(PadId(pad), pointer);
    push_snapshots(&app, &shared, changed);
    drive_pointers(&app, &shared, false);
    notify_toolbar(&app, &shared);
}

#[tauri::command]
fn navigate<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, address: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let url = bounce_core::address_to_url(&address).map_err(|e| e.to_string())?;
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    let webview = app.get_webview(pane.label()).ok_or("pane is not open")?;
    history::used(&shared, pane);
    webview.navigate(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn pane_history<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, action: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let webview = app.get_webview(pane.label()).ok_or("pane is not open")?;
    history::used(&shared, pane);
    let script = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => return reload(&app, &webview),
        _ => return Err(format!("no history action {action:?}")),
    };
    webview.eval(script).map_err(|e| e.to_string())
}

/// Loads a pane's page again: for a blocked site's page, tries the site.
fn reload<R: Runtime>(app: &AppHandle<R>, webview: &Webview<R>) -> Result<(), String> {
    match webview.url().ok().and_then(|page| blocked::site(app, &page)) {
        Some(site) => webview.navigate(site),
        None => webview.eval("location.reload()"),
    }
    .map_err(|e| e.to_string())
}

/// The address to open a pane's page at again: for a blocked site's page, the
/// site, which may not be blocked where it opens next.
fn pane_site<R: Runtime>(app: &AppHandle<R>, webview: &Webview<R>) -> Option<Url> {
    let page = webview.url().ok()?;
    Some(blocked::site(app, &page).unwrap_or(page))
}

#[tauri::command]
async fn add_app<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let result = storage::add_app(&app, &shared.storage, parse_pane(&pane)?);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn page_title<R: Runtime>(app: AppHandle<R>, pane: String) -> Result<String, String> {
    storage::page_title(&app, parse_pane(&pane)?)
}

#[tauri::command]
async fn remove_app<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let result = storage::remove_app(&app, &shared.storage, parse_pane(&pane)?);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn allow_title<R: Runtime>(
    app: AppHandle<R>,
    shared: State<'_, Arc<Shared>>,
    pane: String,
    category: Option<String>,
    limit_minutes: Option<u32>,
) -> Result<(), String> {
    let category = category.as_deref().map(titles::parse_category).transpose()?;
    let result = titles::allow(&app, &shared, parse_pane(&pane)?, category, limit_minutes);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
fn dismiss_title<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    titles::dismiss(&shared, parse_pane(&pane)?);
    notify_toolbar(&app, &shared);
    Ok(())
}

#[tauri::command]
async fn set_title_limit<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, limit_minutes: Option<u32>) -> Result<(), String> {
    let result = titles::set_limit(&app, &shared, parse_pane(&pane)?, limit_minutes);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn set_title_category<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, category: Option<String>) -> Result<(), String> {
    let category = category.as_deref().map(titles::parse_category).transpose()?;
    let result = titles::set_title_category(&app, &shared, parse_pane(&pane)?, category);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn set_app_category<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, category: Option<String>) -> Result<(), String> {
    let category = category.as_deref().map(titles::parse_category).transpose()?;
    let result = titles::set_app_category(&app, &shared, parse_pane(&pane)?, category);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn set_default_category<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, category: String) -> Result<(), String> {
    let result = titles::set_default_category(&app, &shared, titles::parse_category(&category)?);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn set_category_limit<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, category: String, limit_minutes: Option<u32>) -> Result<(), String> {
    let result = titles::set_category_limit(&app, &shared, titles::parse_category(&category)?, limit_minutes);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn disallow_title<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let result = titles::disallow(&app, &shared, parse_pane(&pane)?);
    notify_toolbar(&app, &shared);
    result
}

#[tauri::command]
async fn set_person<R: Runtime>(
    app: AppHandle<R>,
    shared: State<'_, Arc<Shared>>,
    pane: String,
    nickname: Option<String>,
    color: Option<String>,
    avatar: Option<String>,
) -> Result<(), String> {
    let edit = bounce_store::PersonEdit { nickname: nickname.as_deref(), color: color.as_deref(), avatar: avatar.as_deref() };
    let result = storage::set_person(&app, &shared.storage, parse_pane(&pane)?, edit);
    shared.families.changed();
    notify_toolbar(&app, &shared);
    result
}

/// Puts someone whose profile opens with a click in a pane. False: an adult has locked
/// it with a card since the toolbar last heard.
#[tauri::command]
async fn switch_person<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, person: i64) -> Result<bool, String> {
    let pane = parse_pane(&pane)?;
    family::check(&app, &shared).await;
    // A locked one opens with a phone or a card, never from here.
    if family::locked(&shared, person) {
        notify_toolbar(&app, &shared);
        return Ok(false);
    }
    let result = switch_pane(&app, &shared, pane, Some(person));
    notify_toolbar(&app, &shared);
    result.map(|()| true)
}

/// Ends what a pane is showing, and asks who is playing there.
#[tauri::command]
async fn leave_person<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    leave(&app, &shared, parse_pane(&pane)?)
}

fn leave<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane) -> Result<(), String> {
    let result = switch_pane(app, shared, pane, None);
    shared.families.changed();
    notify_toolbar(app, shared);
    result
}

/// Makes a person and puts them in a pane.
#[tauri::command]
async fn add_person<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let result = shared.storage.add_person().and_then(|person| switch_pane(&app, &shared, pane, Some(person)));
    notify_toolbar(&app, &shared);
    result
}

/// Where the app's own pages are.
fn own_pages<R: Runtime>(app: &AppHandle<R>) -> Option<Url> {
    let built = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };
    if tauri::is_dev() { app.config().build.dev_url.clone() } else { built.parse().ok() }
}

/// Whether `url` is one of the app's own pages, which are at `own`. Never by
/// `Url::origin`: that of `tauri://localhost`, where they are on macOS, equals
/// no other, itself included.
fn is_own_page(own: &Url, url: &Url) -> bool {
    (url.scheme(), url.host(), url.port()) == (own.scheme(), own.host(), own.port())
}

/// Shows the page that says so in each pane `person` is in that is opening
/// `host` itself. A part of a page that is blocked is only left out.
#[cfg(any(windows, target_os = "macos"))]
fn show_blocked<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, person: i64, host: &str, why: bounce_kidsafe::Why) {
    let Some(home) = own_pages(app) else { return };
    for pane in Pane::ALL.into_iter().filter(|pane| shared.storage.pane_person(*pane) == Some(person)) {
        let Some(webview) = app.get_webview(pane.label()) else { continue };
        // While a page is opening, its address is a WKWebView's already.
        #[cfg(target_os = "macos")]
        let Ok(site) = webview.url() else { continue };
        #[cfg(windows)]
        let Some(site) = lock(&shared.opening)[pane.index()].clone() else { continue };
        if site.host_str().is_some_and(|h| h.trim_matches(['[', ']']) == host)
            && let Some(page) = blocked::page(&home, &site, why.name())
        {
            // That nothing could be asked says nothing of the page.
            if why != bounce_kidsafe::Why::Unchecked {
                blocked::record(shared, pane, &site, bounce_store::Reason::KidSafe);
            }
            let _ = webview.navigate(page);
        }
    }
}

/// Turns kid safe on or off for a person, at once in every pane they are in: its
/// open connections end and its pages load again. Refused for a kid.
#[tauri::command]
async fn set_kid_safe<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, person: i64, on: bool) -> Result<(), String> {
    shared.storage.set_kid_safe(person, on)?;
    #[cfg(any(windows, target_os = "macos"))]
    {
        shared.proxies.set(person, shared.storage.kid_safe(person));
        let on_it = Pane::ALL.into_iter().filter(|pane| shared.storage.pane_person(*pane) == Some(person));
        for webview in on_it.filter_map(|pane| app.get_webview(pane.label())) {
            reload(&app, &webview)?;
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = app;
    Ok(())
}

/// Puts another person in a pane, on their profile. A webview's profile is fixed when it is
/// built, so the pane's webview is closed and a new one opened in its place,
/// under the same label, on the address the old one showed. The other panes
/// and the toolbar are not touched. If the profile cannot be opened or
/// recorded the pane goes back on the one it had, or failing that on a
/// temporary one, and the caller hears why. A pane on a temporary profile,
/// or with no webview, tries its own again when it is picked. On no profile
/// it has no webview, and the toolbar's page asks there who is playing. A
/// page never goes from one profile to another through that.
fn switch_pane<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane, person: Option<i64>) -> Result<(), String> {
    let storage = &shared.storage;
    let _one_at_a_time = lock(&storage.switching);
    if !lock(&shared.split).shows(pane) {
        return Err("that pane is not open".into());
    }
    let old = storage.pane_person(pane);
    let webview_id = person.map(|person| storage.webview_id(person).map(|webview_id| (person, webview_id))).transpose()?;
    let open = app.get_webview(pane.label());
    if old == person && !lock(&shared.temporary)[pane.index()] && open.is_some() {
        return Ok(());
    }
    let window = app.get_window(WINDOW).ok_or("the window is not open")?;
    let url = open.and_then(|webview| pane_site(app, &webview));
    let close = || -> Result<(), String> {
        match app.get_webview(pane.label()) {
            Some(open) => open.close().map_err(|e| e.to_string()),
            None => Ok(()),
        }
    };
    close()?;
    shared.page_gone(app, pane);
    let switched = forced(&format!("profile-{pane}"))
        .and_then(|()| forced(&format!("pane-{pane}")))
        .and_then(|()| match webview_id {
            Some((person, webview_id)) => open_pane(&window, shared, pane, person, Some(webview_id)).map(drop),
            None => Ok(()),
        })
        .and_then(|()| storage.assign(pane, person));
    if switched.is_ok() {
        shared.pane_opened(pane, false);
    } else {
        if let Err(e) = close() {
            problems::log(&format!("panes: the {pane} pane's new webview did not close: {e}"));
        }
        open_pane_or_temporary(&window, shared, pane);
    }
    storage.pane_replaced(pane);
    family::stop_opening(shared, pane);
    load_after_script(app, shared, pane, url);
    switched.map_err(|e| format!("that profile could not be opened: {e}"))
}

/// The people in the open panes of a window someone is at, each with the
/// site it has open. One in two panes on one site is there once.
fn sites_on_screen<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> std::collections::BTreeSet<(i64, String)> {
    if !app.get_window(WINDOW).is_some_and(|w| w.is_focused().unwrap_or(false)) {
        return Default::default();
    }
    let split = *lock(&shared.split);
    let urls = lock(&shared.urls).clone();
    let home = own_pages(app).map(|home| home.origin());
    let site = |pane: Pane| {
        let url = tauri::Url::parse(&urls[pane.index()]).ok().filter(|url| matches!(url.scheme(), "http" | "https"))?;
        let host = url.host_str()?;
        (home != Some(url.origin())).then(|| host.strip_prefix("www.").unwrap_or(host).to_string())
    };
    Pane::ALL.into_iter().filter(|pane| split.shows(*pane)).filter_map(|pane| Some((shared.storage.pane_person(pane)?, site(pane)?))).collect()
}

/// Takes the family the server put this computer in. Every pane then asks who
/// is playing, and no page of someone who was deleted stays open.
fn join_family<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, joined: &bounce_store::Joined, heard: &time::Heard) -> Result<(), String> {
    let _one_at_a_time = lock(&shared.storage.switching);
    let mut store = lock(&shared.storage.store);
    store.join(joined).map_err(|e| e.to_string())?;
    shared.storage.time.heard(&mut store, heard).map_err(|e| e.to_string())?;
    drop(store);
    replace_panes(app, shared, |_| true);
    Ok(())
}

/// Takes the server's people. A pane whose person is gone asks who is
/// playing; the other pages go on, and see a new look when they next load.
fn take_people<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, name: &str, people: &[bounce_store::FamilyPerson], sent: &[bounce_store::FamilyLook]) -> Result<(), String> {
    let _one_at_a_time = lock(&shared.storage.switching);
    if !lock(&shared.storage.store).take_people(name, people, sent).map_err(|e| e.to_string())? {
        return Ok(());
    }
    let was: Vec<Pane> = Pane::ALL.into_iter().filter(|pane| shared.storage.pane_person(*pane).is_some()).collect();
    replace_panes(app, shared, |pane| was.contains(&pane) && shared.storage.pane_person(pane).is_none());
    shared.storage.install_scripts(app);
    #[cfg(any(windows, target_os = "macos"))]
    for person in shared.storage.people() {
        shared.proxies.set(person.id, shared.storage.kid_safe(person.id));
    }
    notify_toolbar(app, shared);
    Ok(())
}

/// An adult removed this computer: nothing of the family stays on it.
fn leave_family<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) -> Result<(), String> {
    let _one_at_a_time = lock(&shared.storage.switching);
    lock(&shared.storage.store).leave().map_err(|e| e.to_string())?;
    shared.storage.time.forget();
    *lock(&shared.was_at) = Default::default();
    replace_panes(app, shared, |_| true);
    Ok(())
}

/// Reads the people again, then closes the webview of each pane `stale`
/// picks and opens it on the profile the pane is on now, if it is on one. The
/// store has changed by now, so what goes wrong here is logged, not returned.
fn replace_panes<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, stale: impl Fn(Pane) -> bool) {
    if let Err(e) = shared.storage.reload(None) {
        problems::log(&format!("family: the people were not read again: {e}"));
    }
    let Some(window) = app.get_window(WINDOW) else { return problems::log("panes: none replaced, as the window is not open") };
    let split = *lock(&shared.split);
    for pane in Pane::ALL.into_iter().filter(|pane| stale(*pane)) {
        if let Some(webview) = app.get_webview(pane.label())
            && let Err(e) = webview.close()
        {
            problems::log(&format!("panes: the {pane} pane did not close: {e}"));
        }
        lock(&shared.was_at)[pane.index()] = None;
        shared.page_gone(app, pane);
        shared.pane_opened(pane, false);
        if split.shows(pane) {
            open_pane_or_temporary(&window, shared, pane);
        }
        shared.storage.pane_replaced(pane);
        family::stop_opening(shared, pane);
        load_after_script(app, shared, pane, None);
    }
    notify_toolbar(app, shared);
}

/// Erases the profiles of people who are gone. What won't go yet is
/// tried again after the next sync, and the next time the app starts.
async fn erase_profile<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    let left = lock(&shared.storage.store).profiles_to_erase().unwrap_or_default();
    for id in left {
        // Syncing waits for this, so a webview engine that never answers must not hold it.
        let erased = tokio::time::timeout(ERASE_WAIT, native::erase_profile(app, id)).await;
        match erased.unwrap_or_else(|_| Err("no answer".into())) {
            Ok(()) => {
                if let Err(e) = lock(&shared.storage.store).profile_erased(id) {
                    problems::log(&format!("family: {e}"));
                }
            }
            Err(e) => problems::log(&format!("family: a deleted person's profile is still on disk: {e}")),
        }
    }
}

/// Where the window's size puts everything now.
fn layout<R: Runtime>(window: &tauri::Window<R>, shared: &Shared) -> tauri::Result<Layout> {
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
    let (grown, split) = (*lock(&shared.grown), *lock(&shared.split));
    let layout = Layout::new(size.width, size.height, shared.report_open.load(Ordering::SeqCst), grown, split);
    *lock(&shared.layout) = Some(layout);
    Ok(layout)
}

/// Opens a pane's webview for `person`, on the profile `webview_id`
/// names, or on a temporary profile that keeps nothing, showing the start page.
fn open_pane<R: Runtime>(window: &tauri::Window<R>, shared: &Arc<Shared>, pane: Pane, person: i64, webview_id: Option<[u8; 16]>) -> Result<Webview<R>, String> {
    forced("webview")?;
    let rect = layout(window, shared).map_err(|e| e.to_string())?.pane(pane);
    #[cfg(any(windows, target_os = "macos"))]
    let (proxy, login) = {
        let (app, on, owner) = (window.app_handle().clone(), shared.clone(), person);
        shared.proxies.for_pane(person, shared.storage.kid_safe(person), move |host, why| show_blocked(&app, &on, owner, host, why))
    };
    #[cfg(any(windows, target_os = "macos"))]
    if let Err(e) = &login {
        shared.report(Problem::new(Code::KidSafe, None, e));
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = person;
    let builder = webview_builder(shared, pane.label(), START_PAGE);
    let covered = shared.families.covers();
    #[cfg(windows)]
    let (opening, temporary) = (shared.clone(), shared.storage.temporary_webview_id(person));
    #[cfg(windows)]
    let app = window.app_handle().clone();
    let (shared, on_move) = (shared.clone(), shared.clone());
    // Kept by the page-load handler, so it ends with the webview.
    let watch = Arc::new(native::UrlWatch::default());
    let watching = watch.clone();
    let builder = builder
        .initialization_script_for_all_frames(GAMEPAD_SHIM)
        .on_page_load(move |webview, payload| {
            let _ = &watching;
            // Whatever the old document was playing stops counting.
            if payload.event() == PageLoadEvent::Started {
                #[cfg(windows)]
                lock(&shared.opening)[pane.index()].take();
                shared.titles.page_left(&shared.storage, pane);
            }
            let app = webview.app_handle();
            if shared.page_at(pane, payload.url()) {
                cover::soon(app, &shared);
            }
            let changed = Changed::only(pane);
            push_snapshots(app, &shared, changed);
            notify_toolbar(app, &shared);
        });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.initialization_script(POINTER_SHIM);
    let builder = match native::user_agent() {
        Some(agent) => builder.user_agent(&agent),
        None => builder,
    };
    #[cfg(any(windows, target_os = "macos"))]
    let builder = builder.proxy_url(proxy);
    #[cfg(windows)]
    let builder = builder.on_navigation(move |url| {
        // Each step of a redirect comes here, and no frame inside a page does.
        // Elsewhere frames do, unmarked, so the address is watched in its place.
        if let Some(page) = blocked::instead_of(&app, &opening, pane, url) {
            blocked::show(&app, pane, page, true);
            return false;
        }
        lock(&opening.opening)[pane.index()] = Some(url.clone());
        true
    });
    let builder = match webview_id {
        Some(webview_id) => builder.profile_identifier(webview_id),
        None => {
            let builder = builder.incognito(true);
            // InPrivate webviews with no name share one sign-in to the proxy,
            // so one profile's pane would get another's setting.
            #[cfg(windows)]
            let builder = builder.profile_identifier(temporary?);
            builder
        }
    };
    let webview = window.add_child(builder, LogicalPosition::new(rect.x, rect.y), LogicalSize::new(rect.width, rect.height)).map_err(|e| e.to_string())?;
    if covered {
        let _ = webview.hide();
    }
    // No page load tells of `history.pushState`.
    let app = window.app_handle().clone();
    let watched = watch.start(&webview, move |url, loading| {
        // A WKWebView tells of an address here as it begins to open it, and
        // WebView2 once it is there, which a page blocked above never is.
        if let Some(page) = blocked::instead_of(&app, &on_move, pane, url) {
            return blocked::show(&app, pane, page, loading);
        }
        let shown = lock(&on_move.urls)[pane.index()].clone();
        if native::shows(&shown, url, loading) && on_move.page_at(pane, url) {
            cover::soon(&app, &on_move);
            notify_toolbar(&app, &on_move);
        }
    });
    if let Err(e) = watched {
        problems::log(&format!("panes: the {pane} pane's address follows page loads only: {e}"));
    }
    #[cfg(windows)]
    if let Ok(login) = login {
        native::sign_in(&webview, login.realm, login.pass)?;
    }
    Ok(webview)
}

/// Opens a pane on its person's profile or, when that fails, on a
/// temporary profile, never on another profile; records which, and the
/// problem. Their own profile is not touched. False if neither opened, or
/// nobody is in the pane.
fn open_pane_or_temporary<R: Runtime>(window: &tauri::Window<R>, shared: &Arc<Shared>, pane: Pane) -> bool {
    let Some(person) = shared.storage.pane_person(pane) else { return false };
    let own = shared.storage.webview_id(person).and_then(|webview_id| {
        forced(&format!("profile-{pane}"))?;
        forced(&format!("pane-{pane}"))?;
        open_pane(window, shared, pane, person, Some(webview_id))
    });
    let error = match own {
        Ok(_) => {
            shared.pane_opened(pane, false);
            return true;
        }
        Err(e) => e,
    };
    if let Some(half_open) = window.get_webview(pane.label()) {
        let _ = half_open.close();
    }
    match forced(&format!("pane-{pane}")).and_then(|()| open_pane(window, shared, pane, person, None)) {
        Ok(_) => {
            shared.pane_opened(pane, true);
            shared.report(Problem::new(Code::ProfileOpen, Some(pane), &error));
            true
        }
        Err(temporary) => {
            shared.pane_opened(pane, false);
            shared.report(Problem::new(Code::PaneOpen, Some(pane), &format!("{error}; then on a temporary profile: {temporary}")));
            false
        }
    }
}

fn apply_layout<R: Runtime>(window: &tauri::Window<R>, shared: &Shared) -> tauri::Result<()> {
    let layout = layout(window, shared)?;
    let place = |label: &str, r: bounce_core::Rect| -> tauri::Result<()> {
        if let Some(w) = window.get_webview(label) {
            w.set_bounds(tauri::Rect {
                position: LogicalPosition::new(r.x, r.y).into(),
                size: LogicalSize::new(r.width, r.height).into(),
            })?;
        }
        Ok(())
    };
    place(TOOLBAR, layout.toolbar)?;
    for pane in Pane::ALL {
        place(pane.label(), layout.pane(pane))?;
    }
    for (label, rect) in cover::places(&layout) {
        place(&label, rect)?;
    }
    place(SCREENS, layout.screens)?;
    Ok(())
}

/// Opens the window, the toolbar and the panes its split shows, each as far as it will go.
/// An error is a problem nothing is left to work around: no window, or no
/// webview at all.
fn open_window<R: Runtime>(app: &tauri::App<R>, shared: &Arc<Shared>) -> Result<(), Problem> {
    let window = forced("window")
        .and_then(|()| {
            let builder = WindowBuilder::new(app, WINDOW)
                .title("Bounce House Browser")
                .inner_size(1280.0, 800.0)
                .min_inner_size(640.0, 392.0);
            // The toolbar draws the title bar. A Mac draws its own buttons
            // over it; elsewhere the toolbar draws them.
            #[cfg(target_os = "macos")]
            let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            #[cfg(not(target_os = "macos"))]
            let builder = builder.decorations(false);
            builder.build().map_err(|e| e.to_string())
        })
        .map_err(|e| Problem::new(Code::Window, None, &e))?;
    // First, so every pane is over it: the webview added last is on top.
    let toolbar = forced("webview").and_then(|()| forced("toolbar")).and_then(|()| {
        let bar = layout(&window, shared).map_err(|e| e.to_string())?.toolbar;
        let (pos, size) = (LogicalPosition::new(bar.x, bar.y), LogicalSize::new(bar.width, bar.height));
        window.add_child(webview_builder(shared, TOOLBAR, "index.html"), pos, size).map(drop).map_err(|e| e.to_string())
    });

    // Each pane on the profile it was last put on, or a temporary one.
    let split = *lock(&shared.split);
    lock(&shared.router).set_open(split.open());
    let mut opened = 0;
    for pane in Pane::ALL.into_iter().filter(|pane| split.shows(*pane)) {
        opened += usize::from(open_pane_or_temporary(&window, shared, pane));
    }
    if let Err(e) = toolbar {
        if opened == 0 {
            let _ = window.destroy();
            return Err(Problem::new(Code::Webview, None, &e));
        }
        // With no title bar of ours, the system's moves and closes the window.
        #[cfg(target_os = "macos")]
        let _ = window.set_title_bar_style(tauri::TitleBarStyle::Transparent);
        #[cfg(not(target_os = "macos"))]
        let _ = window.set_decorations(true);
        // No toolbar to show it in: the native box shows it, and every
        // other problem's code, while the panes run.
        let others: Vec<String> = lock(&shared.problems)
            .iter()
            .map(|p| p.pane.as_ref().map_or_else(|| p.code.as_str().to_string(), |pane| format!("{} ({pane})", p.code.as_str())))
            .collect();
        let error = if others.is_empty() { e } else { format!("{e}. Also not working: {}", others.join(", ")) };
        let problem = Problem::new(Code::Toolbar, None, &error);
        shared.report(problem.clone());
        alert::show_in_background(problem);
    }

    // Tauri puts its strip for resizing an undecorated window by its top edge
    // over a window's own webview, never over children. Setting this again puts
    // it over the toolbar.
    #[cfg(windows)]
    if !window.is_decorated().unwrap_or(true) {
        let _ = window.set_resizable(true);
    }

    // Not an initialization script: the apps change while the webview lives.
    shared.storage.install_scripts(app.handle());

    let (w, s) = (window.clone(), shared.clone());
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            let _ = apply_layout(&w, &s);
        }
        WindowEvent::Focused(true) => s.families.came_to_front(),
        _ => {}
    });
    Ok(())
}

/// Opens the store, or a store in memory that keeps nothing when
/// it won't open; then the window; then the controller reader.
fn setup<R: Runtime>(app: &tauri::App<R>) {
    let data = app.path().app_local_data_dir().map_err(|e| format!("no data directory: {e}"));
    if let Ok(dir) = &data {
        problems::set_log_dir(dir.join("logs"));
    }
    let opened = data.and_then(|dir| {
        // Beside the webview profiles, never inside one.
        let dir = dir.join("store");
        forced("store")?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("{e} ({})", dir.display()))?;
        storage::Storage::open(&dir.join(family::kept_as("store.sqlite3")))
    });
    let shared = Arc::new(match opened {
        Ok(storage) => Shared::new(storage),
        Err(e) => {
            let shared = Shared::new(storage::Storage::unsaved());
            shared.report(Problem::new(Code::StoreOpen, None, &e));
            shared
        }
    });
    shared.history.set_own_pages(own_pages(app.handle()));
    app.manage(shared.clone());
    if forced("crash").is_err() {
        panic!("forced by {}=crash", problems::FORCE_VAR);
    }
    if let Err(problem) = open_window(app, &shared) {
        alert::fatal(&problem);
    }
    gamepad::spawn(app.handle().clone(), shared.clone());
    titles::spawn(app.handle().clone(), shared.clone());
    history::spawn(app.handle().clone(), shared.clone());
    family::spawn(app.handle().clone(), shared.clone());
    updates::spawn(app.handle().clone(), shared);
}

pub fn run() {
    #[cfg(all(debug_assertions, target_os = "macos"))]
    native::answer_for_itself();
    problems::install_panic_hook();
    let commands: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
        get_state,
        set_route,
        set_pad_appearance,
        set_pointer,
        navigate,
        pane_history,
        page_title,
        add_app,
        remove_app,
        set_person,
        switch_person,
        add_person,
        leave_person,
        set_kid_safe,
        allow_title,
        dismiss_title,
        set_title_limit,
        set_title_category,
        set_app_category,
        set_default_category,
        set_category_limit,
        disallow_title,
        show_report,
        grow_bar,
        toggle_screens,
        close_screens,
        set_split,
        open_issue_search,
        copy_details,
        family::start_joining,
        family::cancel_joining,
        family::send_digits,
        family::finish_joining,
        family::request_person,
        family::ask_to_open,
        family::cancel_opening,
        family::show_card,
        family::check_family,
        family::read_history,
        family::ask_for_page,
        family::read_blocked,
        blocked::blocked_page,
        cover::cover_page,
        cover::cover_ask,
        cover::cover_start,
        cover::cover_leave,
        start::start_page,
        start::open_activity,
        start::open_start,
        start::star_page,
        updates::approve_update,
        updates::restart_to_update
    ]);
    let builder = tauri::Builder::default();
    // WebView2 opens no webview for a second copy, whose proxy is at another
    // address: opening the app again shows the one that is open. First, so
    // that a second copy starts nothing else.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(window) = app.get_window(WINDOW) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    let built = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        // A pane's one call is taken here, not as a generated command: who is
        // calling must be read as the message arrives, before any thread hop.
        .invoke_handler(move |invoke| {
            if invoke.message.command() == storage::CALL {
                storage::call(invoke);
                true
            } else {
                commands(invoke)
            }
        })
        .setup(|app| {
            setup(app);
            Ok(())
        })
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                history::stop_at_exit(app);
                updates::install_at_exit(app);
            }
        }),
        Err(e) => alert::fatal(&Problem::new(Code::Start, None, &e.to_string())),
    }
}
