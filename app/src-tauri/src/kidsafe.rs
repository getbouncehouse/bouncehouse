//! Kid safe's proxy (`bounce_kidsafe`), which every pane's webview is told to
//! use when it is built, and which kid safe is switched at: on a Mac one for
//! each profile that a pane has been on, on Windows one that each profile
//! signs in to. Contract: docs/specs/kid-safe.md.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[cfg(target_os = "macos")]
use bounce_kidsafe::Filter;
use bounce_kidsafe::{Switch, Why};
use tauri::Url;

use crate::problems::{forced, lock, log};

/// Where nothing listens: a pane told to use it loads no page.
const NOWHERE: &str = "http://127.0.0.1:9";
/// The app's page a pane shows in place of a site that is blocked.
const BLOCKED_PAGE: &str = "blocked.html";

#[cfg(windows)]
pub use shared::Proxies;

/// WebView2 takes a proxy for its whole browser process, and none for a
/// profile. So one proxy serves every webview, and asks each connection to
/// sign in: a pane's webview answers with its profile's pass, which the
/// browser then sends for that profile alone.
#[cfg(windows)]
mod shared {
    use std::sync::OnceLock;

    use bounce_kidsafe::{Filter, Profiles};

    use super::*;

    #[derive(Default)]
    pub struct Proxies {
        started: OnceLock<(Url, Result<Proxy, String>)>,
        /// Each profile's pass and switch, by its ID, from the first pane opened on it.
        passes: Mutex<HashMap<String, (String, Switch)>>,
    }

    struct Proxy {
        realm: String,
        profiles: Arc<Profiles>,
    }

    /// What a profile's webviews sign in to the proxy with.
    pub struct Login {
        /// Names the proxy, and nothing a site can know: a site that asks for
        /// a password under another name gets no pass.
        pub realm: String,
        pub pass: String,
    }

    impl Proxies {
        /// The proxy's address, which every webview of the app must be given,
        /// the toolbar's too: WebView2 opens none whose browser arguments
        /// differ from those of one already open. So it is settled once, and
        /// a proxy that won't start stays where nothing listens.
        pub fn address(&self) -> Url {
            self.started().0.clone()
        }

        /// A profile's sign-in, with kid safe on or off, and `on_blocked`
        /// called for each connection it is refused. An error is why the
        /// proxy didn't start.
        pub fn login(&self, profile: &str, on: bool, on_blocked: impl Fn(&str, Why) + Send + Sync + 'static) -> Result<Login, String> {
            let proxy = self.started().1.as_ref().map_err(Clone::clone)?;
            let mut passes = lock(&self.passes);
            let (pass, switch) = passes.entry(profile.to_string()).or_insert_with(|| {
                let (pass, switch) = (bounce_store::new_id(), Switch::new(on));
                proxy.profiles.add(&pass, &switch, Arc::new(on_blocked));
                (pass, switch)
            });
            switch.set(on);
            Ok(Login { realm: proxy.realm.clone(), pass: pass.clone() })
        }

        /// Turns kid safe on or off for a profile, ending the connections it has open.
        pub fn set(&self, profile: &str, on: bool) {
            if let Some((_, switch)) = lock(&self.passes).get(profile) {
                switch.set(on);
            }
        }

        fn started(&self) -> &(Url, Result<Proxy, String>) {
            self.started.get_or_init(|| match start() {
                Ok((url, proxy)) => (url, Ok(proxy)),
                Err(e) => (NOWHERE.parse().expect("a valid address"), Err(e)),
            })
        }
    }

    fn start() -> Result<(Url, Proxy), String> {
        forced("kid-safe")?;
        let filter = Arc::new(Filter::new()?);
        let listener = bounce_kidsafe::bind().map_err(|e| e.to_string())?;
        let address = listener.local_addr().map_err(|e| e.to_string())?;
        let url = format!("http://{address}").parse().map_err(|e| format!("{e}"))?;
        let proxy = Proxy { realm: bounce_store::new_id(), profiles: Arc::default() };
        let serving = bounce_kidsafe::serve_shared(listener, proxy.realm.clone(), proxy.profiles.clone(), filter);
        tauri::async_runtime::spawn(async {
            if let Err(e) = serving.await {
                log(&format!("kid safe: the proxy stopped: {e}"));
            }
        });
        Ok((url, proxy))
    }
}

/// Each profile's proxy, by its ID, from the first pane opened on it.
#[cfg(target_os = "macos")]
#[derive(Default)]
pub struct Proxies {
    running: Mutex<HashMap<String, (Url, Switch)>>,
    /// One for all, so each site is asked about once.
    filter: Mutex<Option<Arc<Filter>>>,
}

#[cfg(target_os = "macos")]
impl Proxies {
    /// The address of a profile's proxy, started if it isn't running, which
    /// then calls `on_blocked` for each connection it refuses. When it won't
    /// start, where nothing listens, and why: a pane never goes around it.
    pub fn address(&self, profile: &str, on: bool, on_blocked: impl Fn(&str, Why) + Send + Sync + 'static) -> (Url, Result<(), String>) {
        let mut running = lock(&self.running);
        if let Some((url, switch)) = running.get(profile) {
            switch.set(on);
            return (url.clone(), Ok(()));
        }
        match self.start(on, on_blocked) {
            Ok((url, switch)) => {
                running.insert(profile.to_string(), (url.clone(), switch));
                (url, Ok(()))
            }
            Err(e) => (NOWHERE.parse().expect("a valid address"), Err(e)),
        }
    }

    /// Turns kid safe on or off for a profile, ending the connections it has open.
    pub fn set(&self, profile: &str, on: bool) {
        if let Some((_, switch)) = lock(&self.running).get(profile) {
            switch.set(on);
        }
    }

    fn start(&self, on: bool, on_blocked: impl Fn(&str, Why) + Send + Sync + 'static) -> Result<(Url, Switch), String> {
        forced("kid-safe")?;
        let mut filter = lock(&self.filter);
        let filter = match &*filter {
            Some(filter) => filter.clone(),
            None => filter.insert(Arc::new(Filter::new()?)).clone(),
        };
        let listener = bounce_kidsafe::bind().map_err(|e| e.to_string())?;
        let address = listener.local_addr().map_err(|e| e.to_string())?;
        let url = format!("http://{address}").parse().map_err(|e| format!("{e}"))?;
        allow_many_connections();
        let switch = Switch::new(on);
        let serving = bounce_kidsafe::serve(listener, &switch, filter, Arc::new(on_blocked));
        tauri::async_runtime::spawn(async {
            if let Err(e) = serving.await {
                log(&format!("kid safe: a proxy stopped: {e}"));
            }
        });
        Ok((url, switch))
    }
}

/// The page that says a site is blocked, and why. `app` is where the app's
/// own pages are.
pub fn blocked_page(app: &Url, site: &Url, why: Why) -> Option<Url> {
    let mut page = app.join(BLOCKED_PAGE).ok()?;
    page.query_pairs_mut().append_pair("why", why.name()).append_pair("to", site.as_str());
    Some(page)
}

/// The site that a pane showing the blocked page was opening. None for any
/// other page.
pub fn blocked_site(app: &Url, page: &Url) -> Option<Url> {
    let ours = app.join(BLOCKED_PAGE).ok()?;
    if (page.scheme(), page.host(), page.port(), page.path()) != (ours.scheme(), ours.host(), ours.port(), ours.path()) {
        return None;
    }
    let site: Url = page.query_pairs().find(|(name, _)| name == "to")?.1.parse().ok()?;
    matches!(site.scheme(), "http" | "https").then_some(site)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_blocked_page_names_a_blocked_site() {
        let url = |s: &str| s.parse::<Url>().unwrap();
        let (app, site) = (url("tauri://localhost"), url("https://a.example/x?y=1&z=2"));
        assert_eq!(blocked_site(&app, &blocked_page(&app, &site, Why::Filter).unwrap()), Some(site));
        for other in ["tauri://localhost/padtest.html?to=https://a.example/", "https://b.example/blocked.html?to=https://a.example/", "tauri://localhost/blocked.html?to=javascript:1", "tauri://localhost/blocked.html"] {
            assert_eq!(blocked_site(&app, &url(other)), None, "{other}");
        }
    }
}

/// An app opened from the Finder may have 256 files open, and each connection
/// a page makes now takes two of them: four panes of games use that up.
#[cfg(target_os = "macos")]
fn allow_many_connections() {
    const FILES: libc::rlim_t = 10_240;
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: both calls read or fill the struct they are given, on this stack.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) == 0 && limit.rlim_cur < FILES {
            limit.rlim_cur = FILES.min(limit.rlim_max);
            libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
        }
    }
}
