//! The Bounce House window: a trusted toolbar webview across the top and two
//! pane webviews side by side, each on its own browsing profile, with
//! gamepads routed between them.

mod gamepad;
mod native;
mod storage;
mod titles;

use std::sync::{Arc, Mutex};

use bounce_core::{Layout, Pane};
use bounce_input::{Changed, PadId, PadSummary, Route, Router};
use serde::Serialize;
use tauri::webview::{PageLoadEvent, WebviewBuilder};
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

fn pane_index(pane: Pane) -> usize {
    match pane {
        Pane::Left => 0,
        Pane::Right => 1,
    }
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
    left: PaneState,
    right: PaneState,
    categories: titles::Categories,
}

fn toolbar_state(shared: &Shared) -> ToolbarState {
    let pads = shared.router.lock().unwrap().pads();
    let urls = shared.urls.lock().unwrap().clone();
    let state = |pane: Pane| {
        let url = urls[pane_index(pane)].clone();
        let app = shared.storage.app_at(&url);
        let titles = shared.titles.pane_summary(&shared.storage, pane, app.as_deref());
        PaneState { summary: shared.storage.pane_summary(pane, &url), titles, url }
    };
    let (left, right) = (state(Pane::Left), state(Pane::Right));
    ToolbarState { pads, left, right, categories: titles::categories(&shared.storage) }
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
    match pane {
        "left" => Ok(Pane::Left),
        "right" => Ok(Pane::Right),
        _ => Err(format!("no pane {pane:?}")),
    }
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
    color: Option<String>,
    avatar: Option<String>,
) -> Result<(), String> {
    let result = storage::set_profile(&app, &shared.storage, parse_pane(&pane)?, color.as_deref(), avatar.as_deref());
    notify_toolbar(&app, &shared);
    result
}

fn apply_layout<R: Runtime>(window: &tauri::Window<R>) -> tauri::Result<()> {
    let scale = window.scale_factor()?;
    let size = window.inner_size()?.to_logical::<f64>(scale);
    let layout = Layout::for_window(size.width, size.height);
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

fn open_window<R: Runtime>(app: &tauri::App<R>, shared: Arc<Shared>) -> tauri::Result<()> {
    let window = WindowBuilder::new(app, WINDOW)
        .title("Bounce House")
        .inner_size(1280.0, 800.0)
        .min_inner_size(640.0, 360.0)
        .build()?;
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
    let layout = Layout::for_window(size.width, size.height);
    let rect = |r: bounce_core::Rect| (LogicalPosition::new(r.x, r.y), LogicalSize::new(r.width, r.height));

    let (pos, size) = rect(layout.toolbar);
    window.add_child(WebviewBuilder::new(TOOLBAR, WebviewUrl::App("index.html".into())), pos, size)?;

    for pane in Pane::ALL {
        let (pos, size) = rect(layout.pane(pane));
        let shared = shared.clone();
        let builder = WebviewBuilder::new(pane.label(), WebviewUrl::App(START_PAGE.into()))
            .profile_identifier(pane.profile_id())
            .initialization_script_for_all_frames(GAMEPAD_SHIM)
            .on_page_load(move |webview, payload| {
                match payload.event() {
                    PageLoadEvent::Finished => shared.urls.lock().unwrap()[pane_index(pane)] = payload.url().to_string(),
                    // Whatever the old document was playing stops counting.
                    PageLoadEvent::Started => shared.titles.page_left(&shared.storage, pane),
                }
                let app = webview.app_handle();
                let changed = Changed { left: pane == Pane::Left, right: pane == Pane::Right };
                push_snapshots(app, &shared, changed);
                notify_toolbar(app, &shared);
            });
        window.add_child(builder, pos, size)?;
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
