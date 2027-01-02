//! What a pane's start page shows the child there: their activities, and in
//! Adventure their favorites, and what an adult answered. And starring, which
//! the toolbar does. No address or title is ever logged.
//! Contract: docs/specs/family-data.md -> "A child's start page".

use std::sync::Arc;

use bounce_core::Pane;
use bounce_history::{Page, title_kept};
use bounce_rules::Mode;
use bounce_store::{Ask, Favorite};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State, Url, Webview};

use crate::problems::{lock, read};
use crate::{START_PAGE, Shared, blocked, family, history, is_own_page, native, own_pages, parse_pane};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    is_playroom: bool,
    activities: Vec<Tile>,
    /// None in Playroom, where a star opens nothing.
    favorites: Vec<Link>,
    /// What an adult answered this week, newest first.
    answers: Vec<Answered>,
}

#[derive(Serialize)]
struct Tile {
    id: i64,
    name: String,
}

#[derive(Serialize)]
struct Link {
    url: String,
    name: String,
    site: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Answered {
    url: String,
    site: String,
    is_allowed: bool,
    message: Option<String>,
    /// What the adult who answered is called. None: they left the family.
    said_by: Option<String>,
}

/// The pane whose start page is calling. None: another page is.
fn pane_of<R: Runtime>(webview: &Webview<R>) -> Option<Pane> {
    let start = own_pages(webview.app_handle())?.join(START_PAGE).ok()?;
    let at = webview.url().ok()?;
    (is_own_page(&start, &at) && at.path() == start.path()).then(|| Pane::from_label(webview.label()))?
}

/// What the start page shows, for a child of the family. None for anyone else.
#[tauri::command]
pub fn start_page<R: Runtime>(webview: Webview<R>, shared: State<'_, Arc<Shared>>) -> Option<Start> {
    let pane = pane_of(&webview)?;
    let now_ms = shared.storage.time.now().moment_ms;
    let directory = read(&shared.storage.directory);
    let (mode, rules) = directory.rules(pane)?;
    let wishes = directory.wishes(pane)?;
    let link = |Favorite { page, title }: &Favorite| {
        let url = page.url.clone()?;
        Some(Link { name: title.clone().unwrap_or_else(|| page.site.clone()), url, site: page.site.clone() })
    };
    Some(Start {
        is_playroom: *mode == Mode::Playroom,
        activities: rules.activities.iter().map(|a| Tile { id: a.id, name: a.name.clone() }).collect(),
        favorites: if *mode == Mode::Adventure { wishes.favorites.iter().filter_map(link).collect() } else { vec![] },
        answers: answers(&wishes.asks, now_ms),
    })
}

/// The last answer about each page of the last week. A page asked for again
/// since has none.
fn answers(asks: &[Ask], now_ms: i64) -> Vec<Answered> {
    let mut seen = std::collections::HashSet::new();
    asks.iter()
        .filter(|ask| ask.asked_ms > now_ms - history::ASKS_KEPT_MS && seen.insert(&ask.page.url))
        .filter_map(|ask| Some(Answered { url: ask.page.url.clone()?, site: ask.page.site.clone(), is_allowed: ask.is_allowed?, message: ask.message.clone(), said_by: ask.said_by.clone() }))
        .collect()
}

/// Opens an activity of the child's, which the pane is then in.
#[tauri::command]
pub fn open_activity<R: Runtime>(webview: Webview<R>, shared: State<'_, Arc<Shared>>, id: i64) -> Result<(), String> {
    let pane = pane_of(&webview).ok_or("only the start page opens an activity")?;
    let url = {
        let directory = read(&shared.storage.directory);
        let activity = directory.rules(pane).and_then(|(_, rules)| rules.activities.iter().find(|a| a.id == id));
        Url::parse(&activity.ok_or("That activity is gone.")?.start_url).map_err(|e| e.to_string())?
    };
    blocked::enter(&shared, pane, id);
    webview.navigate(url).map_err(|e| e.to_string())
}

/// Puts a pane back on its start page.
#[tauri::command]
pub fn open_start<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let start = own_pages(&app).and_then(|own| own.join(START_PAGE).ok()).ok_or("the app has no start page")?;
    history::used(&shared, pane);
    app.get_webview(pane.label()).ok_or("pane is not open")?.navigate(start).map_err(|e| e.to_string())
}

/// Whether the child in a pane starred the page at `url`. None where there is
/// nothing to star: in Playroom, for anyone else, or on a page for signing in.
pub fn starred(shared: &Shared, pane: Pane, url: &str) -> Option<bool> {
    let directory = read(&shared.storage.directory);
    let (Mode::Adventure, _) = directory.rules(pane)? else { return None };
    let page = Page::at(&Url::parse(url).ok()?).filter(|page| page.url.is_some())?;
    Some(directory.wishes(pane)?.favorites.iter().any(|favorite| favorite.page == page))
}

/// Stars the page in a pane for the child there, or takes its star away, once
/// the server has.
#[tauri::command]
pub async fn star_page<R: Runtime>(app: AppHandle<R>, shared: State<'_, Arc<Shared>>, pane: String, is_starred: bool) -> Result<(), String> {
    let pane = parse_pane(&pane)?;
    let url = lock(&shared.urls)[pane.index()].clone();
    starred(&shared, pane, &url).ok_or("there is nothing to star here")?;
    let page = Url::parse(&url).ok().and_then(|url| Page::at(&url)).ok_or("there is nothing to star here")?;
    history::used(&shared, pane);
    let webview = app.get_webview(pane.label()).ok_or("pane is not open")?;
    let title = tauri::async_runtime::spawn_blocking(move || native::document_title(&webview)).await.ok().flatten().and_then(|title| title_kept(&title));
    family::star(&app, &shared, pane, &Favorite { page, title }, is_starred).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_shows_its_last_answer_for_a_week() {
        let day = 86_400_000;
        let ask = |id: i64, page: &str, asked_ms: i64, is_allowed: Option<bool>| Ask { id, page: Page { site: "a.example".into(), url: Some(page.into()) }, asked_ms, is_allowed, message: None, said_by: None };
        let asks = [ask(5, "a", 9 * day, None), ask(4, "b", 9 * day, Some(true)), ask(3, "b", 8 * day, Some(false)), ask(2, "a", 8 * day, Some(false)), ask(1, "c", 2 * day, Some(false))];
        let said: Vec<_> = answers(&asks, 9 * day + 1).into_iter().map(|a| (a.url, a.is_allowed)).collect();
        assert_eq!(said, [("b".to_string(), true)]);
    }
}
