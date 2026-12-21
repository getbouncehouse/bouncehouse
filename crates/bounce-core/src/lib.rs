//! Panes, their layout in the window, and what the address bar accepts. No Tauri and no platform code: the app crate turns
//! these into webviews.

use std::fmt;

/// One of the two side-by-side panes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Pane {
    Left,
    Right,
}

impl Pane {
    pub const ALL: [Pane; 2] = [Pane::Left, Pane::Right];

    /// The webview label the app gives this pane.
    pub fn label(self) -> &'static str {
        match self {
            Pane::Left => "pane-left",
            Pane::Right => "pane-right",
        }
    }

    pub fn from_label(label: &str) -> Option<Pane> {
        Pane::ALL.into_iter().find(|p| p.label() == label)
    }

    /// The pane the toolbar and the store call by this name.
    pub fn from_name(name: &str) -> Option<Pane> {
        Pane::ALL.into_iter().find(|p| p.to_string() == name)
    }

    /// This pane's place in a list of both.
    pub fn index(self) -> usize {
        self as usize
    }
}

impl fmt::Display for Pane {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Pane::Left => "left",
            Pane::Right => "right",
        })
    }
}

/// A rectangle in logical (CSS) pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Height of the toolbar strip across the top of the window, in logical pixels.
pub const TOOLBAR_HEIGHT: f64 = 56.0;
/// Height of the toolbar while it shows what isn't working, in logical pixels.
pub const REPORT_HEIGHT: f64 = 300.0;

/// Where the toolbar and the panes sit in a window of the given logical size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layout {
    pub toolbar: Rect,
    pub left: Rect,
    pub right: Rect,
}

impl Layout {
    /// The toolbar spans the top; the panes split the rest into two equal
    /// halves, the left one taking the odd pixel. Never negative.
    pub fn for_window(width: f64, height: f64) -> Layout {
        Layout::with_toolbar(width, height, TOOLBAR_HEIGHT)
    }

    /// The same, with a toolbar of another height: `REPORT_HEIGHT` while it
    /// shows what isn't working.
    pub fn with_toolbar(width: f64, height: f64, toolbar: f64) -> Layout {
        let width = width.max(0.0);
        let height = height.max(0.0);
        let toolbar_h = toolbar.max(0.0).min(height);
        let pane_h = height - toolbar_h;
        let left_w = (width / 2.0).ceil();
        let right_w = width - left_w;
        Layout {
            toolbar: Rect { x: 0.0, y: 0.0, width, height: toolbar_h },
            left: Rect { x: 0.0, y: toolbar_h, width: left_w, height: pane_h },
            right: Rect { x: left_w, y: toolbar_h, width: right_w, height: pane_h },
        }
    }

    pub fn pane(&self, pane: Pane) -> Rect {
        match pane {
            Pane::Left => self.left,
            Pane::Right => self.right,
        }
    }
}

/// Why the address bar refused its input.
#[derive(Debug, PartialEq, Eq)]
pub enum AddressError {
    Empty,
    /// A scheme other than `http` or `https`.
    Scheme(String),
    /// Not a URL and not something that looks like a host name.
    NotAnAddress,
}

impl fmt::Display for AddressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AddressError::Empty => f.write_str("type an address"),
            AddressError::Scheme(s) => write!(f, "{s}: addresses are not supported"),
            AddressError::NotAnAddress => f.write_str("that is not a web address"),
        }
    }
}

/// What the address bar navigates to for what was typed: `http` and `https`
/// URLs as given, a bare host (`example.com/x`, `localhost:8080`) as `https`
/// (`http` for `localhost` and loopback). There is no search.
pub fn address_to_url(input: &str) -> Result<String, AddressError> {
    let input = input.trim();
    if input.is_empty() {
        return Err(AddressError::Empty);
    }
    if let Some((scheme, rest)) = input.split_once("://") {
        let scheme = scheme.to_ascii_lowercase();
        return match scheme.as_str() {
            "http" | "https" if !rest.is_empty() => Ok(input.to_string()),
            "http" | "https" => Err(AddressError::NotAnAddress),
            _ => Err(AddressError::Scheme(scheme)),
        };
    }
    if input.contains(char::is_whitespace) {
        return Err(AddressError::NotAnAddress);
    }
    let host_port = input.split(['/', '?', '#']).next().unwrap_or("");
    let host = host_port.rsplit_once(':').map_or(host_port, |(h, port)| {
        if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) { h } else { host_port }
    });
    let loopback = host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1";
    if loopback {
        return Ok(format!("http://{input}"));
    }
    let looks_like_host = host.contains('.')
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    if looks_like_host {
        Ok(format!("https://{input}"))
    } else {
        Err(AddressError::NotAnAddress)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_splits_below_the_toolbar() {
        let l = Layout::for_window(1281.0, 800.0);
        assert_eq!(l.toolbar, Rect { x: 0.0, y: 0.0, width: 1281.0, height: TOOLBAR_HEIGHT });
        assert_eq!(l.left, Rect { x: 0.0, y: TOOLBAR_HEIGHT, width: 641.0, height: 800.0 - TOOLBAR_HEIGHT });
        assert_eq!(l.right, Rect { x: 641.0, y: TOOLBAR_HEIGHT, width: 640.0, height: 800.0 - TOOLBAR_HEIGHT });
    }

    #[test]
    fn a_taller_toolbar_moves_the_panes_down() {
        let l = Layout::with_toolbar(1280.0, 800.0, REPORT_HEIGHT);
        assert_eq!(l.toolbar.height, REPORT_HEIGHT);
        assert_eq!((l.left.y, l.left.height, l.right.width), (REPORT_HEIGHT, 800.0 - REPORT_HEIGHT, 640.0));
        assert_eq!(Layout::with_toolbar(1280.0, 200.0, REPORT_HEIGHT).left.height, 0.0);
    }

    #[test]
    fn layout_never_goes_negative() {
        let l = Layout::for_window(-5.0, 20.0);
        assert_eq!(l.toolbar.height, 20.0);
        assert_eq!(l.left.height, 0.0);
        assert_eq!(l.left.width, 0.0);
        assert_eq!(l.right.width, 0.0);
    }

    #[test]
    fn panes_have_distinct_labels_and_names() {
        for (i, p) in Pane::ALL.into_iter().enumerate() {
            assert_eq!(Pane::from_label(p.label()), Some(p));
            assert_eq!(Pane::from_name(&p.to_string()), Some(p));
            assert_eq!(p.index(), i);
        }
        assert_eq!(Pane::from_label("toolbar"), None);
        assert_eq!(Pane::from_name("pane-left"), None);
    }

    #[test]
    fn addresses() {
        assert_eq!(address_to_url(" https://a.example/x "), Ok("https://a.example/x".into()));
        assert_eq!(address_to_url("HTTP://a.example"), Ok("HTTP://a.example".into()));
        assert_eq!(address_to_url("poki.com/en/g/x"), Ok("https://poki.com/en/g/x".into()));
        assert_eq!(address_to_url("localhost:5173/a"), Ok("http://localhost:5173/a".into()));
        assert_eq!(address_to_url("127.0.0.1:8000"), Ok("http://127.0.0.1:8000".into()));
        assert_eq!(address_to_url(""), Err(AddressError::Empty));
        assert_eq!(address_to_url("file:///etc/passwd"), Err(AddressError::Scheme("file".into())));
        assert_eq!(address_to_url("javascript://x"), Err(AddressError::Scheme("javascript".into())));
        assert_eq!(address_to_url("two words"), Err(AddressError::NotAnAddress));
        assert_eq!(address_to_url("nodot"), Err(AddressError::NotAnAddress));
        assert_eq!(address_to_url("https://"), Err(AddressError::NotAnAddress));
    }
}
