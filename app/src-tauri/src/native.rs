//! What Tauri has no API for, done on the webview's native handle: replacing a
//! document-start script after the webview exists, and reading the page title.
//! Why each is needed: docs/specs/app-storage.rationale.md -> "Bridge".

use std::sync::mpsc;
use std::sync::{Arc, Mutex};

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
        let (done, wait) = mpsc::channel();
        webview
            .with_webview(move |platform| {
                let _ = done.send(imp::replace(&platform, &slot, &js));
            })
            .map_err(|e| e.to_string())?;
        wait.recv().map_err(|e| e.to_string())?
    }
}

/// The title of the document a webview shows, if it has one.
pub fn document_title<R: Runtime>(webview: &Webview<R>) -> Option<String> {
    let (done, wait) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let _ = done.send(imp::title(&platform));
        })
        .ok()?;
    wait.recv().ok()?.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

#[cfg(windows)]
mod imp {
    use std::sync::{Arc, Mutex};

    use tauri::webview::PlatformWebview;
    use webview2_com::AddScriptToExecuteOnDocumentCreatedCompletedHandler;
    use webview2_com::take_pwstr;
    use windows_core::{HSTRING, PWSTR};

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
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_foundation::NSString;
    use objc2_web_kit::{WKUserContentController, WKUserScript, WKUserScriptInjectionTime, WKWebView};
    use tauri::webview::PlatformWebview;

    use super::{DocumentScript, SCRIPT_MARKER};

    pub fn replace(platform: &PlatformWebview, _slot: &DocumentScript, js: &str) -> Result<(), String> {
        let main = MainThreadMarker::new().ok_or("not on the main thread")?;
        // WKUserContentController removes user scripts only all at once: take
        // the list, clear it, and put back every script but the one replaced,
        // in order, with the new one last.
        unsafe {
            let controller = &*(platform.controller() as *const WKUserContentController);
            let scripts = controller.userScripts();
            controller.removeAllUserScripts();
            for script in scripts.iter() {
                if !script.source().to_string().starts_with(SCRIPT_MARKER) {
                    controller.addUserScript(&script);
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

    pub fn title(platform: &PlatformWebview) -> Option<String> {
        unsafe {
            let webview = &*(platform.inner() as *const WKWebView);
            webview.title().map(|title| title.to_string())
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use tauri::webview::PlatformWebview;

    use super::DocumentScript;

    pub fn replace(_: &PlatformWebview, _: &DocumentScript, _: &str) -> Result<(), String> {
        Err("no document-start scripts on this platform".into())
    }

    pub fn title(_: &PlatformWebview) -> Option<String> {
        None
    }
}
