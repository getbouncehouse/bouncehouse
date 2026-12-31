//! What the app shows when it has no toolbar to show a problem in: a native
//! message box, from which a parent can open the issue search and copy the
//! details. Also the system browser for that search, and the OS version.
//! Contract: docs/specs/startup.md.

use std::sync::OnceLock;

use crate::problems::{self, Problem};

/// Shows a problem in a native message box and returns once it is closed.
/// Runs the box on a thread of its own, so a window on the calling thread is
/// never pumped from inside it, except on Linux, where GTK has only one thread.
pub fn show(problem: &Problem) {
    if cfg!(target_os = "linux") {
        return imp::show(problem);
    }
    let problem = problem.clone();
    let _ = std::thread::Builder::new().name("alert".into()).spawn(move || imp::show(&problem)).map(|thread| thread.join());
}

/// Shows a problem without waiting for the box to close.
pub fn show_in_background(problem: Problem) {
    let _ = std::thread::Builder::new().name("alert".into()).spawn(move || imp::show(&problem));
}

/// Shows a problem nothing is left to work around, then ends the app.
pub fn fatal(problem: &Problem) -> ! {
    show(problem);
    std::process::exit(1)
}

/// Opens `url` in the system browser.
pub fn open_url(url: &str) -> Result<(), String> {
    imp::open_url(url)
}

/// Puts `text` on the system clipboard.
pub fn copy(text: &str) -> Result<(), String> {
    imp::copy(text)
}

/// The OS and its version, as an issue needs it.
pub fn os_version() -> String {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION.get_or_init(imp::os_version).clone()
}

fn caption(problem: &Problem) -> &'static str {
    if problem.code.fatal() { "Bounce House couldn't start" } else { "Bounce House: something isn't working" }
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    use super::{Problem, caption, problems};

    const MB_YESNO: u32 = 0x4;
    const MB_ICONERROR: u32 = 0x10;
    const MB_ICONWARNING: u32 = 0x30;
    const MB_SETFOREGROUND: u32 = 0x1_0000;
    const MB_TOPMOST: u32 = 0x4_0000;
    const IDYES: i32 = 6;
    const SW_SHOWNORMAL: i32 = 1;

    #[repr(C)]
    struct OsVersionInfo {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x2;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(hwnd: *mut c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, memory: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(memory: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(memory: *mut c_void) -> i32;
        fn GlobalFree(memory: *mut c_void) -> *mut c_void;
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(hwnd: *mut c_void, op: *const u16, file: *const u16, params: *const u16, dir: *const u16, show: i32) -> isize;
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(info: *mut OsVersionInfo) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain([0]).collect()
    }

    /// A Windows message box copies its whole text on Ctrl+C.
    pub fn show(problem: &Problem) {
        let text = format!("{}\n\nPress Ctrl+C to copy this message. Open the issue search now?", problem.text());
        let icon = if problem.code.fatal() { MB_ICONERROR } else { MB_ICONWARNING };
        let (text, title) = (wide(&text), wide(caption(problem)));
        let answer = unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_YESNO | icon | MB_SETFOREGROUND | MB_TOPMOST) };
        if answer == IDYES
            && let Err(e) = open_url(&problem.search)
        {
            problems::log(&format!("alert: the issue search did not open: {e}"));
        }
    }

    pub fn copy(text: &str) -> Result<(), String> {
        let text = wide(text);
        // Another app may hold the clipboard for a moment.
        let opened = (0..10).any(|_| unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            false
        });
        if !opened {
            return Err(format!("the clipboard is busy: {}", std::io::Error::last_os_error()));
        }
        let result = unsafe {
            let memory = GlobalAlloc(GMEM_MOVEABLE, text.len() * 2);
            let target = if memory.is_null() { std::ptr::null_mut() } else { GlobalLock(memory) };
            if target.is_null() {
                Err(format!("no memory for the clipboard: {}", std::io::Error::last_os_error()))
            } else {
                std::ptr::copy_nonoverlapping(text.as_ptr(), target.cast::<u16>(), text.len());
                GlobalUnlock(memory);
                EmptyClipboard();
                // The clipboard owns the memory once this succeeds.
                if SetClipboardData(CF_UNICODETEXT, memory).is_null() {
                    let e = std::io::Error::last_os_error();
                    GlobalFree(memory);
                    Err(format!("the clipboard refused the text: {e}"))
                } else {
                    Ok(())
                }
            }
        };
        unsafe { CloseClipboard() };
        result
    }

    pub fn open_url(url: &str) -> Result<(), String> {
        let (op, file) = (wide("open"), wide(url));
        let done = unsafe { ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
        if done > 32 { Ok(()) } else { Err(format!("ShellExecute returned {done}")) }
    }

    pub fn os_version() -> String {
        let mut info = OsVersionInfo { size: size_of::<OsVersionInfo>() as u32, major: 0, minor: 0, build: 0, platform: 0, service_pack: [0; 128] };
        if unsafe { RtlGetVersion(&mut info) } == 0 {
            format!("Windows {}.{}.{}", info.major, info.minor, info.build)
        } else {
            "Windows, version unknown".into()
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::io::Write;
    use std::process::{Command, Stdio};

    use super::{Problem, caption, problems};

    const COPY: &str = "Copy details";
    const SEARCH: &str = "Search issues";

    /// An alert through `osascript`, which needs no main thread and no app
    /// object, with buttons to copy the details and to open the search. It
    /// comes back after either, until it is closed with OK.
    pub fn show(problem: &Problem) {
        let message = format!("{}\n\n{}\n\n{}", problem.body, problem.what_to_do(), problem.details);
        let title = format!("{} {}", caption(problem), problem.title);
        let script = [
            "on run argv",
            "display alert (item 1 of argv) message (item 2 of argv) as critical buttons {\"Copy details\", \"Search issues\", \"OK\"} default button \"OK\"",
            "return button returned of result",
            "end run",
        ];
        for _ in 0..10 {
            let mut command = Command::new("osascript");
            for line in script {
                command.args(["-e", line]);
            }
            let answer = match command.args([&title, &message]).output() {
                Ok(out) => String::from_utf8_lossy(&out.stdout).trim().to_string(),
                Err(e) => {
                    problems::log(&format!("alert: osascript did not run: {e}"));
                    return;
                }
            };
            let done = match answer.as_str() {
                COPY => copy(&problem.details),
                SEARCH => open_url(&problem.search),
                _ => return,
            };
            if let Err(e) = done {
                problems::log(&format!("alert: {answer} failed: {e}"));
            }
        }
    }

    pub fn copy(text: &str) -> Result<(), String> {
        let mut pbcopy = Command::new("pbcopy").stdin(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        pbcopy.stdin.take().ok_or("no stdin")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        pbcopy.wait().map(drop).map_err(|e| e.to_string())
    }

    pub fn open_url(url: &str) -> Result<(), String> {
        Command::new("open").arg(url).status().map_err(|e| e.to_string()).and_then(|s| if s.success() { Ok(()) } else { Err(s.to_string()) })
    }

    pub fn os_version() -> String {
        match Command::new("sw_vers").arg("-productVersion").output() {
            Ok(out) if out.status.success() => format!("macOS {}", String::from_utf8_lossy(&out.stdout).trim()),
            _ => "macOS, version unknown".into(),
        }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::process::Command;
    use std::sync::mpsc;

    use gtk::prelude::{DialogExt, GtkWindowExt, WidgetExtManual};
    use gtk::{ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType, glib};

    use super::{Problem, caption, problems};

    const COPY: ResponseType = ResponseType::Other(1);
    const SEARCH: ResponseType = ResponseType::Other(2);

    /// Runs `f` on the thread GTK is on and returns what it answers. That
    /// thread is the main one, which must not be waiting for the caller.
    fn on_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        if gtk::is_initialized_main_thread() {
            return Some(f());
        }
        if !gtk::is_initialized() {
            return None;
        }
        let (done, wait) = mpsc::channel();
        glib::MainContext::default().invoke(move || {
            let _ = done.send(f());
        });
        wait.recv().ok()
    }

    /// A GTK message box with buttons to copy the details and to open the
    /// search. It comes back after either, until it is closed with OK.
    pub fn show(problem: &Problem) {
        let boxed = problem.clone();
        // With no GTK there is no display to show it on. It is in the log.
        if (!gtk::is_initialized() && gtk::init().is_err()) || on_main(move || ask(&boxed)).is_none() {
            eprintln!("{}\n\n{}", caption(problem), problem.text());
        }
    }

    fn ask(problem: &Problem) {
        let dialog = MessageDialog::new(None::<&gtk::Window>, DialogFlags::MODAL, MessageType::Error, ButtonsType::None, &problem.text());
        dialog.set_title(caption(problem));
        dialog.set_keep_above(true);
        dialog.add_button("Copy details", COPY);
        dialog.add_button("Search issues", SEARCH);
        dialog.add_button("OK", ResponseType::Ok);
        dialog.set_default_response(ResponseType::Ok);
        loop {
            let answer = dialog.run();
            let done = match answer {
                COPY => copy(&problem.details),
                SEARCH => open_url(&problem.search),
                _ => break,
            };
            if let Err(e) = done {
                problems::log(&format!("alert: {answer:?} failed: {e}"));
            }
        }
        // SAFETY: nothing else holds the dialog.
        unsafe { dialog.destroy() };
    }

    pub fn copy(text: &str) -> Result<(), String> {
        let text = text.to_string();
        on_main(move || gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text(&text)).ok_or_else(|| "no display".into())
    }

    /// In a Flatpak, `xdg-open` asks the desktop to.
    pub fn open_url(url: &str) -> Result<(), String> {
        Command::new("xdg-open").arg(url).status().map_err(|e| e.to_string()).and_then(|s| if s.success() { Ok(()) } else { Err(s.to_string()) })
    }

    /// A Flatpak's own `/etc/os-release` names its runtime, not the system.
    pub fn os_version() -> String {
        let name = |path: &str| {
            let text = std::fs::read_to_string(path).ok()?;
            let line = text.lines().find_map(|line| line.strip_prefix("PRETTY_NAME="))?;
            Some(line.trim_matches(['"', '\'']).to_string())
        };
        match name("/run/host/os-release") {
            Some(host) => format!("{host}, in Flatpak"),
            None => name("/etc/os-release").unwrap_or_else(|| "Linux, version unknown".into()),
        }
    }
}
