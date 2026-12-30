//! URL scopes: which app, if any, a page belongs to.

use url::Url;

use crate::App;

/// An origin plus a path prefix. A URL is in the scope when it has that
/// origin and its path starts with the prefix.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UrlScope {
    /// `scheme://host`, with the port when it is not the scheme's default:
    /// what a page reads as `location.protocol + '//' + location.host`.
    pub origin: String,
    /// Starts and ends with `/`, as `location.pathname` spells it.
    pub path: String,
}

fn origin_of(url: &Url) -> Option<String> {
    let host = url.host_str().filter(|h| !h.is_empty())?;
    Some(match url.port() {
        Some(port) => format!("{}://{host}:{port}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    })
}

impl UrlScope {
    /// The scope a page's URL suggests: its origin and its directory. `None`
    /// for a URL with no host (`about:blank`, `data:`, a local file).
    pub fn of_page(url: &str) -> Option<UrlScope> {
        let url = Url::parse(url).ok()?;
        let path = url.path();
        let directory = &path[..path.rfind('/')? + 1];
        Some(UrlScope { origin: origin_of(&url)?, path: directory.to_string() })
    }

    pub fn contains(&self, url: &Url) -> bool {
        origin_of(url).as_deref() == Some(&self.origin) && url.path().starts_with(&self.path)
    }
}

/// The app a URL belongs to: of the apps whose scope holds it, the one with
/// the longest path prefix.
pub fn resolve<'a>(apps: &'a [App], url: &str) -> Option<&'a App> {
    let url = Url::parse(url).ok()?;
    apps.iter().filter(|app| app.scope.contains(&url)).max_by_key(|app| app.scope.path.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(origin: &str, path: &str) -> UrlScope {
        UrlScope { origin: origin.into(), path: path.into() }
    }

    fn app(title: &str, origin: &str, path: &str) -> App {
        App { id: 0, player_key: [0; 16], title: title.into(), scope: scope(origin, path) }
    }

    #[test]
    fn a_page_suggests_its_origin_and_directory() {
        assert_eq!(UrlScope::of_page("https://a.example/games/x/index.html?q#h"), Some(scope("https://a.example", "/games/x/")));
        assert_eq!(UrlScope::of_page("https://a.example"), Some(scope("https://a.example", "/")));
        assert_eq!(UrlScope::of_page("https://a.example/games"), Some(scope("https://a.example", "/")));
        assert_eq!(UrlScope::of_page("https://A.Example:443/x/"), Some(scope("https://a.example", "/x/")));
        assert_eq!(UrlScope::of_page("http://localhost:5173/storagetest.html"), Some(scope("http://localhost:5173", "/")));
        assert_eq!(UrlScope::of_page("tauri://localhost/storagetest.html"), Some(scope("tauri://localhost", "/")));
        for none in ["about:blank", "data:text/html,hi", "file:///C:/x.html", "blob:https://a.example/1", "not a url", ""] {
            assert_eq!(UrlScope::of_page(none), None, "{none}");
        }
    }

    #[test]
    fn a_scope_holds_its_origin_and_prefix_only() {
        let s = scope("https://a.example", "/games/x/");
        let holds = |url: &str| s.contains(&Url::parse(url).unwrap());
        assert!(holds("https://a.example/games/x/"));
        assert!(holds("https://a.example/games/x/deep/level.html?n=1#top"));
        assert!(holds("https://a.example:443/games/x/a"));
        assert!(!holds("https://a.example/games/x"));
        assert!(!holds("https://a.example/games/xy/"));
        assert!(!holds("https://a.example/"));
        assert!(!holds("http://a.example/games/x/"));
        assert!(!holds("https://a.example:8443/games/x/"));
        assert!(!holds("https://b.a.example/games/x/"));
        assert!(!holds("https://a.example.evil.test/games/x/"));
        // Dot segments are resolved before the prefix is compared.
        assert!(!holds("https://a.example/games/x/../y/"));
    }

    #[test]
    fn the_longest_prefix_wins() {
        let apps = [
            app("root", "https://a.example", "/"),
            app("x", "https://a.example", "/games/x/"),
            app("games", "https://a.example", "/games/"),
            app("other", "https://b.example", "/"),
        ];
        let title = |url: &str| resolve(&apps, url).map(|a| a.title.as_str());
        assert_eq!(title("https://a.example/games/x/play"), Some("x"));
        assert_eq!(title("https://a.example/games/y/play"), Some("games"));
        assert_eq!(title("https://a.example/about"), Some("root"));
        assert_eq!(title("https://b.example/games/x/"), Some("other"));
        assert_eq!(title("https://c.example/"), None);
        assert_eq!(title("about:blank"), None);
    }
}
