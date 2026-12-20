//! The Bounce House window: a trusted toolbar webview across the top and two
//! pane webviews side by side, each on its own browsing profile, with
//! gamepads routed between them.

mod gamepad;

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
}

/// What the toolbar shows.
#[derive(Clone, Serialize)]
struct ToolbarState {
    pads: Vec<PadSummary>,
    left: PaneState,
    right: PaneState,
}

fn toolbar_state(shared: &Shared) -> ToolbarState {
    let pads = shared.router.lock().unwrap().pads();
    let urls = shared.urls.lock().unwrap().clone();
    let [left, right] = urls.map(|url| PaneState { url });
    ToolbarState { pads, left, right }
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
                if payload.event() == PageLoadEvent::Finished {
                    shared.urls.lock().unwrap()[pane_index(pane)] = payload.url().to_string();
                }
                let app = webview.app_handle();
                let changed = Changed { left: pane == Pane::Left, right: pane == Pane::Right };
                push_snapshots(app, &shared, changed);
                notify_toolbar(app, &shared);
            });
        window.add_child(builder, pos, size)?;
    }

    let w = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } = event {
            let _ = apply_layout(&w);
        }
    });
    Ok(())
}

pub fn run() {
    let shared = Arc::new(Shared {
        router: Mutex::new(Router::new()),
        urls: Mutex::new([String::new(), String::new()]),
    });
    tauri::Builder::default()
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![get_state, set_route, navigate, pane_history])
        .setup(move |app| {
            open_window(app, shared.clone())?;
            gamepad::spawn(app.handle().clone(), shared.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Bounce House");
}
