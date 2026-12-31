//! Panes, their layout in the window, and what the address bar accepts. No Tauri and no platform code: the app crate turns
//! these into webviews.

use std::fmt;

/// One of the panes, in the order a split opens them. A household's store
/// keeps each pane's player under its name, so the first two keep the names
/// they had when there were only two.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Pane {
    Left,
    Right,
    Third,
    Fourth,
}

impl Pane {
    /// How many there can be.
    pub const COUNT: usize = 4;
    pub const ALL: [Pane; Pane::COUNT] = [Pane::Left, Pane::Right, Pane::Third, Pane::Fourth];

    /// The webview label the app gives this pane.
    pub fn label(self) -> &'static str {
        match self {
            Pane::Left => "pane-left",
            Pane::Right => "pane-right",
            Pane::Third => "pane-third",
            Pane::Fourth => "pane-fourth",
        }
    }

    pub fn from_label(label: &str) -> Option<Pane> {
        Pane::ALL.into_iter().find(|p| p.label() == label)
    }

    /// The pane the toolbar and the store call by this name.
    pub fn from_name(name: &str) -> Option<Pane> {
        Pane::ALL.into_iter().find(|p| p.to_string() == name)
    }

    /// This pane's place in a list of all of them.
    pub fn index(self) -> usize {
        self as usize
    }
}

impl fmt::Display for Pane {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Pane::Left => "left",
            Pane::Right => "right",
            Pane::Third => "third",
            Pane::Fourth => "fourth",
        })
    }
}

/// How many panes the window shows, and how they split it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Split {
    One,
    /// Side by side.
    #[default]
    Columns2,
    /// One above the other.
    Rows2,
    Columns3,
    /// One big pane on a side, two small ones on the other.
    BigLeft,
    BigRight,
    BigTop,
    BigBottom,
    Columns4,
    /// Two by two.
    Grid,
}

/// Where a pane starts and ends across and down, in twelfths of the space the
/// panes share: a number every split divides.
type Part = (f64, f64, f64, f64);

impl Split {
    pub const ALL: [Split; 10] = [
        Split::One,
        Split::Columns2,
        Split::Rows2,
        Split::Columns3,
        Split::BigLeft,
        Split::BigRight,
        Split::BigTop,
        Split::BigBottom,
        Split::Columns4,
        Split::Grid,
    ];

    /// What the toolbar and the store call it.
    pub fn name(self) -> &'static str {
        match self {
            Split::One => "one",
            Split::Columns2 => "cols2",
            Split::Rows2 => "rows2",
            Split::Columns3 => "cols3",
            Split::BigLeft => "big-left",
            Split::BigRight => "big-right",
            Split::BigTop => "big-top",
            Split::BigBottom => "big-bottom",
            Split::Columns4 => "cols4",
            Split::Grid => "grid",
        }
    }

    pub fn from_name(name: &str) -> Option<Split> {
        Split::ALL.into_iter().find(|s| s.name() == name)
    }

    /// Each open pane's part of the window, in the order of `Pane::ALL`,
    /// which is reading order: `app/src/split.ts` draws the same.
    fn parts(self) -> &'static [Part] {
        match self {
            Split::One => &[(0.0, 12.0, 0.0, 12.0)],
            Split::Columns2 => &[(0.0, 6.0, 0.0, 12.0), (6.0, 12.0, 0.0, 12.0)],
            Split::Rows2 => &[(0.0, 12.0, 0.0, 6.0), (0.0, 12.0, 6.0, 12.0)],
            Split::Columns3 => &[(0.0, 4.0, 0.0, 12.0), (4.0, 8.0, 0.0, 12.0), (8.0, 12.0, 0.0, 12.0)],
            Split::BigLeft => &[(0.0, 6.0, 0.0, 12.0), (6.0, 12.0, 0.0, 6.0), (6.0, 12.0, 6.0, 12.0)],
            Split::BigRight => &[(0.0, 6.0, 0.0, 6.0), (6.0, 12.0, 0.0, 12.0), (0.0, 6.0, 6.0, 12.0)],
            Split::BigTop => &[(0.0, 12.0, 0.0, 6.0), (0.0, 6.0, 6.0, 12.0), (6.0, 12.0, 6.0, 12.0)],
            Split::BigBottom => &[(0.0, 6.0, 0.0, 6.0), (6.0, 12.0, 0.0, 6.0), (0.0, 12.0, 6.0, 12.0)],
            Split::Columns4 => &[(0.0, 3.0, 0.0, 12.0), (3.0, 6.0, 0.0, 12.0), (6.0, 9.0, 0.0, 12.0), (9.0, 12.0, 0.0, 12.0)],
            Split::Grid => &[(0.0, 6.0, 0.0, 6.0), (6.0, 12.0, 0.0, 6.0), (0.0, 6.0, 6.0, 12.0), (6.0, 12.0, 6.0, 12.0)],
        }
    }

    /// How many panes are open in it: the first that many.
    pub fn open(self) -> usize {
        self.parts().len()
    }

    /// Whether a pane's bar is along its bottom: it is unless the pane touches
    /// the top of the window. `barAtBottom` in `app/src/split.ts` agrees.
    fn bar_at_bottom(self, pane: Pane) -> bool {
        self.parts().get(pane.index()).is_some_and(|part| part.2 > 0.0)
    }

    /// Whether a pane is open in this split.
    pub fn shows(self, pane: Pane) -> bool {
        pane.index() < self.open()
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

/// Height of the title bar, across the top of the window, in logical pixels.
pub const TITLEBAR_HEIGHT: f64 = 32.0;
/// Height of a pane's bar, in logical pixels: `app/src/toolbar.css` draws it.
pub const BAR_HEIGHT: f64 = 48.0;
/// Height of the report of what isn't working, under the title bar while it shows.
pub const REPORT_HEIGHT: f64 = 300.0;
/// Size of the panel that picks a split, in logical pixels: what
/// `app/src/screens.css` lays out.
const SCREENS_SIZE: (f64, f64) = (580.0, 304.0);
/// The panel's distance from the title bar and the window's right edge.
const SCREENS_MARGIN: f64 = 6.0;

/// Where everything sits in a window of the given logical size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layout {
    /// The whole window: the title bar and each pane's bar show where no pane covers it.
    pub toolbar: Rect,
    /// By `Pane::index`. A closed pane's is empty.
    panes: [Rect; Pane::COUNT],
    /// The panel that picks a split, while it is open: over the panes, at the right.
    pub screens: Rect,
}

impl Layout {
    /// The panes and their bars share what is under the title bar, and under
    /// the report while it shows, as the split says, with no gap: what does
    /// not divide goes to the ones further left and up. Each pane's bar is
    /// along the top or bottom of its part, at least `BAR_HEIGHT` high where space permits.
    pub fn new(width: f64, height: f64, report: bool, grown: [f64; Pane::COUNT], split: Split) -> Layout {
        let width = width.max(0.0);
        let height = height.max(0.0);
        let top = (TITLEBAR_HEIGHT + if report { REPORT_HEIGHT } else { 0.0 }).min(height);
        let shared = height - top;
        let mut panes = [Rect { x: 0.0, y: top, width: 0.0, height: 0.0 }; Pane::COUNT];
        for (pane, (x0, x1, y0, y1)) in Pane::ALL.into_iter().zip(split.parts()) {
            // The far edge is the window's own, whole pixel or not.
            let at = |size: f64, part: f64| (size * part / 12.0).ceil().min(size);
            let (x, y) = (at(width, *x0), at(shared, *y0));
            let part = at(shared, *y1) - y;
            let bar = grown[pane.index()].max(BAR_HEIGHT).min(part);
            let above = if split.bar_at_bottom(pane) { 0.0 } else { bar };
            panes[pane.index()] = Rect { x, y: top + y + above, width: at(width, *x1) - x, height: part - bar };
        }
        let screens_w = SCREENS_SIZE.0.min(width);
        let screens_y = (TITLEBAR_HEIGHT + SCREENS_MARGIN).min(height);
        Layout {
            toolbar: Rect { x: 0.0, y: 0.0, width, height },
            panes,
            screens: Rect {
                x: (width - screens_w - SCREENS_MARGIN).max(0.0),
                y: screens_y,
                width: screens_w,
                height: SCREENS_SIZE.1.min(height - screens_y),
            },
        }
    }

    pub fn pane(&self, pane: Pane) -> Rect {
        self.panes[pane.index()]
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

    fn plain(width: f64, height: f64, split: Split) -> Layout {
        Layout::new(width, height, false, [0.0; Pane::COUNT], split)
    }

    /// The top of what the panes and their bars share.
    const TOP: f64 = TITLEBAR_HEIGHT;

    #[test]
    fn panes_sit_under_their_bars() {
        let l = plain(1281.0, 800.0, Split::Columns2);
        assert_eq!(l.toolbar, Rect { x: 0.0, y: 0.0, width: 1281.0, height: 800.0 });
        assert_eq!(l.pane(Pane::Left), Rect { x: 0.0, y: TOP + BAR_HEIGHT, width: 641.0, height: 800.0 - TOP - BAR_HEIGHT });
        assert_eq!(l.pane(Pane::Right), Rect { x: 641.0, y: TOP + BAR_HEIGHT, width: 640.0, height: 800.0 - TOP - BAR_HEIGHT });
        assert_eq!((l.pane(Pane::Third).width, l.pane(Pane::Fourth).height), (0.0, 0.0));
    }

    #[test]
    fn a_pane_that_does_not_touch_the_top_has_its_bar_along_the_bottom() {
        let l = plain(1200.0, TOP + 700.0, Split::BigRight);
        let at = |pane| {
            let r = l.pane(pane);
            (r.x, r.y - TOP, r.width, r.height)
        };
        assert_eq!(at(Pane::Left), (0.0, BAR_HEIGHT, 600.0, 350.0 - BAR_HEIGHT));
        assert_eq!(at(Pane::Right), (600.0, BAR_HEIGHT, 600.0, 700.0 - BAR_HEIGHT));
        assert_eq!(at(Pane::Third), (0.0, 350.0, 600.0, 350.0 - BAR_HEIGHT));
        // Such a pane reaches the window's bottom, so its bar is at the window's edge.
        for split in Split::ALL {
            for pane in Pane::ALL.into_iter().filter(|p| split.bar_at_bottom(*p)) {
                assert_eq!(split.parts()[pane.index()].3, 12.0, "{split:?}");
            }
        }
    }

    #[test]
    fn a_report_moves_the_panes_down_and_a_grown_bar_shrinks_only_its_own() {
        let l = Layout::new(1280.0, 800.0, true, [0.0; Pane::COUNT], Split::Columns2);
        assert_eq!(l.pane(Pane::Left).y, TOP + REPORT_HEIGHT + BAR_HEIGHT);
        assert_eq!(Layout::new(1280.0, 200.0, true, [0.0; Pane::COUNT], Split::Columns2).pane(Pane::Left).height, 0.0);
        let (was, l) = (plain(1280.0, 800.0, Split::Grid), Layout::new(1280.0, 800.0, false, [0.0, 0.0, 148.0, 0.0], Split::Grid));
        assert_eq!((l.pane(Pane::Third).y, l.pane(Pane::Third).height), (was.pane(Pane::Third).y, was.pane(Pane::Third).height - 100.0));
        assert_eq!(l.pane(Pane::Fourth), was.pane(Pane::Fourth));
        let l = Layout::new(1280.0, 800.0, false, [148.0, 0.0, 118.0, 0.0], Split::Grid);
        assert_eq!((l.pane(Pane::Left).y, l.pane(Pane::Left).height), (TOP + 148.0, was.pane(Pane::Left).height - 100.0));
        assert_eq!(l.pane(Pane::Third).height, was.pane(Pane::Third).height - 70.0);
        // Never thinner than a bar, nor taller than the pane's part.
        assert_eq!(Layout::new(1280.0, 800.0, false, [1.0, 0.0, 0.0, 0.0], Split::Grid), was);
        assert_eq!(Layout::new(1280.0, 800.0, false, [9e9, 0.0, 0.0, 0.0], Split::Grid).pane(Pane::Left).height, 0.0);
    }

    #[test]
    fn every_split_fills_the_window_without_a_gap_or_an_overlap() {
        for split in Split::ALL {
            for (width, height) in [(1280.0, 800.0), (1279.0, 789.0), (640.5, 392.0)] {
                let l = plain(width, height, split);
                let open: Vec<Rect> = Pane::ALL.into_iter().filter(|p| split.shows(*p)).map(|p| l.pane(p)).collect();
                assert_eq!(open.len(), split.open());
                let area: f64 = open.iter().map(|r| r.width * (r.height + BAR_HEIGHT)).sum();
                assert_eq!(area, width * (height - TOP), "{split:?}");
                for (i, a) in open.iter().enumerate() {
                    assert!(a.width > 0.0 && a.height > 0.0 && a.x + a.width <= width && a.y + a.height <= height);
                    for b in &open[..i] {
                        let apart = a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height;
                        assert!(apart, "{split:?}: {a:?} {b:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn splits_have_distinct_names_and_open_the_first_panes() {
        for split in Split::ALL {
            assert_eq!(Split::from_name(split.name()), Some(split));
            assert!(split.shows(Pane::Left));
        }
        assert_eq!(Split::ALL.map(Split::open), [1, 2, 2, 3, 3, 3, 3, 3, 4, 4]);
        assert_eq!(Split::from_name("rows9"), None);
    }

    #[test]
    fn layout_never_goes_negative() {
        for split in Split::ALL {
            let l = plain(-5.0, 20.0, split);
            for r in Pane::ALL.map(|p| l.pane(p)).into_iter().chain([l.toolbar, l.screens]) {
                assert!(r.x >= 0.0 && r.y >= 0.0 && r.width >= 0.0 && r.height >= 0.0, "{split:?}: {r:?}");
            }
            assert_eq!(l.toolbar.height, 20.0);
        }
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
