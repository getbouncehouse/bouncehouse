//! What Tauri has no API for, done on the webview's native handle: replacing a
//! document-start script after the webview exists, reading the page title,
//! hearing of an address that changes with no page load,
//! moving and drawing a mouse in one webview that is not the system's,
//! rounding a webview's corners, telling whether it has the keyboard, and the
//! user agent a pane sends, and what history records of a pane. Why the script and title are needed:
//! docs/specs/app-storage.rationale.md -> "Bridge"; the mouse:
//! docs/specs/gamepad-routing.rationale.md -> "Pointer mode".

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bounce_input::PointerEvent;
use tauri::webview::PlatformWebview;
use tauri::{Runtime, Url, Webview};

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

/// Hears a webview's new address, and whether it is loading a page.
type OnUrl = Box<dyn Fn(&Url, bool)>;

/// Tells of each change of one webview's address, `history.pushState`'s too,
/// for as long as this is kept: on a Mac it keeps the native webview, so the
/// webview itself must own it.
#[derive(Default)]
pub struct UrlWatch {
    #[cfg(target_os = "macos")]
    observer: Mutex<Option<imp::UrlObserver>>,
}

impl UrlWatch {
    /// Calls `f` on the main thread with each new address, and whether the
    /// webview is loading a page.
    pub fn start<R: Runtime>(self: &Arc<Self>, webview: &Webview<R>, f: impl Fn(&Url, bool) + Send + 'static) -> Result<(), String> {
        let watch = self.clone();
        ask(webview, move |platform| imp::watch_url(platform, &watch, Box::new(f)))?
    }
}

/// Whether a webview whose page is at `shown` and whose address became `url`
/// has a page there. A WKWebView gives the address of a page it is opening
/// before that page replaces the old one: that waits for the page load, unless
/// it is on the old page's origin, as every `history.pushState` is.
pub fn shows(shown: &str, url: &Url, loading: bool) -> bool {
    !loading || Url::parse(shown).is_ok_and(|shown| shown.origin() == url.origin())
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
#[cfg(any(windows, target_os = "macos"))]
pub fn has_keyboard<R: Runtime>(webview: &Webview<R>) -> bool {
    ask(webview, imp::has_keyboard).unwrap_or(true)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn has_keyboard<R: Runtime>(_: &Webview<R>) -> bool {
    true
}

/// Stops every sound a webview's page makes, or lets them on again. A Mac
/// pauses what plays too.
pub fn silence<R: Runtime>(webview: &Webview<R>, silent: bool) {
    #[cfg(any(windows, target_os = "macos"))]
    let _ = webview.with_webview(move |platform| imp::silence(&platform, silent));
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = (webview, silent);
}

/// Stops what a hidden webview's page does by itself, where the webview can,
/// until it is shown again.
pub fn freeze<R: Runtime>(webview: &Webview<R>) {
    #[cfg(windows)]
    let _ = webview.with_webview(|platform| imp::freeze(&platform));
    #[cfg(not(windows))]
    let _ = webview;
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
#[cfg(any(windows, target_os = "macos"))]
pub async fn erase_profile<R: Runtime>(app: &tauri::AppHandle<R>, id: [u8; 16]) -> Result<(), String> {
    app.remove_profile(id).await.map_err(|e| e.to_string())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub async fn erase_profile<R: Runtime>(_: &tauri::AppHandle<R>, _: [u8; 16]) -> Result<(), String> {
    Ok(())
}

/// The title of the document a webview shows, if it has one.
pub fn document_title<R: Runtime>(webview: &Webview<R>) -> Option<String> {
    ask(webview, imp::title).ok()?.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// How long a webview may take to say what it shows.
const SEE_WAIT: Duration = Duration::from_secs(2);

/// What history records of a webview, all read at one moment but the sound.
pub struct Seen {
    pub url: String,
    pub title: Option<String>,
    /// Whether keys typed now go to it.
    pub keyboard: bool,
    pub sound: bool,
}

/// What a webview shows now. None if it is gone, or does not answer.
pub fn see<R: Runtime>(webview: &Webview<R>) -> Option<Seen> {
    let (seen, see) = mpsc::channel();
    let (heard, hear) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let _ = seen.send(imp::see(&platform));
            imp::hear(&platform, heard);
        })
        .ok()?;
    let (url, title, keyboard) = see.recv_timeout(SEE_WAIT).ok()??;
    Some(Seen { url, title, keyboard, sound: hear.recv_timeout(SEE_WAIT).unwrap_or(false) })
}

/// Whether a window is the one in use. On Windows Tauri's own answer is no
/// while a webview in it has the keyboard.
pub fn in_front<R: Runtime>(window: &tauri::Window<R>) -> bool {
    #[cfg(windows)]
    return window.hwnd().is_ok_and(|hwnd| unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() } == hwnd);
    #[cfg(not(windows))]
    return window.is_focused().unwrap_or(false);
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
    use std::sync::mpsc::Sender;
    use std::sync::{Arc, Mutex};

    use bounce_input::PointerEvent;
    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_3, ICoreWebView2_8, ICoreWebView2_10};
    use webview2_com::take_pwstr;
    use webview2_com::{AddScriptToExecuteOnDocumentCreatedCompletedHandler, BasicAuthenticationRequestedEventHandler, SourceChangedEventHandler, TrySuspendCompletedHandler};
    use windows_core::{HSTRING, Interface, PWSTR};
    use tauri::Url;

    use super::{DocumentScript, OnUrl, UrlWatch};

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

    pub fn watch_url(platform: &PlatformWebview, _: &UrlWatch, f: OnUrl) -> Result<(), String> {
        let changed = SourceChangedEventHandler::create(Box::new(move |webview, _| {
            let Some(webview) = webview else { return Ok(()) };
            let mut source = PWSTR::null();
            unsafe { webview.Source(&mut source)? };
            if let Ok(url) = Url::parse(&take_pwstr(source)) {
                // `Source` changes only once the new page has replaced the old.
                f(&url, false);
            }
            Ok(())
        }));
        unsafe { platform.controller().CoreWebView2().and_then(|webview| webview.add_SourceChanged(&changed, &mut 0)) }.map_err(|e| e.to_string())
    }

    pub fn see(platform: &PlatformWebview) -> Option<(String, Option<String>, bool)> {
        let mut url = PWSTR::null();
        unsafe { platform.controller().CoreWebView2().ok()?.Source(&mut url).ok()? };
        Some((take_pwstr(url), title(platform), has_keyboard(platform)))
    }

    pub fn has_keyboard(platform: &PlatformWebview) -> bool {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{GUITHREADINFO, GetGUIThreadInfo, IsChild};
        let mut parent = HWND::default();
        let mut front = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        // The focus is in a window of WebView2's own process, under the one it was given here.
        unsafe { platform.controller().ParentWindow(&mut parent).is_ok() && GetGUIThreadInfo(0, &mut front).is_ok() && IsChild(parent, front.hwndFocus).as_bool() }
    }

    pub fn silence(platform: &PlatformWebview, silent: bool) {
        let _ = unsafe { platform.controller().CoreWebView2().and_then(|webview| webview.cast::<ICoreWebView2_8>()).and_then(|webview| webview.SetIsMuted(silent)) };
    }

    /// Showing it again resumes it.
    pub fn freeze(platform: &PlatformWebview) {
        let done = TrySuspendCompletedHandler::create(Box::new(|result, frozen| {
            if result.is_err() || !frozen {
                crate::problems::log("limits: a covered page was not suspended, and runs on, silent and hidden");
            }
            Ok(())
        }));
        let _ = unsafe { platform.controller().CoreWebView2().and_then(|webview| webview.cast::<ICoreWebView2_3>()).and_then(|webview| webview.TrySuspend(&done)) };
    }

    /// Says whether the page makes a sound, by an element or by Web Audio.
    pub fn hear(platform: &PlatformWebview, heard: Sender<bool>) {
        let mut playing = windows_core::BOOL(0);
        let asked = unsafe { platform.controller().CoreWebView2().and_then(|webview| webview.cast::<ICoreWebView2_8>()).and_then(|webview| webview.IsDocumentPlayingAudio(&mut playing)) };
        let _ = heard.send(asked.is_ok() && playing.as_bool());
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
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::mpsc::Sender;

    use bounce_input::PointerEvent;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::rc::Retained;
    use dispatch2::MainThreadBound;
    use objc2::{ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::{NSCursor, NSEvent, NSEventModifierFlags, NSEventType, NSImageScaling, NSImageView, NSScreen, NSView};
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{CGEvent, CGScrollEventUnit};
    use objc2_foundation::{NSKeyValueObservingOptions, NSObject, NSObjectNSKeyValueObserverRegistration, NSPoint, NSProcessInfo, NSRect, NSSize, NSString, ns_string};
    use objc2_web_kit::{WKUserContentController, WKUserScript, WKMediaPlaybackState, WKUserScriptInjectionTime, WKWebView};
    use tauri::Url;
    use tauri::webview::PlatformWebview;

    use super::{Arrow, DocumentScript, OnUrl, SCRIPT_MARKER, UrlWatch};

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

    pub struct WatcherIvars {
        webview: Retained<WKWebView>,
        f: OnUrl,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "BounceHouseUrlWatcher"]
        #[ivars = WatcherIvars]
        struct UrlWatcher;

        impl UrlWatcher {
            #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
            fn observe(&self, _path: Option<&NSString>, _of: Option<&AnyObject>, _change: Option<&AnyObject>, _context: *mut c_void) {
                let WatcherIvars { webview, f } = self.ivars();
                let (url, loading) = unsafe { (webview.URL(), webview.isLoading()) };
                if let Some(url) = url.and_then(|url| url.absoluteString()).and_then(|url| Url::parse(&url.to_string()).ok()) {
                    f(&url, loading);
                }
            }
        }
    );

    /// Stops watching when it is dropped, on the main thread.
    pub struct UrlObserver(#[allow(dead_code)] MainThreadBound<Watching>);

    struct Watching(Retained<UrlWatcher>);

    impl Drop for Watching {
        fn drop(&mut self) {
            unsafe { self.0.ivars().webview.removeObserver_forKeyPath(&self.0, ns_string!("URL")) };
        }
    }

    pub fn watch_url(platform: &PlatformWebview, watch: &UrlWatch, f: OnUrl) -> Result<(), String> {
        let main = MainThreadMarker::new().ok_or("not on the main thread")?;
        let webview = unsafe { Retained::retain(platform.inner() as *mut WKWebView) }.ok_or("no webview")?;
        let watcher = UrlWatcher::alloc(main).set_ivars(WatcherIvars { webview, f });
        let watcher: Retained<UrlWatcher> = unsafe { msg_send![super(watcher), init] };
        // SAFETY: `Watching` removes the observer before it goes.
        unsafe {
            watcher.ivars().webview.addObserver_forKeyPath_options_context(&watcher, ns_string!("URL"), NSKeyValueObservingOptions::New, std::ptr::null_mut());
        }
        *crate::problems::lock(&watch.observer) = Some(UrlObserver(MainThreadBound::new(Watching(watcher), main)));
        Ok(())
    }

    pub fn has_keyboard(platform: &PlatformWebview) -> bool {
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        let Some(window) = webview.window() else { return true };
        window.firstResponder().and_then(|first| first.downcast::<NSView>().ok()).is_some_and(|view| view.isDescendantOf(webview))
    }

    pub fn silence(platform: &PlatformWebview, silent: bool) {
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        unsafe { webview.setAllMediaPlaybackSuspended_completionHandler(silent, None) };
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

    pub fn see(platform: &PlatformWebview) -> Option<(String, Option<String>, bool)> {
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        let url = unsafe { webview.URL() }.and_then(|url| url.absoluteString())?;
        // As the address is kept: in the `url` crate's spelling.
        let url = Url::parse(&url.to_string()).ok()?.to_string();
        Some((url, title(platform), has_keyboard(platform)))
    }

    /// Says whether the page plays anything, once WebKit has answered.
    pub fn hear(platform: &PlatformWebview, heard: Sender<bool>) {
        let webview = unsafe { &*(platform.inner() as *const WKWebView) };
        let answer = block2::RcBlock::new(move |state: WKMediaPlaybackState| {
            let _ = heard.send(state == WKMediaPlaybackState::Playing);
        });
        unsafe { webview.requestMediaPlaybackStateWithCompletionHandler(&answer) };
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

#[cfg(test)]
mod url_tests {
    use super::*;

    #[test]
    fn an_address_still_loading_counts_only_on_the_page_s_own_origin() {
        let url = |url: &str| Url::parse(url).unwrap();
        let page = "https://game.example/play/";
        assert!(shows(page, &url("https://game.example/lobby"), false));
        assert!(shows(page, &url("https://game.example/lobby"), true));
        assert!(!shows(page, &url("https://bank.example/"), true));
        assert!(shows(page, &url("https://bank.example/"), false));
        assert!(!shows("", &url("https://bank.example/"), true));
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use tauri::Url;
    use tauri::webview::PlatformWebview;

    use super::{DocumentScript, OnUrl, UrlWatch};

    pub fn watch_url(_: &PlatformWebview, _: &UrlWatch, _: OnUrl) -> Result<(), String> {
        Err("no word of address changes on this platform".into())
    }

    pub fn replace(_: &PlatformWebview, _: &DocumentScript, _: &str) -> Result<(), String> {
        Err("no document-start scripts on this platform".into())
    }

    pub fn point(_: &PlatformWebview, _: bounce_input::PointerEvent) {}

    pub fn see(_: &PlatformWebview) -> Option<(String, Option<String>, bool)> {
        None
    }

    pub fn hear(_: &PlatformWebview, _: std::sync::mpsc::Sender<bool>) {}

    pub fn title(_: &PlatformWebview) -> Option<String> {
        None
    }
}
