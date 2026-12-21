//! The Bounce House window: a trusted toolbar webview across the top and two
//! pane webviews side by side, each on the browsing profile chosen for it,
//! with gamepads routed between them.

mod gamepad;
mod native;
mod storage;
mod titles;

use std::sync::{Arc, Mutex};

use bounce_core::{Layout, Pane};
use bounce_input::{Changed, PadId, PadSummary, Route, Router};
use serde::Serialize;
use tauri::webview::{PageLoadEvent, Webview, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Runtime, State, Url, WebviewUrl, WindowEvent};

/// The document-start script every pane runs in every frame.
const GAMEPAD_SHIM: &str = include_str!("../shim/gamepad.js");
/// The page a pane opens on: shows what the pane's Gamepad API sees.
const START_PAGE: &str = "padtest.html";
const TOOLBAR: &str = "toolbar";
const WINDOW: &str = "main";

/// State shared by the commands and the gamepad thread.
pub struct Shared {
    router: Mutex<Router>,
    urls: Mutex<[String; 2]>,
    storage: storage::Storage,
    titles: titles::Titles,
}

#[derive(Clone, Serialize)]
struct PaneState {
    url: String,
    #[serde(flatten)]
    summary: storage::PaneSummary,
    #[serde(flatten)]
    titles: titles::PaneTitles,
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
}

fn toolbar_state(shared: &Shared) -> ToolbarState {
    let pads = shared.router.lock().unwrap().pads();
    let urls = shared.urls.lock().unwrap().clone();
    let state = |pane: Pane| {
        let url = urls[pane.index()].clone();
        let app = shared.storage.app_at(&url);
        let titles = shared.titles.pane_summary(&shared.storage, pane, app.as_deref());
        PaneState { summary: shared.storage.pane_summary(pane, &url), titles, url }
    };
    let (left, right) = (state(Pane::Left), state(Pane::Right));
    ToolbarState { pads, profiles: shared.storage.profiles(), left, right, categories: titles::categories(&shared.storage) }
}

/// Tell the toolbar, and only the toolbar, what changed.
pub(crate) fn notify_toolbar<R: Runtime>(app: &AppHandle<R>, shared: &Shared) {
    let _ = app.emit_to(EventTarget::webview(TOOLBAR), "state", toolbar_state(shared));
}

/// Send each changed pane its whole snapshot.
pub(crate) fn push_snapshots<R: Runtime>(app: &AppHandle<R>, shared: &Shared, changed: Changed) {
    let snapshots: Vec<(Pane, String)> = {
        let router = shared.router.lock().unwrap();
        changed
            .panes()
            .map(|pane| (pane, serde_json::to_string(&router.snapshot(pane)).expect("snapshot serializes")))
            .collect()
    };
    for (pane, json) in snapshots {
        if let Some(webview) = app.get_webview(pane.label()) {
            let _ = webview.eval(format!("window.__bouncehousePads&&window.__bouncehousePads({json})"));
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

#[tauri::command]
fn set_route<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pad: u32, route: Route) {
    let changed = shared.router.lock().unwrap().set_route(PadId(pad), route);
    push_snapshots(&app, &shared, changed);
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
/// recorded the pane goes back on the one it had, and the caller hears why.
fn switch_pane<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane, profile: &str) -> Result<(), String> {
    let storage = &shared.storage;
    let _one_at_a_time = storage.switching.lock().unwrap();
    let (old, old_browsing) = storage.pane_browsing(pane)?;
    let browsing = storage.browsing(profile)?;
    if old == profile {
        return Ok(());
    }
    let window = app.get_window(WINDOW).ok_or("the window is not open")?;
    let url = app.get_webview(pane.label()).ok_or("pane is not open")?.url().map_err(|e| e.to_string())?;
    let reopen = |browsing: [u8; 16]| -> Result<(), String> {
        if let Some(open) = app.get_webview(pane.label()) {
            open.close().map_err(|e| e.to_string())?;
        }
        open_pane(&window, shared, pane, browsing).map(drop).map_err(|e| e.to_string())
    };
    let switched = reopen(browsing).and_then(|()| storage.assign(pane, profile));
    if switched.is_err()
        && let Err(e) = reopen(old_browsing)
    {
        eprintln!("panes: the {pane} pane could not be reopened: {e}");
    }
    // The new webview opened on the start page. It goes to the address only
    // once its storage script is in, so that page's document runs it.
    storage.pane_replaced(pane);
    storage.install_script(app, pane);
    if let Some(webview) = app.get_webview(pane.label()) {
        let _ = webview.navigate(url);
    }
    switched.map_err(|e| format!("that profile could not be opened: {e}"))
}

/// Where the window's size puts everything now.
fn layout<R: Runtime>(window: &tauri::Window<R>) -> tauri::Result<Layout> {
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
    Ok(Layout::for_window(size.width, size.height))
}

/// Opens a pane's webview on the browsing data `browsing` names, showing the start page.
fn open_pane<R: Runtime>(window: &tauri::Window<R>, shared: &Arc<Shared>, pane: Pane, browsing: [u8; 16]) -> tauri::Result<Webview<R>> {
    let rect = layout(window)?.pane(pane);
    let shared = shared.clone();
    let builder = WebviewBuilder::new(pane.label(), WebviewUrl::App(START_PAGE.into()))
        .profile_identifier(browsing)
        .initialization_script_for_all_frames(GAMEPAD_SHIM)
        .on_page_load(move |webview, payload| {
            match payload.event() {
                PageLoadEvent::Finished => shared.urls.lock().unwrap()[pane.index()] = payload.url().to_string(),
                // Whatever the old document was playing stops counting.
                PageLoadEvent::Started => shared.titles.page_left(&shared.storage, pane),
            }
            let app = webview.app_handle();
            let changed = Changed { left: pane == Pane::Left, right: pane == Pane::Right };
            push_snapshots(app, &shared, changed);
            notify_toolbar(app, &shared);
        });
    window.add_child(builder, LogicalPosition::new(rect.x, rect.y), LogicalSize::new(rect.width, rect.height))
}

fn apply_layout<R: Runtime>(window: &tauri::Window<R>) -> tauri::Result<()> {
    let layout = layout(window)?;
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

fn open_window<R: Runtime>(app: &tauri::App<R>, shared: Arc<Shared>) -> Result<(), Box<dyn std::error::Error>> {
    let window = WindowBuilder::new(app, WINDOW)
        .title("Bounce House")
        .inner_size(1280.0, 800.0)
        .min_inner_size(640.0, 360.0)
        .build()?;
    let bar = layout(&window)?.toolbar;
    let (pos, size) = (LogicalPosition::new(bar.x, bar.y), LogicalSize::new(bar.width, bar.height));
    window.add_child(WebviewBuilder::new(TOOLBAR, WebviewUrl::App("index.html".into())), pos, size)?;

    // Each pane on the profile it was last put on. One that cannot be opened
    // stops the launch: a pane never opens on some other profile instead.
    for pane in Pane::ALL {
        let (_, browsing) = shared.storage.pane_browsing(pane)?;
        open_pane(&window, &shared, pane, browsing)?;
    }

    // Not an initialization script: the apps change while the webview lives.
    shared.storage.install_scripts(app.handle());

    let w = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } = event {
            let _ = apply_layout(&w);
        }
    });
    Ok(())
}

pub fn run() {
    let commands: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> =
        Box::new(tauri::generate_handler![
            get_state,
            set_route,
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
            disallow_title
        ]);
    tauri::Builder::default()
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
        .setup(move |app| {
            // Beside the webview profiles, never inside one.
            let dir = app.path().app_local_data_dir()?.join("store");
            std::fs::create_dir_all(&dir)?;
            let shared = Arc::new(Shared {
                router: Mutex::new(Router::new()),
                urls: Mutex::new([String::new(), String::new()]),
                storage: storage::Storage::open(&dir.join("household.sqlite3"))?,
                titles: titles::Titles::default(),
            });
            app.manage(shared.clone());
            open_window(app, shared.clone())?;
            gamepad::spawn(app.handle().clone(), shared.clone());
            titles::spawn(app.handle().clone(), shared.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Bounce House");
}
