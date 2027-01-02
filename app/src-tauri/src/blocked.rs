//! Keeps a child's panes to what they may open: checks each address a pane
//! goes to against the family's rules, shows the app's blocked page in place
//! of one that is not allowed, and records it. No address, place or message
//! is ever logged. Contract: docs/specs/family-data.md -> "Blocked pages".

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bounce_core::Pane;
use bounce_history::{Page, Toward};
use bounce_rules::Answer;
use bounce_store::{BlockedPage, Reason};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, Url, Webview};

use crate::problems::{lock, log, read};
use crate::{Shared, is_own_page, own_pages};

/// The app's page a pane shows in place of one that is blocked.
const PAGE: &str = "blocked.html";
/// What the page is told when it was the family's rules. Kid safe's reasons
/// are `bounce_kidsafe::Why`'s names.
const UNNAMED: &str = "unnamed";
const BLOCK: &str = "block";
/// One attempt may be refused several times over, a redirect or a connection at a time.
const ONE_ATTEMPT: Duration = Duration::from_secs(2);

#[derive(Default)]
pub struct Blocking {
    panes: Mutex<[InPane; Pane::COUNT]>,
}

#[derive(Default)]
struct InPane {
    /// The activity the child there is in, by the family's number for it.
    activity: Option<i64>,
    last: Option<(Url, Instant)>,
}

/// The page that says `site` is blocked, and why. `own` is where the app's own pages are.
pub fn page(own: &Url, site: &Url, why: &str) -> Option<Url> {
    let mut page = own.join(PAGE).ok()?;
    page.query_pairs_mut().append_pair("why", why).append_pair("to", site.as_str());
    Some(page)
}

/// The site that a pane showing the blocked page was opening, and why it did
/// not. None for any other page.
fn parts(own: &Url, page: &Url) -> Option<(Url, String)> {
    let ours = own.join(PAGE).ok()?;
    if !is_own_page(own, page) || page.path() != ours.path() {
        return None;
    }
    let of = |wanted: &str| page.query_pairs().find(|(name, _)| name == wanted).map(|(_, value)| value.into_owned());
    let site: Url = of("to")?.parse().ok()?;
    matches!(site.scheme(), "http" | "https").then(|| (site, of("why").unwrap_or_default()))
}

/// The site that `page` says is blocked, if it is the app's page for that.
pub fn site<R: Runtime>(app: &AppHandle<R>, page: &Url) -> Option<Url> {
    Some(parts(&own_pages(app)?, page)?.0)
}

/// Why the family's rules keep the child in a pane from `url`. None: they don't.
fn refusal(shared: &Shared, own: &Url, pane: Pane, url: &Url) -> Option<Reason> {
    if is_own_page(own, url) {
        return None;
    }
    let directory = read(&shared.storage.directory);
    let (mode, rules) = directory.rules(pane)?;
    match rules.decide(*mode, url) {
        Answer::Open => None,
        Answer::Unnamed => Some(Reason::Unnamed),
        Answer::Blocked(block) => Some(Reason::Block(block.id)),
    }
}

/// What the blocked page is told of a rule's reason.
fn said(reason: Reason) -> &'static str {
    if reason == Reason::Unnamed { UNNAMED } else { BLOCK }
}

/// The page to show in a pane in place of `url`, if the child there may not
/// open it, which is then recorded.
pub fn instead_of<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>, pane: Pane, url: &Url) -> Option<Url> {
    let own = own_pages(app)?;
    let reason = refusal(shared, &own, pane, url)?;
    record(shared, pane, url, reason);
    page(&own, url, said(reason))
}

/// Keeps that the child in a pane was kept from a page. Written on another
/// thread, as the main one never waits for the store.
pub fn record(shared: &Arc<Shared>, pane: Pane, url: &Url, reason: Reason) {
    let Some(person) = shared.storage.pane_person(pane) else { return };
    let Some(page) = Page::blocked_at(url) else { return };
    let activity = {
        let in_pane = &mut lock(&shared.blocking.panes)[pane.index()];
        let now = Instant::now();
        if in_pane.last.as_ref().is_some_and(|(last, at)| last == url && now - *at < ONE_ATTEMPT) {
            return;
        }
        in_pane.last = Some((url.clone(), now));
        in_pane.activity
    };
    let blocked = BlockedPage { person, at_ms: shared.storage.time.now().moment_ms, page, activity, reason };
    let shared = shared.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = lock(&shared.storage.store).keep_blocked(&blocked) {
            log(&format!("rules: a blocked page was not kept: {e}"));
        }
    });
}

/// A pane shows a page the child there may open.
pub fn shows(shared: &Shared, pane: Pane, url: &Url) {
    let mut panes = lock(&shared.blocking.panes);
    let directory = read(&shared.storage.directory);
    let activity = &mut panes[pane.index()].activity;
    *activity = directory.rules(pane).and_then(|(_, rules)| rules.activity_at(*activity, url));
}

/// What the time of the child in a pane counts toward on a page.
pub fn toward(shared: &Shared, pane: Pane, url: &Url) -> Option<Toward> {
    let activity = lock(&shared.blocking.panes)[pane.index()].activity;
    let directory = read(&shared.storage.directory);
    let (_, rules) = directory.rules(pane)?;
    Some(rules.toward(rules.activity_at(activity, url), url))
}

/// The child in a pane opens one of their activities.
pub fn enter(shared: &Shared, pane: Pane, activity: i64) {
    lock(&shared.blocking.panes)[pane.index()].activity = Some(activity);
}

/// A pane's webview closed.
pub fn left(shared: &Shared, pane: Pane) {
    lock(&shared.blocking.panes)[pane.index()] = InPane::default();
}

/// Puts `page` in a pane in place of the page there, which going back then
/// skips, or, with `opening`, of the one it is opening. Not at once: a webview
/// may not be sent elsewhere from inside its own event.
pub fn show<R: Runtime>(app: &AppHandle<R>, pane: Pane, page: Url, opening: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(webview) = app.get_webview(pane.label()) else { return };
        let shown = match serde_json::to_string(page.as_str()) {
            Ok(text) if !opening => webview.eval(format!("location.replace({text})")),
            _ => webview.navigate(page),
        };
        if let Err(e) = shown {
            log(&format!("rules: the {pane} pane did not show that a page is blocked: {e}"));
        }
    });
}

/// Applies the rules to the pages already open: one that may not be closes,
/// and one that now may be opens.
pub fn apply<R: Runtime>(app: &AppHandle<R>, shared: &Arc<Shared>) {
    let Some(own) = own_pages(app) else { return };
    let urls = lock(&shared.urls).clone();
    for pane in Pane::ALL {
        let Ok(url) = Url::parse(&urls[pane.index()]) else { continue };
        if let Some((site, why)) = parts(&own, &url) {
            let ours = [UNNAMED, BLOCK].contains(&why.as_str());
            match refusal(shared, &own, pane, &site).map(said) {
                _ if !ours => {}
                None => show(app, pane, site, false),
                // Blocked still, and no longer for what the page says.
                Some(now) if now != why => page(&own, &site, now).into_iter().for_each(|page| show(app, pane, page, false)),
                Some(_) => {}
            }
        } else if let Some(page) = instead_of(app, shared, pane, &url) {
            show(app, pane, page, false);
        }
        // The start page and the blocked page show what there is now.
        if is_own_page(&own, &url)
            && let Some(webview) = app.get_webview(pane.label())
            && let Ok(own) = serde_json::to_string(own.as_str())
        {
            let _ = webview.eval(format!("if(location.href.startsWith({own}))window.__bouncehouseRefresh?.()"));
        }
    }
}

/// What the blocked page in a pane is about, by the webview's own address and
/// not by what the page says: only a page the rules do keep this child from.
pub struct About {
    pub person: i64,
    pub page: Page,
    pub activity: Option<i64>,
    /// Every block that covers it, by the family's numbers.
    pub blocks: Vec<i64>,
    pub message: Option<String>,
    /// What the adult who wrote that is called.
    pub said_by: Option<String>,
}

pub fn about<R: Runtime>(webview: &Webview<R>, shared: &Shared) -> Option<About> {
    let pane = Pane::from_label(webview.label())?;
    let own = own_pages(webview.app_handle())?;
    let (site, _) = parts(&own, &webview.url().ok()?)?;
    refusal(shared, &own, pane, &site)?;
    let person = shared.storage.pane_person(pane)?;
    let activity = lock(&shared.blocking.panes)[pane.index()].activity;
    let directory = read(&shared.storage.directory);
    let (mode, rules) = directory.rules(pane)?;
    let (message, said_by) = if let Answer::Blocked(block) = rules.decide(*mode, &site) { (block.message.clone(), block.said_by.clone()) } else { (None, None) };
    let blocks = rules.blocks_at(&site).iter().map(|block| block.id).collect();
    Some(About { person, page: Page::blocked_at(&site)?, activity, blocks, message, said_by })
}

/// What the blocked page tells the child.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    /// What an adult wrote with the block.
    message: Option<String>,
    /// What that adult is called. None: they left the family.
    said_by: Option<String>,
    /// Whether the child asked for it this week, and what became of that.
    asked: Option<Asked>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Asked {
    /// None: no adult has answered.
    is_allowed: Option<bool>,
    message: Option<String>,
    said_by: Option<String>,
}

/// What a pane's blocked page tells of the page it is about.
#[tauri::command]
pub fn blocked_page<R: Runtime>(webview: Webview<R>, shared: tauri::State<'_, Arc<Shared>>) -> Option<Told> {
    let About { page, message, said_by, .. } = about(&webview, &shared)?;
    let since_ms = shared.storage.time.now().moment_ms - crate::history::ASKS_KEPT_MS;
    let directory = read(&shared.storage.directory);
    let asks = &directory.wishes(Pane::from_label(webview.label())?)?.asks;
    let asked = asks.iter().find(|ask| ask.page == page && ask.asked_ms > since_ms);
    let asked = asked.map(|ask| Asked { is_allowed: ask.is_allowed, message: ask.message.clone(), said_by: ask.said_by.clone() });
    Some(Told { message, said_by, asked })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_apps_pages_are_its_own_on_every_system() {
        let url = |s: &str| s.parse::<Url>().unwrap();
        for own in ["tauri://localhost", "http://tauri.localhost", "http://localhost:1420"] {
            assert!(is_own_page(&url(own), &url(own).join("padtest.html?x=1").unwrap()), "{own}");
            for other in ["https://a.example/padtest.html", "https://tauri.localhost/", "http://localhost:8790/", "tauri://a.example/"] {
                assert!(!is_own_page(&url(own), &url(other)), "{own} {other}");
            }
        }
    }

    #[test]
    fn only_the_apps_blocked_page_names_a_blocked_site() {
        let url = |s: &str| s.parse::<Url>().unwrap();
        let (own, site) = (url("tauri://localhost"), url("https://a.example/x?y=1&z=2"));
        assert_eq!(parts(&own, &page(&own, &site, "filter").unwrap()), Some((site, "filter".into())));
        for other in ["tauri://localhost/padtest.html?to=https://a.example/", "https://b.example/blocked.html?to=https://a.example/", "tauri://localhost/blocked.html?to=javascript:1", "tauri://localhost/blocked.html"] {
            assert_eq!(parts(&own, &url(other)), None, "{other}");
        }
    }
}
