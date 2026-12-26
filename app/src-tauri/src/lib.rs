//! The Bounce House window: a trusted toolbar webview across the top and two
//! pane webviews side by side, each on the browsing profile chosen for it,
//! with gamepads routed between them. It starts whatever fails, with less:
//! docs/specs/startup.md.

mod alert;
mod gamepad;
mod native;
mod problems;
mod storage;
mod titles;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use bounce_core::{Layout, Pane, REPORT_HEIGHT, TOOLBAR_HEIGHT};
use bounce_input::{Changed, PadId, PadSummary, Pointer, Route, Router};
use problems::{Code, Problem, forced, lock};
use serde::Serialize;
use tauri::webview::{PageLoadEvent, Webview, WebviewBuilder};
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
const WINDOW: &str = "main";

/// State shared by the commands and the gamepad thread.
pub struct Shared {
    router: Mutex<Router>,
    /// Each pane's pointer, while a pad there is being a mouse, and whether
    /// it is drawn.
    pointers: Mutex<[(Pointer, bool); 2]>,
    /// Where the window's size last put everything.
    layout: Mutex<Option<Layout>>,
    started: Instant,
    urls: Mutex<[String; 2]>,
    storage: storage::Storage,
    titles: titles::Titles,
    /// What isn't working this run: one per code and pane.
    problems: Mutex<Vec<Problem>>,
    /// Each pane open on a temporary profile in place of its own.
    temporary: Mutex<[bool; 2]>,
    /// Whether the toolbar shows what isn't working, and so is taller.
    report_open: AtomicBool,
}

impl Shared {
    fn new(storage: storage::Storage) -> Shared {
        Shared {
            router: Mutex::new(Router::new()),
            pointers: Mutex::default(),
            layout: Mutex::new(None),
            started: Instant::now(),
            urls: Mutex::new([String::new(), String::new()]),
            storage,
            titles: titles::Titles::default(),
            problems: Mutex::new(Vec::new()),
            temporary: Mutex::new([false; 2]),
            report_open: AtomicBool::new(false),
        }
    }

    /// Records a problem in place of any earlier one with its code and pane.
    fn report(&self, problem: Problem) {
        let mut problems = lock(&self.problems);
        problems.retain(|p| (p.code, &p.pane) != (problem.code, &problem.pane));
        problems.push(problem);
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
}

/// What the toolbar shows.
#[derive(Clone, Serialize)]
struct ToolbarState {
    pads: Vec<PadSummary>,
    /// Every profile, oldest first.
    profiles: Vec<storage::ProfileSummary>,
    left: PaneState,
    right: PaneState,
    categories: titles::Categories,
    /// False while the household store could not be opened.
    saving: bool,
    /// What isn't working, oldest first.
    problems: Vec<Problem>,
}

fn toolbar_state(shared: &Shared) -> ToolbarState {
    let pads = lock(&shared.router).pads();
    let urls = lock(&shared.urls).clone();
    let temporary = *lock(&shared.temporary);
    let state = |pane: Pane| {
        let url = urls[pane.index()].clone();
        let app = shared.storage.app_at(&url);
        let titles = shared.titles.pane_summary(&shared.storage, pane, app.as_deref());
        PaneState { summary: shared.storage.pane_summary(pane, &url), titles, url, temporary: temporary[pane.index()] }
    };
    let (left, right) = (state(Pane::Left), state(Pane::Right));
    let problems = lock(&shared.problems).clone();
    let categories = titles::categories(&shared.storage);
    ToolbarState { pads, profiles: shared.storage.profiles(), left, right, categories, saving: shared.storage.saving, problems }
}

/// Tell the toolbar, and only the toolbar, what changed.
pub(crate) fn notify_toolbar<R: Runtime>(app: &AppHandle<R>, shared: &Shared) {
    let _ = app.emit_to(EventTarget::webview(TOOLBAR), "state", toolbar_state(shared));
}

/// Send each changed pane its whole snapshot.
pub(crate) fn push_snapshots<R: Runtime>(app: &AppHandle<R>, shared: &Shared, changed: Changed) {
    let snapshots: Vec<(Pane, String)> = {
        let router = lock(&shared.router);
        changed
            .panes()
            .filter_map(|pane| Some((pane, serde_json::to_string(&router.snapshot(pane)).ok()?)))
            .collect()
    };
    for (pane, json) in snapshots {
        if let Some(webview) = app.get_webview(pane.label()) {
            let _ = webview.eval(format!("window.__bouncehousePads&&window.__bouncehousePads({json})"));
        }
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
        let Some(webview) = app.get_webview(pane.label()) else { continue };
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

/// Makes the toolbar taller while it shows what isn't working, and gives the
/// panes the room back after.
#[tauri::command]
fn show_report<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, open: bool) {
    shared.report_open.store(open, Ordering::SeqCst);
    if let Some(window) = app.get_window(WINDOW) {
        let _ = apply_layout(&window, &shared);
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
fn navigate<R: Runtime>(app: AppHandle<R>, pane: String, address: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let url = bounce_core::address_to_url(&address).map_err(|e| e.to_string())?;
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    let webview = app.get_webview(pane.label()).ok_or("pane is not open")?;
    webview.navigate(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn pane_history<R: Runtime>(app: AppHandle<R>, pane: String, action: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let script = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        _ => return Err(format!("no history action {action:?}")),
    };
    let webview = app.get_webview(pane.label()).ok_or("pane is not open")?;
    webview.eval(script).map_err(|e| e.to_string())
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
async fn set_profile<R: Runtime>(
    app: AppHandle<R>,
    shared: State<'_, Arc<Shared>>,
    pane: String,
    nickname: Option<String>,
    color: Option<String>,
    avatar: Option<String>,
) -> Result<(), String> {
    let edit = bounce_store::ProfileEdit { nickname: nickname.as_deref(), color: color.as_deref(), avatar: avatar.as_deref() };
    let result = storage::set_profile(&app, &shared.storage, parse_pane(&pane)?, edit);
    notify_toolbar(&app, &shared);
    result
}

/// Puts a pane on a profile that exists.
#[tauri::command]
async fn switch_profile<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, profile: String) -> Result<(), String> {
    let result = switch_pane(&app, &shared, parse_pane(&pane)?, &profile);
    notify_toolbar(&app, &shared);
    result
}

/// Makes a profile and puts a pane on it.
#[tauri::command]
async fn add_profile<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let result = shared.storage.add_profile().and_then(|profile| switch_pane(&app, &shared, pane, &profile));
    notify_toolbar(&app, &shared);
    result
}

/// Puts a pane on another profile. A webview's profile is fixed when it is
/// built, so the pane's webview is closed and a new one opened in its place,
/// under the same label, on the address the old one showed. The other pane
/// and the toolbar are not touched. If the profile cannot be opened or
/// recorded the pane goes back on the one it had, or failing that on a
/// temporary one, and the caller hears why. A pane on a temporary profile,
/// or with no webview, tries its own again when it is picked.
fn switch_pane<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane, profile: &str) -> Result<(), String> {
    let storage = &shared.storage;
    let _one_at_a_time = lock(&storage.switching);
    let old = storage.pane_profile(pane);
    let browsing = storage.browsing(profile)?;
    let open = app.get_webview(pane.label());
    if old == profile && !lock(&shared.temporary)[pane.index()] && open.is_some() {
        return Ok(());
    }
    let window = app.get_window(WINDOW).ok_or("the window is not open")?;
    let url = open.and_then(|webview| webview.url().ok());
    let close = || -> Result<(), String> {
        match app.get_webview(pane.label()) {
            Some(open) => open.close().map_err(|e| e.to_string()),
            None => Ok(()),
        }
    };
    close()?;
    let switched = forced(&format!("profile-{pane}"))
        .and_then(|()| open_pane(&window, shared, pane, Some(browsing)).map(drop))
        .and_then(|()| storage.assign(pane, profile));
    if switched.is_ok() {
        shared.pane_opened(pane, false);
    } else {
        if let Err(e) = close() {
            problems::log(&format!("panes: the {pane} pane's new webview did not close: {e}"));
        }
        open_pane_or_temporary(&window, shared, pane, storage.browsing(&old));
    }
    // The new webview opened on the start page. It goes to the address only
    // once its storage script is in, so that page's document runs it.
    storage.pane_replaced(pane);
    storage.install_script(app, pane);
    if let (Some(webview), Some(url)) = (app.get_webview(pane.label()), url) {
        let _ = webview.navigate(url);
    }
    switched.map_err(|e| format!("that profile could not be opened: {e}"))
}

/// Where the window's size puts everything now.
fn layout<R: Runtime>(window: &tauri::Window<R>, shared: &Shared) -> tauri::Result<Layout> {
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
    let toolbar = if shared.report_open.load(Ordering::SeqCst) { REPORT_HEIGHT } else { TOOLBAR_HEIGHT };
    let layout = Layout::with_toolbar(size.width, size.height, toolbar);
    *lock(&shared.layout) = Some(layout);
    Ok(layout)
}

/// Opens a pane's webview on the browsing data `browsing` names, or on a
/// temporary profile that keeps nothing, showing the start page.
fn open_pane<R: Runtime>(window: &tauri::Window<R>, shared: &Arc<Shared>, pane: Pane, browsing: Option<[u8; 16]>) -> Result<Webview<R>, String> {
    forced("webview")?;
    let rect = layout(window, shared).map_err(|e| e.to_string())?.pane(pane);
    let shared = shared.clone();
    let builder = WebviewBuilder::new(pane.label(), WebviewUrl::App(START_PAGE.into()))
        .initialization_script_for_all_frames(GAMEPAD_SHIM)
        .on_page_load(move |webview, payload| {
            match payload.event() {
                PageLoadEvent::Finished => lock(&shared.urls)[pane.index()] = payload.url().to_string(),
                // Whatever the old document was playing stops counting.
                PageLoadEvent::Started => shared.titles.page_left(&shared.storage, pane),
            }
            let app = webview.app_handle();
            let changed = Changed { left: pane == Pane::Left, right: pane == Pane::Right };
            push_snapshots(app, &shared, changed);
            notify_toolbar(app, &shared);
        });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.initialization_script(POINTER_SHIM);
    let builder = match native::user_agent() {
        Some(agent) => builder.user_agent(&agent),
        None => builder,
    };
    let builder = match browsing {
        Some(browsing) => builder.profile_identifier(browsing),
        None => builder.incognito(true),
    };
    window.add_child(builder, LogicalPosition::new(rect.x, rect.y), LogicalSize::new(rect.width, rect.height)).map_err(|e| e.to_string())
}

/// Opens a pane on its profile's browsing data or, when that fails, on a
/// temporary profile, never on another profile; records which, and the
/// problem. The profile's data is not touched. False if neither opened.
fn open_pane_or_temporary<R: Runtime>(window: &tauri::Window<R>, shared: &Arc<Shared>, pane: Pane, browsing: Result<[u8; 16], String>) -> bool {
    let own = browsing.and_then(|browsing| {
        forced(&format!("profile-{pane}"))?;
        forced(&format!("pane-{pane}"))?;
        open_pane(window, shared, pane, Some(browsing))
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
    match forced(&format!("pane-{pane}")).and_then(|()| open_pane(window, shared, pane, None)) {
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
    Ok(())
}

/// Opens the window, the toolbar and both panes, each as far as it will go.
/// An error is a problem nothing is left to work around: no window, or no
/// webview at all.
fn open_window<R: Runtime>(app: &tauri::App<R>, shared: &Arc<Shared>) -> Result<(), Problem> {
    let window = forced("window")
        .and_then(|()| {
            let builder = WindowBuilder::new(app, WINDOW)
                .title("Bounce House")
                .inner_size(1280.0, 800.0)
                .min_inner_size(640.0, 360.0);
            // Tauri's default style runs the content view up under the title
            // bar, which then covers the top of the toolbar. This one starts
            // the content below it.
            #[cfg(target_os = "macos")]
            let builder = builder.title_bar_style(tauri::TitleBarStyle::Transparent);
            builder.build().map_err(|e| e.to_string())
        })
        .map_err(|e| Problem::new(Code::Window, None, &e))?;
    let toolbar = forced("webview").and_then(|()| forced("toolbar")).and_then(|()| {
        let bar = layout(&window, shared).map_err(|e| e.to_string())?.toolbar;
        let (pos, size) = (LogicalPosition::new(bar.x, bar.y), LogicalSize::new(bar.width, bar.height));
        window.add_child(WebviewBuilder::new(TOOLBAR, WebviewUrl::App("index.html".into())), pos, size).map(drop).map_err(|e| e.to_string())
    });

    // Each pane on the profile it was last put on, or a temporary one.
    let mut opened = 0;
    for pane in Pane::ALL {
        let browsing = shared.storage.pane_browsing(pane).map(|(_, browsing)| browsing);
        opened += usize::from(open_pane_or_temporary(&window, shared, pane, browsing));
    }
    if let Err(e) = toolbar {
        if opened == 0 {
            let _ = window.destroy();
            return Err(Problem::new(Code::Webview, None, &e));
        }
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

    // Not an initialization script: the apps change while the webview lives.
    shared.storage.install_scripts(app.handle());

    let (w, s) = (window.clone(), shared.clone());
    window.on_window_event(move |event| {
        if let WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } = event {
            let _ = apply_layout(&w, &s);
        }
    });
    Ok(())
}

/// Opens the household store, or a store in memory that keeps nothing when
/// it won't open; then the window; then the controller reader.
fn setup<R: Runtime>(app: &tauri::App<R>) {
    let data = app.path().app_local_data_dir().map_err(|e| format!("no data directory: {e}"));
    if let Ok(dir) = &data {
        problems::set_log_dir(dir.join("logs"));
    }
    let opened = data.and_then(|dir| {
        // Beside the webview profiles, never inside one.
        let dir = dir.join("store");
        std::fs::create_dir_all(&dir).map_err(|e| format!("{e} ({})", dir.display()))?;
        storage::Storage::open(&dir.join("household.sqlite3"))
    });
    let shared = Arc::new(match opened {
        Ok(storage) => Shared::new(storage),
        Err(e) => {
            let shared = Shared::new(storage::Storage::unsaved());
            shared.report(Problem::new(Code::StoreOpen, None, &e));
            shared
        }
    });
    app.manage(shared.clone());
    if forced("crash").is_err() {
        panic!("forced by {}=crash", problems::FORCE_VAR);
    }
    if let Err(problem) = open_window(app, &shared) {
        alert::fatal(&problem);
    }
    gamepad::spawn(app.handle().clone(), shared.clone());
    titles::spawn(app.handle().clone(), shared);
}

pub fn run() {
    problems::install_panic_hook();
    let commands: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
        get_state,
        set_route,
        set_pointer,
        navigate,
        pane_history,
        page_title,
        add_app,
        remove_app,
        set_profile,
        switch_profile,
        add_profile,
        allow_title,
        dismiss_title,
        set_title_limit,
        set_title_category,
        set_app_category,
        set_default_category,
        set_category_limit,
        disallow_title,
        show_report,
        open_issue_search,
        copy_details
    ]);
    let ran = tauri::Builder::default()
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
        .run(tauri::generate_context!());
    if let Err(e) = ran {
        alert::fatal(&Problem::new(Code::Start, None, &e.to_string()));
    }
}
