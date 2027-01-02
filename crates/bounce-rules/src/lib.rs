//! What a child may open: the mode they are in, the activities an adult gave
//! them and the places an adult blocked, and what those make of an address.
//! No Tauri, no webview and no store. This is the one implementation of
//! matching: the server and an adult's phone only keep and show the rules.
//! Contract: docs/specs/family-data.md -> "Playroom and Adventure".

mod place;

use bounce_history::Toward;
use url::Url;

pub use place::Place;

/// What happens to a page no rule names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// It is blocked.
    Playroom,
    /// It opens.
    Adventure,
}

impl Mode {
    /// As the server and this computer's store number it.
    pub fn number(self) -> i64 {
        match self {
            Mode::Playroom => 1,
            Mode::Adventure => 2,
        }
    }

    pub fn from_number(number: i64) -> Option<Mode> {
        [Mode::Playroom, Mode::Adventure].into_iter().find(|mode| mode.number() == number)
    }
}

/// A tile an adult made, and every place it covers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Activity {
    /// The family's number for it.
    pub id: i64,
    pub name: String,
    /// Where its tile goes.
    pub start_url: String,
    pub places: Vec<Place>,
    /// What time on it counts as: candy, or veggies.
    pub is_candy: bool,
    /// Given to this child by name, and not to every child.
    pub is_own: bool,
}

/// A place a child may not open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    /// The family's number for it.
    pub id: i64,
    pub place: Place,
    /// What the adult wrote to the child, if anything.
    pub message: Option<String>,
    /// What that adult is called. `None`: they left the family.
    pub said_by: Option<String>,
    /// For this child by name, and not for every child.
    pub is_own: bool,
}

/// Every rule that is about one child.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rules {
    pub activities: Vec<Activity>,
    pub blocks: Vec<Block>,
}

/// Whether a page opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer<'a> {
    Open,
    /// Blocked, as no rule names it.
    Unnamed,
    /// Blocked by this rule.
    Blocked(&'a Block),
}

impl Rules {
    /// Whether a child in `mode` may open `url`. What is not an `http` or
    /// `https` page has no place, so no rule is about it.
    pub fn decide(&self, mode: Mode, url: &Url) -> Answer<'_> {
        let Some(address) = Place::at(url) else { return Answer::Open };
        let allowed = self.activities.iter().flat_map(|activity| activity.places.iter().map(|place| (place, activity.is_own, None)));
        let blocked = self.blocks.iter().map(|block| (&block.place, block.is_own, Some(block)));
        let narrowest = allowed
            .chain(blocked)
            .filter(|(place, ..)| place.covers(&address))
            .max_by_key(|(place, is_own, block)| (place.narrowness(), *is_own, block.is_some()));
        match (narrowest, mode) {
            (Some((_, _, Some(block))), _) => Answer::Blocked(block),
            (Some((_, _, None)), _) | (None, Mode::Adventure) => Answer::Open,
            (None, Mode::Playroom) => Answer::Unnamed,
        }
    }

    /// Every block that covers `url`, and not only the one that wins.
    pub fn blocks_at(&self, url: &Url) -> Vec<&Block> {
        let Some(address) = Place::at(url) else { return vec![] };
        self.blocks.iter().filter(|block| block.place.covers(&address)).collect()
    }

    /// The activity a child is in once they go to `url` from `current`: the
    /// same one, unless only another covers it.
    pub fn activity_at(&self, current: Option<i64>, url: &Url) -> Option<i64> {
        let current = current.filter(|id| self.activities.iter().any(|activity| activity.id == *id));
        let Some(address) = Place::at(url) else { return current };
        let covering = || self.activities.iter().flat_map(|activity| activity.places.iter().filter(|place| place.covers(&address)).map(|place| (activity.id, place.narrowness())));
        if covering().any(|(id, _)| Some(id) == current) {
            return current;
        }
        covering().max_by_key(|(_, narrowness)| *narrowness).map(|(id, _)| id).or(current)
    }

    /// What time on the page at `url` counts toward for a child in `current`:
    /// not that activity, unless it covers the page.
    pub fn toward(&self, current: Option<i64>, url: &Url) -> Toward {
        let address = Place::at(url);
        let covers = |activity: &&Activity| Some(activity.id) == current && address.as_ref().is_some_and(|at| activity.places.iter().any(|place| place.covers(at)));
        let activity = self.activities.iter().find(covers);
        Toward { activity: activity.map(|activity| activity.id), is_candy: activity.is_none_or(|activity| activity.is_candy) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(url: &str) -> Url {
        Url::parse(url).unwrap()
    }

    fn place(text: &str) -> Place {
        Place::parse(text).unwrap()
    }

    fn activity(id: i64, is_own: bool, places: &[&str]) -> Activity {
        Activity { id, name: format!("A{id}"), start_url: format!("https://{}", places[0]), places: places.iter().map(|text| place(text)).collect(), is_candy: true, is_own }
    }

    fn block(id: i64, text: &str, is_own: bool) -> Block {
        Block { id, place: place(text), message: None, said_by: None, is_own }
    }

    /// What an address comes to, with a block by its number.
    #[derive(Clone, Copy, Debug, PartialEq)]
    enum To {
        Open,
        Unnamed,
        Block(i64),
    }

    #[track_caller]
    fn decided(rules: &Rules, at: &str, wanted: To) {
        let of = |mode| match rules.decide(mode, &url(at)) {
            Answer::Open => To::Open,
            Answer::Unnamed => To::Unnamed,
            Answer::Blocked(block) => To::Block(block.id),
        };
        assert_eq!(of(Mode::Playroom), wanted, "in Playroom, {at}");
        assert_eq!(of(Mode::Adventure), if wanted == To::Unnamed { To::Open } else { wanted }, "in Adventure, {at}");
    }

    #[test]
    fn the_modes_differ_only_in_a_page_no_rule_names() {
        let rules = Rules { activities: vec![activity(1, false, &["poki.com"])], blocks: vec![block(1, "roblox.com", false)] };
        decided(&rules, "https://poki.com/x", To::Open);
        decided(&rules, "https://roblox.com/x", To::Block(1));
        decided(&rules, "https://example.com/", To::Unnamed);
        // With no rules, the one opens nothing and the other everything.
        decided(&Rules::default(), "https://poki.com/", To::Unnamed);
        for none in ["about:blank", "blob:https://roblox.com/1", "tauri://localhost/padtest.html"] {
            decided(&rules, none, To::Open);
        }
    }

    #[test]
    fn the_narrower_place_wins_whichever_kind_it_is() {
        let rules = Rules {
            activities: vec![activity(1, true, &["youtube.com", "a.example/games/good", "youtube.com/watch?v=ok"])],
            blocks: vec![block(1, "m.youtube.com", false), block(2, "a.example/games", true), block(3, "youtube.com/watch", true), block(4, "youtube.com/watch?v=ok&list=bad", false)],
        };
        for (at, wanted) in [
            // A host that is not the site's own domain.
            ("https://youtube.com/", To::Open),
            ("https://m.youtube.com/", To::Block(1)),
            // Before a longer path, or a child's own rule.
            ("https://m.youtube.com/watch?v=ok", To::Block(1)),
            // A longer path.
            ("https://a.example/games/bad", To::Block(2)),
            ("https://a.example/games/good/1", To::Open),
            // More parameters.
            ("https://youtube.com/watch?v=no", To::Block(3)),
            ("https://youtube.com/watch?v=ok", To::Open),
            ("https://youtube.com/watch?list=bad&v=ok", To::Block(4)),
        ] {
            decided(&rules, at, wanted);
        }
    }

    #[test]
    fn a_sites_own_domain_is_the_widest_however_short_another_host_is() {
        let rules = Rules { activities: vec![activity(1, true, &["youtube.com/abc"])], blocks: vec![block(1, "youtu.be", false)] };
        decided(&rules, "https://youtu.be/abc", To::Block(1));
        decided(&rules, "https://m.youtube.com/abc", To::Open);
        let rules = Rules { activities: vec![activity(1, true, &["youtu.be/abc"])], blocks: vec![block(1, "youtube.com", true), block(2, "youtu.be", true)] };
        decided(&rules, "https://youtu.be/abc", To::Open);
        decided(&rules, "https://youtu.be/b", To::Block(2));
    }

    #[test]
    fn of_one_place_the_childs_own_rule_wins_and_then_the_block() {
        let at = "https://poki.com/x";
        for (allows_own, blocks_own, opens) in [(false, false, false), (false, true, false), (true, false, true), (true, true, false)] {
            let rules = Rules { activities: vec![activity(1, allows_own, &["poki.com"])], blocks: vec![block(1, "www.poki.com", blocks_own)] };
            decided(&rules, at, if opens { To::Open } else { To::Block(1) });
        }
        // Of two blocks the child's own wins, and says why.
        let (all, mia) = (block(1, "poki.com", false), block(2, "poki.com", true));
        for blocks in [vec![all.clone(), mia.clone()], vec![mia, all]] {
            decided(&Rules { activities: vec![], blocks }, at, To::Block(2));
        }
        // Two places as narrow as each other, and not the same one.
        let rules = Rules { activities: vec![activity(1, false, &["a.example/p?x=1"])], blocks: vec![block(1, "a.example/p?y=1", false)] };
        decided(&rules, "https://a.example/p?x=1&y=1", To::Block(1));
    }

    #[test]
    fn a_page_is_up_against_every_block_that_covers_it() {
        let blocks = vec![block(1, "a.example", false), block(2, "a.example/x", true), block(3, "a.example/y", false), block(4, "a.example/x?n=1", false)];
        let rules = Rules { activities: vec![], blocks };
        let at = |page: &str| rules.blocks_at(&url(page)).iter().map(|block| block.id).collect::<Vec<_>>();
        assert_eq!((at("https://a.example/x?n=1"), at("https://a.example/z"), at("https://b.example/")), (vec![1, 2, 4], vec![1], vec![]));
    }

    /// What an adult's yes leaves, whatever covered the page: docs/specs/family-data.md -> "Asks".
    #[test]
    fn either_yes_to_a_blocked_page_opens_it() {
        let page = "https://m.a.example/x/y?n=1&z=2";
        let covering = [
            vec![block(1, "a.example", false)],
            // A shared block and the child's own, on one place.
            vec![block(1, "a.example/x", false), block(2, "a.example/x", true)],
            // A narrow one under a wide one, either of them the child's own.
            vec![block(1, "a.example", true), block(2, "m.a.example/x/y", false)],
            vec![block(1, "a.example", false), block(2, "m.a.example/x/y?n=1", true)],
            // On exactly the page.
            vec![block(1, "m.a.example/x/y?n=1&z=2", false), block(2, "a.example", true)],
        ];
        for blocks in covering {
            for activities in [vec![], vec![activity(1, true, &["a.example"])]] {
                let rules = Rules { activities, blocks: blocks.clone() };
                assert_eq!(rules.blocks_at(&url(page)).len(), blocks.len());
                // This page alone, in an activity of the child's own.
                let mut alone = rules.clone();
                alone.activities.push(activity(2, true, &[page]));
                decided(&alone, page, To::Open);
                // All of the blocks gone, and in Playroom a place the adult picked in an activity.
                let gone = Rules { activities: rules.activities, blocks: vec![] };
                assert_eq!(gone.decide(Mode::Adventure, &url(page)), Answer::Open);
                let mut named = gone;
                named.activities.push(activity(2, false, &["a.example/x"]));
                decided(&named, page, To::Open);
            }
        }
        // The child's own block on exactly the page would still win, so that answer removes it.
        let own = Rules { activities: vec![activity(1, true, &[page])], blocks: vec![block(1, page, true)] };
        decided(&own, page, To::Block(1));
    }

    #[test]
    fn a_child_stays_in_an_activity_until_only_another_covers_the_page() {
        let rules = Rules { activities: vec![activity(1, false, &["poki.com", "shared.example"]), activity(2, false, &["scratch.mit.edu", "shared.example/x"])], blocks: vec![] };
        let at = |current, page: &str| rules.activity_at(current, &url(page));
        assert_eq!(at(None, "https://example.com/"), None);
        assert_eq!(at(None, "https://poki.com/"), Some(1));
        assert_eq!(at(Some(1), "https://scratch.mit.edu/"), Some(2));
        // Both cover it: the one they are in, or the narrower for someone in neither.
        assert_eq!((at(Some(1), "https://shared.example/x"), at(None, "https://shared.example/x")), (Some(1), Some(2)));
        // No activity covers it, so what is blocked there is blocked in this one.
        assert_eq!(at(Some(1), "https://example.com/"), Some(1));
        assert_eq!(at(Some(1), "about:blank"), Some(1));
        // An adult deleted it.
        assert_eq!(at(Some(9), "https://example.com/"), None);
    }

    #[test]
    fn a_page_counts_toward_the_activity_a_child_is_in_only_if_that_covers_it() {
        let math = Activity { is_candy: false, ..activity(2, false, &["khanacademy.org", "shared.example/x"]) };
        let rules = Rules { activities: vec![activity(1, false, &["poki.com", "shared.example"]), math], blocks: vec![] };
        // As a pane goes from page to page.
        let mut current = None;
        for (page, wanted) in [
            ("https://example.com/", (None, true)),
            ("https://khanacademy.org/", (Some(2), false)),
            // Still in it, and this page is candy.
            ("https://example.com/", (None, true)),
            ("https://shared.example/x", (Some(2), false)),
            ("https://shared.example/y", (Some(1), true)),
            ("https://shared.example/x", (Some(1), true)),
            ("about:blank", (None, true)),
        ] {
            current = rules.activity_at(current, &url(page));
            let Toward { activity, is_candy } = rules.toward(current, &url(page));
            assert_eq!((activity, is_candy), wanted, "{page}");
        }
    }

    #[test]
    fn a_mode_is_known_by_its_number() {
        for mode in [Mode::Playroom, Mode::Adventure] {
            assert_eq!(Mode::from_number(mode.number()), Some(mode));
        }
        assert_eq!((Mode::from_number(0), Mode::from_number(3)), (None, None));
    }
}
