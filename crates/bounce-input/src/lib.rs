//! Gamepad routing: which pane sees which physical pad, and what each pane's
//! pages see through the Gamepad API. Independent of Tauri and of the device
//! reader, so it is tested with recorded event sequences.
//!
//! The device reader turns hardware events into [`InputEvent`]s already in the
//! W3C "standard" gamepad layout; [`Router::apply`] folds them into pad state
//! and reports which panes need a new [`PaneSnapshot`].

use std::collections::{BTreeMap, HashMap};

pub use bounce_core::Pane;
use serde::Serialize;

/// Buttons in the W3C standard gamepad mapping.
pub const BUTTONS: usize = 17;
/// Axes in the W3C standard gamepad mapping.
pub const AXES: usize = 4;
/// A button whose value exceeds this reads as pressed.
pub const PRESSED_THRESHOLD: f32 = 0.1;

/// A physical pad, as the device reader names it for this run of the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct PadId(pub u32);

/// Where a pad's input goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Route {
    Off,
    Left,
    Right,
    Both,
}

impl Route {
    pub fn includes(self, pane: Pane) -> bool {
        matches!((self, pane), (Route::Both, _) | (Route::Left, Pane::Left) | (Route::Right, Pane::Right))
    }

    fn only(pane: Pane) -> Route {
        match pane {
            Pane::Left => Route::Left,
            Pane::Right => Route::Right,
        }
    }
}

/// One hardware event, already in standard-mapping indices.
#[derive(Clone, Debug, PartialEq)]
pub enum InputEvent {
    Connected { pad: PadId, name: String, vendor: Option<u16>, product: Option<u16> },
    Disconnected { pad: PadId },
    /// `value` in 0..=1.
    Button { pad: PadId, index: usize, value: f32 },
    /// `value` in -1..=1, positive right and down.
    Axis { pad: PadId, index: usize, value: f32 },
}

/// The set of panes whose snapshot changed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Changed {
    pub left: bool,
    pub right: bool,
}

impl Changed {
    pub const NONE: Changed = Changed { left: false, right: false };

    fn mark(&mut self, route: Route) {
        self.left |= route.includes(Pane::Left);
        self.right |= route.includes(Pane::Right);
    }

    pub fn includes(self, pane: Pane) -> bool {
        match pane {
            Pane::Left => self.left,
            Pane::Right => self.right,
        }
    }

    pub fn any(self) -> bool {
        self.left || self.right
    }

    pub fn panes(self) -> impl Iterator<Item = Pane> {
        Pane::ALL.into_iter().filter(move |p| self.includes(*p))
    }
}

/// A connected pad, as the toolbar lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PadSummary {
    pub id: PadId,
    pub name: String,
    pub route: Route,
}

/// What one pane's pages see for one pad.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PadView {
    /// The Gamepad API `index` in this pane.
    pub index: u32,
    /// The Gamepad API `id` string.
    pub id: String,
    /// Bumped on every change to this pad's buttons or axes.
    pub seq: u64,
    pub buttons: [f32; BUTTONS],
    /// Bit `i` set when button `i` is pressed.
    pub pressed: u32,
    pub axes: [f32; AXES],
}

/// Everything one pane's pages see, sent whole on every change.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PaneSnapshot {
    pub pads: Vec<PadView>,
}

struct Pad {
    name: String,
    gamepad_id: String,
    route: Route,
    seq: u64,
    buttons: [f32; BUTTONS],
    axes: [f32; AXES],
}

/// Pad state and routes for both panes.
#[derive(Default)]
pub struct Router {
    /// Connected pads, in connection order.
    pads: BTreeMap<PadId, Pad>,
    order: Vec<PadId>,
    /// The route a pad had when it disconnected, restored if it returns.
    remembered: HashMap<PadId, Route>,
    /// Per pane: pad -> Gamepad API index.
    slots: [BTreeMap<PadId, u32>; 2],
}

fn slot_of(pane: Pane) -> usize {
    match pane {
        Pane::Left => 0,
        Pane::Right => 1,
    }
}

/// The Gamepad API `id` for a pad, in the form Chromium uses.
pub fn gamepad_id(name: &str, vendor: Option<u16>, product: Option<u16>) -> String {
    match (vendor, product) {
        (Some(v), Some(p)) => format!("{name} (STANDARD GAMEPAD Vendor: {v:04x} Product: {p:04x})"),
        _ => format!("{name} (STANDARD GAMEPAD)"),
    }
}

impl Router {
    pub fn new() -> Router {
        Router::default()
    }

    /// Fold one event in; returns the panes whose snapshot changed.
    pub fn apply(&mut self, event: InputEvent) -> Changed {
        match event {
            InputEvent::Connected { pad, name, vendor, product } => {
                if self.pads.contains_key(&pad) {
                    return Changed::NONE;
                }
                let route = self.remembered.remove(&pad).unwrap_or_else(|| self.default_route());
                self.pads.insert(
                    pad,
                    Pad {
                        gamepad_id: gamepad_id(&name, vendor, product),
                        name,
                        route: Route::Off,
                        seq: 0,
                        buttons: [0.0; BUTTONS],
                        axes: [0.0; AXES],
                    },
                );
                self.order.push(pad);
                self.set_route(pad, route)
            }
            InputEvent::Disconnected { pad } => {
                let Some(route) = self.pads.get(&pad).map(|p| p.route) else {
                    return Changed::NONE;
                };
                let changed = self.set_route(pad, Route::Off);
                self.pads.remove(&pad);
                self.order.retain(|p| *p != pad);
                self.remembered.insert(pad, route);
                changed
            }
            InputEvent::Button { pad, index, value } => {
                let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
                let Some(slot) = p.buttons.get_mut(index) else { return Changed::NONE };
                let value = value.clamp(0.0, 1.0);
                if *slot == value {
                    return Changed::NONE;
                }
                *slot = value;
                p.seq += 1;
                let mut changed = Changed::NONE;
                changed.mark(p.route);
                changed
            }
            InputEvent::Axis { pad, index, value } => {
                let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
                let Some(slot) = p.axes.get_mut(index) else { return Changed::NONE };
                let value = value.clamp(-1.0, 1.0);
                if *slot == value {
                    return Changed::NONE;
                }
                *slot = value;
                p.seq += 1;
                let mut changed = Changed::NONE;
                changed.mark(p.route);
                changed
            }
        }
    }

    /// A new pad goes to the pane that has fewer pads; the left one on a tie.
    fn default_route(&self) -> Route {
        let count = |pane: Pane| self.slots[slot_of(pane)].len();
        if count(Pane::Right) < count(Pane::Left) { Route::Right } else { Route::Left }
    }

    /// Route a connected pad. A pane the pad leaves sees it disconnect, which
    /// releases everything it held there; a pane it joins sees it connect at
    /// the lowest free index. Returns the panes whose snapshot changed.
    pub fn set_route(&mut self, pad: PadId, route: Route) -> Changed {
        let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
        let old = p.route;
        p.route = route;
        let mut changed = Changed::NONE;
        for pane in Pane::ALL {
            let slots = &mut self.slots[slot_of(pane)];
            match (old.includes(pane), route.includes(pane)) {
                (true, false) => {
                    slots.remove(&pad);
                }
                (false, true) => {
                    let mut index = 0;
                    while slots.values().any(|i| *i == index) {
                        index += 1;
                    }
                    slots.insert(pad, index);
                }
                _ => continue,
            }
            changed.mark(Route::only(pane));
        }
        changed
    }

    /// Connected pads in connection order.
    pub fn pads(&self) -> Vec<PadSummary> {
        self.order
            .iter()
            .filter_map(|id| self.pads.get(id).map(|p| PadSummary { id: *id, name: p.name.clone(), route: p.route }))
            .collect()
    }

    /// What `pane`'s pages see, ordered by index.
    pub fn snapshot(&self, pane: Pane) -> PaneSnapshot {
        let mut pads: Vec<PadView> = self.slots[slot_of(pane)]
            .iter()
            .filter_map(|(id, index)| {
                let p = self.pads.get(id)?;
                let pressed = p
                    .buttons
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| **v > PRESSED_THRESHOLD)
                    .fold(0u32, |bits, (i, _)| bits | (1 << i));
                Some(PadView {
                    index: *index,
                    id: p.gamepad_id.clone(),
                    seq: p.seq,
                    buttons: p.buttons,
                    pressed,
                    axes: p.axes,
                })
            })
            .collect();
        pads.sort_by_key(|v| v.index);
        PaneSnapshot { pads }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: PadId = PadId(1);
    const B: PadId = PadId(2);
    const C: PadId = PadId(3);

    fn connect(pad: PadId) -> InputEvent {
        InputEvent::Connected { pad, name: format!("Pad {}", pad.0), vendor: Some(0x045e), product: Some(0x0b13) }
    }

    fn indices(r: &Router, pane: Pane) -> Vec<(u32, String)> {
        r.snapshot(pane).pads.into_iter().map(|v| (v.index, v.id)).collect()
    }

    fn routes(r: &Router) -> Vec<(PadId, Route)> {
        r.pads().into_iter().map(|p| (p.id, p.route)).collect()
    }

    #[test]
    fn new_pads_alternate_left_then_right() {
        let mut r = Router::new();
        assert_eq!(r.apply(connect(A)), Changed { left: true, right: false });
        assert_eq!(r.apply(connect(B)), Changed { left: false, right: true });
        assert_eq!(r.apply(connect(C)), Changed { left: true, right: false });
        assert_eq!(routes(&r), vec![(A, Route::Left), (B, Route::Right), (C, Route::Left)]);
        assert_eq!(r.snapshot(Pane::Left).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![0, 1]);
        assert_eq!(r.snapshot(Pane::Right).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![0]);
    }

    #[test]
    fn each_pane_numbers_its_own_pads_from_zero() {
        let mut r = Router::new();
        r.apply(connect(A));
        r.apply(connect(B));
        let id = gamepad_id("Pad 2", Some(0x045e), Some(0x0b13));
        assert_eq!(indices(&r, Pane::Right), vec![(0, id)]);
    }

    #[test]
    fn input_reaches_only_the_routed_pane() {
        let mut r = Router::new();
        r.apply(connect(A));
        r.apply(connect(B));
        let changed = r.apply(InputEvent::Button { pad: B, index: 0, value: 1.0 });
        assert_eq!(changed, Changed { left: false, right: true });
        assert_eq!(r.snapshot(Pane::Right).pads[0].pressed, 1);
        assert_eq!(r.snapshot(Pane::Left).pads[0].pressed, 0);
    }

    #[test]
    fn both_shows_one_pad_in_two_panes() {
        let mut r = Router::new();
        r.apply(connect(A));
        assert_eq!(r.set_route(A, Route::Both), Changed { left: false, right: true });
        assert_eq!(r.apply(InputEvent::Axis { pad: A, index: 1, value: -0.5 }), Changed { left: true, right: true });
        assert_eq!(r.snapshot(Pane::Left).pads[0].axes[1], -0.5);
        assert_eq!(r.snapshot(Pane::Right).pads[0].axes[1], -0.5);
    }

    #[test]
    fn off_hides_a_pad_everywhere() {
        let mut r = Router::new();
        r.apply(connect(A));
        assert_eq!(r.set_route(A, Route::Off), Changed { left: true, right: false });
        assert!(r.snapshot(Pane::Left).pads.is_empty());
        assert_eq!(r.apply(InputEvent::Button { pad: A, index: 0, value: 1.0 }), Changed::NONE);
    }

    #[test]
    fn moving_a_pad_takes_the_lowest_free_index_and_keeps_others() {
        let mut r = Router::new();
        r.apply(connect(A)); // left 0
        r.apply(connect(B)); // right 0
        r.apply(connect(C)); // left 1
        r.set_route(A, Route::Right); // left keeps C at 1; right gets A at 1
        assert_eq!(r.snapshot(Pane::Left).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![1]);
        assert_eq!(r.snapshot(Pane::Right).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![0, 1]);
        r.set_route(A, Route::Left); // index 0 is free again on the left
        assert_eq!(r.snapshot(Pane::Left).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![0, 1]);
    }

    #[test]
    fn held_input_survives_a_route_change_in_pad_state() {
        // The pane it leaves sees the pad disconnect; the pane it joins sees
        // its current state, so a button still held is still pressed there.
        let mut r = Router::new();
        r.apply(connect(A));
        r.apply(InputEvent::Button { pad: A, index: 7, value: 0.8 });
        r.set_route(A, Route::Right);
        assert!(r.snapshot(Pane::Left).pads.is_empty());
        let right = r.snapshot(Pane::Right);
        assert_eq!(right.pads[0].buttons[7], 0.8);
        assert_eq!(right.pads[0].pressed, 1 << 7);
    }

    #[test]
    fn a_returning_pad_keeps_its_route() {
        let mut r = Router::new();
        r.apply(connect(A));
        r.set_route(A, Route::Both);
        assert_eq!(r.apply(InputEvent::Disconnected { pad: A }), Changed { left: true, right: true });
        assert!(r.pads().is_empty());
        assert!(r.snapshot(Pane::Left).pads.is_empty());
        r.apply(connect(A));
        assert_eq!(routes(&r), vec![(A, Route::Both)]);
    }

    #[test]
    fn a_reconnected_pad_starts_released() {
        let mut r = Router::new();
        r.apply(connect(A));
        r.apply(InputEvent::Button { pad: A, index: 0, value: 1.0 });
        r.apply(InputEvent::Disconnected { pad: A });
        r.apply(connect(A));
        assert_eq!(r.snapshot(Pane::Left).pads[0].pressed, 0);
    }

    #[test]
    fn unknown_pads_indices_and_repeats_change_nothing() {
        let mut r = Router::new();
        assert_eq!(r.apply(InputEvent::Button { pad: A, index: 0, value: 1.0 }), Changed::NONE);
        assert_eq!(r.apply(InputEvent::Disconnected { pad: A }), Changed::NONE);
        r.apply(connect(A));
        assert_eq!(r.apply(connect(A)), Changed::NONE);
        assert_eq!(r.apply(InputEvent::Button { pad: A, index: BUTTONS, value: 1.0 }), Changed::NONE);
        assert_eq!(r.apply(InputEvent::Axis { pad: A, index: AXES, value: 1.0 }), Changed::NONE);
        r.apply(InputEvent::Axis { pad: A, index: 0, value: 0.25 });
        let seq = r.snapshot(Pane::Left).pads[0].seq;
        assert_eq!(r.apply(InputEvent::Axis { pad: A, index: 0, value: 0.25 }), Changed::NONE);
        assert_eq!(r.snapshot(Pane::Left).pads[0].seq, seq);
    }

    #[test]
    fn values_are_clamped_and_threshold_decides_pressed() {
        let mut r = Router::new();
        r.apply(connect(A));
        r.apply(InputEvent::Button { pad: A, index: 6, value: PRESSED_THRESHOLD });
        r.apply(InputEvent::Button { pad: A, index: 7, value: 2.0 });
        r.apply(InputEvent::Axis { pad: A, index: 0, value: -3.0 });
        let v = &r.snapshot(Pane::Left).pads[0];
        assert_eq!(v.pressed, 1 << 7);
        assert_eq!(v.buttons[7], 1.0);
        assert_eq!(v.axes[0], -1.0);
    }

    #[test]
    fn snapshot_serializes_as_the_shim_reads_it() {
        let mut r = Router::new();
        r.apply(InputEvent::Connected { pad: A, name: "X".into(), vendor: None, product: None });
        let json = serde_json_like(&r.snapshot(Pane::Left));
        assert!(json.starts_with("{\"pads\":[{\"index\":0,\"id\":\"X (STANDARD GAMEPAD)\",\"seq\":0,\"buttons\":["));
        assert!(json.contains("\"pressed\":0,\"axes\":[0.0,0.0,0.0,0.0]"));
    }

    fn serde_json_like(s: &PaneSnapshot) -> String {
        serde_json::to_string(s).unwrap()
    }
}
