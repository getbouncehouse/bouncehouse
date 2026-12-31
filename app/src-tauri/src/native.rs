//! What Tauri has no API for, done on the webview's native handle: replacing a
//! document-start script after the webview exists, reading the page title,
//! moving and drawing a mouse in one webview that is not the system's,
//! rounding a webview's corners, telling whether it has the keyboard, and the
//! user agent a pane sends. Why the script and title are needed:
//! docs/specs/app-storage.rationale.md -> "Bridge"; the mouse:
//! docs/specs/gamepad-routing.rationale.md -> "Pointer mode".

use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use bounce_input::PointerEvent;
use tauri::webview::PlatformWebview;
use tauri::{Runtime, Webview};

/// One replaceable document-start script of one webview, run in every frame.
#[derive(Default)]
pub struct DocumentScript {
    /// WebView2's ID for the script now installed, which removes it.
    #[cfg_attr(not(windows), allow(dead_code))]
    id: Mutex<Option<String>>,
}

/// Every script `DocumentScript::set` installs starts with this, which is how
/// the macOS side tells its own script from the ones Tauri added.
pub const SCRIPT_MARKER: &str = "/*bouncehouse:replaceable*/";

impl DocumentScript {
    /// Replaces this script with `js`, which must start with `SCRIPT_MARKER`.
    /// Returns once documents created from now on run the new script.
    pub fn set<R: Runtime>(self: &Arc<Self>, webview: &Webview<R>, js: String) -> Result<(), String> {
        debug_assert!(js.starts_with(SCRIPT_MARKER));
        let slot = self.clone();
        ask(webview, move |platform| imp::replace(platform, &slot, &js))?
    }
}

/// Starts this program again in place of itself, answering to macOS for what it
/// asks. One started from a terminal is the terminal's to answer for, and macOS
/// kills it for using the camera when the terminal's app never says why it would.
/// An installed app is opened by the system, and needs none of this.
#[cfg(all(debug_assertions, target_os = "macos"))]
pub fn answer_for_itself() {
    use std::ffi::{CString, c_char, c_int, c_short};
    use std::os::unix::ffi::OsStrExt;
    const DONE: &str = "BOUNCEHOUSE_ANSWERS";
    if std::env::var_os(DONE).is_some() {
        return;
    }
    let text = |bytes: &[u8]| CString::new(bytes).unwrap_or_default();
    let Ok(program) = std::env::current_exe().map(|path| text(path.as_os_str().as_bytes())) else { return };
    let args: Vec<CString> = std::env::args_os().map(|arg| text(arg.as_bytes())).collect();
    let mut vars: Vec<CString> = std::env::vars_os().map(|(name, value)| text(&[name.as_bytes(), b"=", value.as_bytes()].concat())).collect();
    vars.push(text(format!("{DONE}=1").as_bytes()));
    let list = |all: &[CString]| -> Vec<*mut c_char> { all.iter().map(|one| one.as_ptr().cast_mut()).chain([std::ptr::null_mut()]).collect() };
    // SAFETY: every pointer is to a value that outlives the calls, and the
    // function, which Apple's headers leave out, has the type LLDB gives it.
    unsafe {
        let found = libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_spawnattrs_setdisclaim".as_ptr());
        if found.is_null() {
            return;
        }
        let disclaim: unsafe extern "C" fn(*mut libc::posix_spawnattr_t, c_int) -> c_int = std::mem::transmute(found);
        let mut how: libc::posix_spawnattr_t = std::ptr::null_mut();
        if libc::posix_spawnattr_init(&mut how) != 0 {
            return;
        }
        libc::posix_spawnattr_setflags(&mut how, libc::POSIX_SPAWN_SETEXEC as c_short);
        disclaim(&mut how, 1);
        // Comes back only if it failed, and then this goes on as it was.
        libc::posix_spawn(std::ptr::null_mut(), program.as_ptr(), std::ptr::null(), &how, list(&args).as_ptr(), list(&vars).as_ptr());
        libc::posix_spawnattr_destroy(&mut how);
    }
}

/// What `f` answers of a webview's native handle, on the thread it lives on.
fn ask<R: Runtime, T: Send + 'static>(webview: &Webview<R>, f: impl FnOnce(&PlatformWebview) -> T + Send + 'static) -> Result<T, String> {
    let (done, wait) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let _ = done.send(f(&platform));
        })
        .map_err(|e| e.to_string())?;
    wait.recv().map_err(|e| e.to_string())
}

/// Gives a webview mouse input at places in its own logical pixels, as though
/// from a mouse: the page sees trusted events, in whichever frame is there.
/// The system's pointer and the other webviews are not touched.
pub fn point<R: Runtime>(webview: &Webview<R>, events: Vec<PointerEvent>) {
    let _ = webview.with_webview(move |platform| events.into_iter().for_each(|event| imp::point(&platform, event)));
}

/// Where a pane's pointer is drawn.
#[derive(Clone, Copy, Debug)]
pub struct Arrow {
    pub x: f64,
    pub y: f64,
    pub held: bool,
}

/// Draws a webview's pointer, or takes it away. On a Mac the app draws it over
/// the webview, so it keeps up when the page does not.
#[cfg(target_os = "macos")]
pub fn draw_pointer<R: Runtime>(webview: &Webview<R>, arrow: Option<Arrow>) {
    let _ = webview.with_webview(move |platform| imp::draw_pointer(&platform, arrow));
}

/// Draws a webview's pointer, or takes it away: `shim/pointer.js` does it in
/// the page, as nothing of the app's lies over a WebView2.
#[cfg(not(target_os = "macos"))]
pub fn draw_pointer<R: Runtime>(webview: &Webview<R>, arrow: Option<Arrow>) {
    let at = arrow.map_or("null".into(), |Arrow { x, y, held }| format!("{{x:{x},y:{y},held:{held}}}"));
    let _ = webview.eval(format!("window.__bouncehousePointer&&window.__bouncehousePointer({at})"));
}

/// Whether keys typed in a webview's window go to it. Yes once it is gone.
#[cfg(target_os = "macos")]
pub fn has_keyboard<R: Runtime>(webview: &Webview<R>) -> bool {
    ask(webview, imp::has_keyboard).unwrap_or(true)
}

/// Rounds a webview's corners where the webview can: on a Mac.
pub fn round_corners<R: Runtime>(webview: &Webview<R>, radius: f64) {
    #[cfg(target_os = "macos")]
    let _ = webview.with_webview(move |platform| imp::round_corners(&platform, radius));
    #[cfg(not(target_os = "macos"))]
    let _ = (webview, radius);
}

/// Has a webview answer the proxy that asks under `realm` with `pass`, and
/// leave every other request for a password as it was. Returns once it will.
#[cfg(windows)]
pub fn sign_in<R: Runtime>(webview: &Webview<R>, realm: String, pass: String) -> Result<(), String> {
    ask(webview, move |platform| imp::sign_in(platform, realm, pass))?.map_err(|e| e.to_string())
}

/// Erases one profile, by what the webview knows it by. It fails while a
/// webview is still on the profile.
#[cfg(not(target_os = "linux"))]
pub async fn erase_profile<R: Runtime>(app: &tauri::AppHandle<R>, id: [u8; 16]) -> Result<(), String> {
    app.remove_profile(id).await.map_err(|e| e.to_string())
}

/// Erases one profile, by deleting its directory.
#[cfg(target_os = "linux")]
pub async fn erase_profile<R: Runtime>(app: &tauri::AppHandle<R>, id: [u8; 16]) -> Result<(), String> {
    match std::fs::remove_dir_all(profile_directory(app, id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Where a profile's browsing data is. Tauri keeps one WebKitGTK context for each
/// directory, so panes on one profile share what is in it as it is written.
#[cfg(target_os = "linux")]
pub fn profile_directory<R: Runtime>(app: &tauri::AppHandle<R>, id: [u8; 16]) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let name: String = id.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("profiles").join(name))
}

/// A directory no webview has been given before, which a temporary profile
/// writes nothing to. Tauri tells contexts apart by it, and gives the app's own
/// pages only to the first temporary webview on each: a second would open blank.
#[cfg(target_os = "linux")]
pub fn temporary_directory() -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU32, Ordering};
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let name = format!("bouncehouse-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
    std::env::temp_dir().join(name)
}

/// Whether this is SteamOS's Game Mode, or another gamescope session.
#[cfg(target_os = "linux")]
pub fn in_game_mode() -> bool {
    std::env::var_os("GAMESCOPE_WAYLAND_DISPLAY").is_some() || std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|desktop| desktop.eq_ignore_ascii_case("gamescope"))
}

/// What the log starts a run with: what differs from one Linux to the next.
#[cfg(target_os = "linux")]
pub fn describe_session() -> String {
    let vars = ["XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "GDK_BACKEND", "SteamDeck", "SteamGamepadUI", "SDL_GAMECONTROLLER_IGNORE_DEVICES", "SDL_GAMECONTROLLER_IGNORE_DEVICES_EXCEPT"];
    let set: Vec<String> = vars.iter().filter_map(|name| Some(format!("{name}={}", std::env::var(name).ok()?))).collect();
    let webkit = tauri::webview_version().unwrap_or_else(|e| e.to_string());
    format!(
        "start: Bounce House {} on {}, WebKitGTK {webkit}, game mode {}, {}",
        env!("CARGO_PKG_VERSION"),
        crate::alert::os_version(),
        if in_game_mode() { "on" } else { "off" },
        set.join(" ")
    )
}

/// The title of the document a webview shows, if it has one.
pub fn document_title<R: Runtime>(webview: &Webview<R>) -> Option<String> {
    ask(webview, imp::title).ok()?.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// The user agent a pane sends, or None where the webview's own already names
/// a current browser: WebView2 sends Edge's. A bare WKWebView's leaves out
/// `Version/… Safari/…`, and sites that look for it call the browser out of
/// date, so a Mac sends its Safari's, where only the version varies.
pub fn user_agent() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSBundle, NSString};
        let version = NSBundle::bundleWithPath(&NSString::from_str("/Applications/Safari.app"))
            .and_then(|safari| safari.objectForInfoDictionaryKey(&NSString::from_str("CFBundleShortVersionString")))
            .and_then(|version| version.downcast::<NSString>().ok())
            .map(|version| version.to_string())
            // What the oldest macOS the app runs on came with.
            .unwrap_or_else(|| "17.0".into());
        Some(format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15"))
    }
    #[cfg(not(target_os = "macos"))]
    None
}

#[cfg(windows)]
mod imp {
    use std::sync::{Arc, Mutex};

    use bounce_input::PointerEvent;
    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_10;
    use webview2_com::take_pwstr;
    use webview2_com::{AddScriptToExecuteOnDocumentCreatedCompletedHandler, BasicAuthenticationRequestedEventHandler};
    use windows_core::{HSTRING, Interface, PWSTR};

    use super::DocumentScript;

    pub fn replace(platform: &PlatformWebview, slot: &DocumentScript, js: &str) -> Result<(), String> {
        let fail = |e: windows_core::Error| e.to_string();
        let webview = unsafe { platform.controller().CoreWebView2() }.map_err(fail)?;
        let added = Arc::new(Mutex::new(None));
        let (adder, source, id) = (webview.clone(), HSTRING::from(js), added.clone());
        // Add before removing, so no document is created with neither. One
        // created with both keeps the first: the script does nothing where
        // `bounce` is already defined.
        AddScriptToExecuteOnDocumentCreatedCompletedHandler::wait_for_async_operation(
            Box::new(move |handler| unsafe { adder.AddScriptToExecuteOnDocumentCreated(&source, &handler).map_err(Into::into) }),
            Box::new(move |result, new_id| {
                *crate::problems::lock(&id) = Some(new_id);
                result
            }),
        )
        .map_err(|e| e.to_string())?;
        let new_id = crate::problems::lock(&added).take();
        if let Some(old) = std::mem::replace(&mut *crate::problems::lock(&slot.id), new_id) {
            unsafe { webview.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(old)) }.map_err(fail)?;
        }
        Ok(())
    }

    pub fn point(platform: &PlatformWebview, event: PointerEvent) {
        let (kind, x, y, rest) = match event {
            PointerEvent::Move { x, y, held: false } => ("mouseMoved", x, y, String::new()),
            PointerEvent::Move { x, y, held: true } => ("mouseMoved", x, y, r#","button":"left","buttons":1"#.into()),
            PointerEvent::Press { x, y, clicks } => ("mousePressed", x, y, format!(r#","button":"left","buttons":1,"clickCount":{clicks}"#)),
            PointerEvent::Release { x, y, clicks } => ("mouseReleased", x, y, format!(r#","button":"left","buttons":0,"clickCount":{clicks}"#)),
            PointerEvent::Scroll { x, y, dx, dy } => ("mouseWheel", x, y, format!(r#","deltaX":{dx},"deltaY":{dy}"#)),
        };
        let params = HSTRING::from(format!(r#"{{"type":"{kind}","x":{x},"y":{y}{rest}}}"#));
        // The webview has no input call of its own unless the app composes it.
        if let Ok(webview) = unsafe { platform.controller().CoreWebView2() } {
            let _ = unsafe { webview.CallDevToolsProtocolMethod(&HSTRING::from("Input.dispatchMouseEvent"), &params, None) };
        }
    }

    pub fn sign_in(platform: &PlatformWebview, realm: String, pass: String) -> windows_core::Result<()> {
        let (asked, pass) = (format!("realm=\"{realm}\""), HSTRING::from(pass));
        let answer = BasicAuthenticationRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            unsafe {
                let mut challenge = PWSTR::null();
                args.Challenge(&mut challenge)?;
                if take_pwstr(challenge).contains(&asked) {
                    let response = args.Response()?;
                    response.SetUserName(&pass)?;
                    response.SetPassword(&pass)?;
                }
            }
            Ok(())
        }));
        unsafe {
            let webview: ICoreWebView2_10 = platform.controller().CoreWebView2()?.cast()?;
            webview.add_BasicAuthenticationRequested(&answer, &mut 0)
        }
    }

    pub fn title(platform: &PlatformWebview) -> Option<String> {
        unsafe {
            let webview = platform.controller().CoreWebView2().ok()?;
            let mut title = PWSTR::null();
            webview.DocumentTitle(&mut title).ok()?;
            Some(take_pwstr(title))
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicIsize, Ordering};

    use bounce_input::PointerEvent;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::rc::Retained;
    use objc2::{ClassType, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::{NSCursor, NSEvent, NSEventModifierFlags, NSEventType, NSImageScaling, NSImageView, NSScreen, NSView};
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{CGEvent, CGScrollEventUnit};
    use objc2_foundation::{NSPoint, NSProcessInfo, NSRect, NSSize, NSString};
    use objc2_web_kit::{WKUserContentController, WKUserScript, WKUserScriptInjectionTime, WKWebView};
    use tauri::webview::PlatformWebview;

    use super::{Arrow, DocumentScript, SCRIPT_MARKER};

    /// How much larger than the system's pointer a pane's is, to be seen from a couch.
    const ARROW_SCALE: f64 = 1.5;

    define_class!(
        /// A pane's pointer, a view over its webview that no click lands on.
        #[unsafe(super(NSImageView))]
        #[thread_kind = MainThreadOnly]
        #[name = "BounceHousePointer"]
        struct PointerView;

        impl PointerView {
            #[unsafe(method(hitTest:))]
            fn hit_test(&self, _point: NSPoint) -> *mut NSView {
                std::ptr::null_mut()
            }
        }
    );

    pub fn has_keyboard(platform: &PlatformWebview) -> bool {
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        let Some(window) = webview.window() else { return true };
        window.firstResponder().and_then(|first| first.downcast::<NSView>().ok()).is_some_and(|view| view.isDescendantOf(webview))
    }

    pub fn round_corners(platform: &PlatformWebview, radius: f64) {
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        webview.setWantsLayer(true);
        // SAFETY: a CALayer's own setters, on the main thread.
        unsafe {
            let layer: Option<&AnyObject> = msg_send![webview, layer];
            let Some(layer) = layer else { return };
            let _: () = msg_send![layer, setCornerRadius: radius];
            let _: () = msg_send![layer, setMasksToBounds: true];
        }
    }

    pub fn draw_pointer(platform: &PlatformWebview, arrow: Option<Arrow>) {
        let Some(main) = MainThreadMarker::new() else { return };
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        let shown = webview.subviews().iter().find_map(|view| view.downcast::<PointerView>().ok());
        let Some(Arrow { x, y, held }) = arrow else {
            if let Some(view) = shown {
                view.removeFromSuperview();
            }
            return;
        };
        let cursor = NSCursor::arrowCursor();
        let view = shown.unwrap_or_else(|| {
            let image = cursor.image();
            let size = image.size();
            let size = NSSize::new(size.width * ARROW_SCALE, size.height * ARROW_SCALE);
            let view: Retained<PointerView> = unsafe { msg_send![PointerView::alloc(main), initWithFrame: NSRect::new(NSPoint::new(0.0, 0.0), size)] };
            view.setImage(Some(&image));
            view.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
            webview.addSubview(&view);
            view
        });
        let tip = cursor.hotSpot();
        let (left, top) = (x - tip.x * ARROW_SCALE, y - tip.y * ARROW_SCALE);
        let top = if webview.isFlipped() { top } else { webview.bounds().size.height - top - view.frame().size.height };
        view.setFrameOrigin(NSPoint::new(left, top));
        view.setAlphaValue(if held { 0.7 } else { 1.0 });
    }

    pub fn replace(platform: &PlatformWebview, _slot: &DocumentScript, js: &str) -> Result<(), String> {
        let main = MainThreadMarker::new().ok_or("not on the main thread")?;
        // WKUserContentController removes user scripts only all at once: take
        // the list, clear it, and put back every script but the one replaced,
        // in order, with the new one last. The list is live, so clearing the
        // controller empties it too: copy it first.
        unsafe {
            let controller = &*(platform.controller() as *const WKUserContentController);
            let scripts = controller.userScripts().to_vec();
            controller.removeAllUserScripts();
            for script in &scripts {
                if !script.source().to_string().starts_with(SCRIPT_MARKER) {
                    controller.addUserScript(script);
                }
            }
            let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
                WKUserScript::alloc(main),
                &NSString::from_str(js),
                WKUserScriptInjectionTime::AtDocumentStart,
                false,
            );
            controller.addUserScript(&script);
        }
        Ok(())
    }

    /// What `NSEvent.pressedMouseButtons` answers while a pointer's event is
    /// handed over, or `REAL` for the real mouse's.
    static BUTTONS: AtomicIsize = AtomicIsize::new(REAL);
    const REAL: isize = -1;

    /// WebKit fills in a page's `event.buttons` from the real mouse, not from
    /// the event, so a drag would look like a move with nothing held.
    fn answer_for_buttons() {
        type Buttons = unsafe extern "C-unwind" fn(&AnyClass, Sel) -> usize;
        static ORIGINAL: OnceLock<Option<Buttons>> = OnceLock::new();
        unsafe extern "C-unwind" fn buttons(class: &AnyClass, sel: Sel) -> usize {
            match BUTTONS.load(Ordering::Relaxed) {
                REAL => ORIGINAL.get().copied().flatten().map_or(0, |original| unsafe { original(class, sel) }),
                held => held as usize,
            }
        }
        ORIGINAL.get_or_init(|| {
            let method = NSEvent::class().class_method(sel!(pressedMouseButtons))?;
            // SAFETY: the replacement has the signature of the method.
            unsafe {
                let original = std::mem::transmute::<Imp, Buttons>(method.implementation());
                method.set_implementation(std::mem::transmute::<Buttons, Imp>(buttons));
                Some(original)
            }
        });
    }

    pub fn point(platform: &PlatformWebview, event: PointerEvent) {
        let Some(main) = MainThreadMarker::new() else { return };
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        let Some(window) = webview.window() else { return };
        answer_for_buttons();
        let place = |x: f64, y: f64| {
            let y = if webview.isFlipped() { y } else { webview.bounds().size.height - y };
            webview.convertPoint_toView(NSPoint::new(x, y), None)
        };
        let mouse = |kind: NSEventType, x: f64, y: f64, clicks: u32, pressure: f32| {
            NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                kind,
                place(x, y),
                NSEventModifierFlags::empty(),
                NSProcessInfo::processInfo().systemUptime(),
                window.windowNumber(),
                None,
                0,
                clicks as isize,
                pressure,
            )
        };
        let give = |buttons: isize, event: Option<Retained<NSEvent>>, to: fn(&WKWebView, &NSEvent)| {
            let Some(event) = event else { return };
            BUTTONS.store(buttons, Ordering::Relaxed);
            to(webview, &event);
            BUTTONS.store(REAL, Ordering::Relaxed);
        };
        match event {
            // A drag even when nothing is held: WKWebView takes a plain move
            // only from its own tracking area.
            PointerEvent::Move { x, y, held } => {
                give(held.into(), mouse(NSEventType::LeftMouseDragged, x, y, 0, held.into()), |w, e| w.mouseDragged(e));
            }
            PointerEvent::Press { x, y, clicks } => {
                give(1, mouse(NSEventType::LeftMouseDown, x, y, clicks, 1.0), |w, e| w.mouseDown(e));
            }
            PointerEvent::Release { x, y, clicks } => {
                give(0, mouse(NSEventType::LeftMouseUp, x, y, clicks, 0.0), |w, e| w.mouseUp(e));
            }
            PointerEvent::Scroll { x, y, dx, dy } => {
                let Some(event) = CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 2, -dy, -dx, 0) else { return };
                // The event belongs to no window, so its place on the screen,
                // measured from the top, is read as its place in the window.
                let at = place(x, y);
                let screen = NSScreen::screens(main).iter().next().map_or(0.0, |s| s.frame().size.height);
                CGEvent::set_location(Some(&event), CGPoint::new(at.x, screen - at.y));
                give(0, NSEvent::eventWithCGEvent(&event), |w, e| w.scrollWheel(e));
            }
        }
    }

    pub fn title(platform: &PlatformWebview) -> Option<String> {
        unsafe {
            let webview = &*(platform.inner() as *const WKWebView);
            webview.title().map(|title| title.to_string())
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn the_user_agent_names_a_safari_version() {
        let agent = super::user_agent().unwrap();
        let version = agent.split("Version/").nth(1).and_then(|rest| rest.strip_suffix(" Safari/605.1.15")).unwrap();
        assert!(version.split('.').next().unwrap().parse::<u32>().unwrap() >= 17, "{agent}");
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use bounce_input::PointerEvent;
    use gtk::glib::object::ObjectExt;
    use gtk::glib::translate::{IntoGlib, ToGlibPtr, ToGlibPtrMut};
    use gtk::prelude::{SeatExt, WidgetExt};
    use gtk::{gdk, glib};
    use tauri::webview::PlatformWebview;
    use webkit2gtk::{UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime, WebViewExt};

    use super::DocumentScript;

    /// Where a webview's script manager keeps the script now installed.
    const INSTALLED: &str = "bouncehouse-script";
    /// How far WebKitGTK scrolls for a delta of one, in logical pixels, in a
    /// webview this long that way: as GTK's own scrolled windows do.
    fn scroll_step(length: i32) -> f64 {
        f64::from(length.max(1)).powf(2.0 / 3.0)
    }

    pub fn replace(platform: &PlatformWebview, _slot: &DocumentScript, js: &str) -> Result<(), String> {
        let manager = platform.inner().user_content_manager().ok_or("the webview has no script manager")?;
        let script = UserScript::new(js, UserContentInjectedFrames::AllFrames, UserScriptInjectionTime::Start, &[], &[]);
        // Add before removing, so no document is created with neither. One
        // created with both keeps the first: the script does nothing where
        // `bounce` is already defined.
        manager.add_script(&script);
        // SAFETY: only this function uses the key, always with this type.
        let old = unsafe { manager.steal_data::<UserScript>(INSTALLED) };
        if let Some(old) = old {
            manager.remove_script(&old);
        }
        unsafe { manager.set_data(INSTALLED, script) };
        Ok(())
    }

    /// Hands the webview's widget the event GDK would for a mouse there.
    pub fn point(platform: &PlatformWebview, event: PointerEvent) {
        let webview = platform.inner();
        let Some(window) = webview.window() else { return };
        let Some(mouse) = webview.display().default_seat().and_then(|seat| seat.pointer()) else { return };
        let (kind, x, y) = match event {
            PointerEvent::Move { x, y, .. } => (gdk::EventType::MotionNotify, x, y),
            PointerEvent::Press { x, y, .. } => (gdk::EventType::ButtonPress, x, y),
            PointerEvent::Release { x, y, .. } => (gdk::EventType::ButtonRelease, x, y),
            PointerEvent::Scroll { x, y, .. } => (gdk::EventType::Scroll, x, y),
        };
        let (left, top) = window.root_coords(0, 0);
        let (x_root, y_root) = (f64::from(left) + x, f64::from(top) + y);
        // The clock a real event's time is on. WebKit counts clicks by it.
        let time = (glib::monotonic_time() / 1000) as u32;
        let (none, left_button) = (gdk::ModifierType::empty().into_glib(), gdk::ModifierType::BUTTON1_MASK.into_glib());
        let mut made = gdk::Event::new(kind);
        // SAFETY: `made` is of the kind whose fields are set, and owns the
        // reference to the window it is given.
        unsafe {
            let raw: *mut gdk::ffi::GdkEvent = made.to_glib_none_mut().0;
            (*raw).any.window = window.to_glib_full();
            match event {
                PointerEvent::Move { held, .. } => {
                    let to = &mut (*raw).motion;
                    (to.time, to.x, to.y, to.x_root, to.y_root) = (time, x, y, x_root, y_root);
                    to.state = if held { left_button } else { none };
                }
                PointerEvent::Press { .. } | PointerEvent::Release { .. } => {
                    let to = &mut (*raw).button;
                    (to.time, to.x, to.y, to.x_root, to.y_root) = (time, x, y, x_root, y_root);
                    to.button = 1;
                    // What was held just before the event.
                    to.state = if kind == gdk::EventType::ButtonRelease { left_button } else { none };
                }
                PointerEvent::Scroll { dx, dy, .. } => {
                    let to = &mut (*raw).scroll;
                    (to.time, to.x, to.y, to.x_root, to.y_root) = (time, x, y, x_root, y_root);
                    to.direction = gdk::ffi::GDK_SCROLL_SMOOTH;
                    (to.delta_x, to.delta_y) = (f64::from(dx) / scroll_step(webview.allocated_width()), f64::from(dy) / scroll_step(webview.allocated_height()));
                }
            }
        }
        made.set_device(Some(&mouse));
        webview.event(&made);
    }

    pub fn title(platform: &PlatformWebview) -> Option<String> {
        platform.inner().title().map(|title| title.to_string())
    }
}
