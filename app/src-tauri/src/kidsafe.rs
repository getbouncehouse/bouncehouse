//! Kid safe on a Mac: a proxy (`bounce_kidsafe`) for each profile that a pane
//! has been on, which the pane's webview is told to use when it is built, and
//! which kid safe is switched at. Contract: docs/specs/kid-safe.md.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use bounce_kidsafe::{Filter, Switch, Why};
use tauri::Url;

use crate::problems::{forced, lock, log};

/// Where nothing listens: a pane told to use it loads no page.
const NOWHERE: &str = "http://127.0.0.1:9";
/// The app's page a pane shows in place of a site that is blocked.
const BLOCKED_PAGE: &str = "blocked.html";

/// Each profile's proxy, by its ID, from the first pane opened on it.
#[derive(Default)]
pub struct Proxies {
    running: Mutex<HashMap<String, (Url, Switch)>>,
    /// One for all, so each site is asked about once.
    filter: Mutex<Option<Arc<Filter>>>,
}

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
