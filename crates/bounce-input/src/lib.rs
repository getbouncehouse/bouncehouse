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

mod pointer;
pub use pointer::{Pointer, PointerEvent, PointerInput};

/// Buttons in the W3C standard gamepad mapping.
pub const BUTTONS: usize = 17;
/// Axes in the W3C standard gamepad mapping.
pub const AXES: usize = 4;
/// A button whose value exceeds this reads as pressed.
pub const PRESSED_THRESHOLD: f32 = 0.1;
/// The A button and the right trigger: either presses the pointer.
const POINTER_PRESS: [usize; 2] = [0, 7];
/// The left trigger: a pad is a mouse while it is held.
const POINTER_HOLD: usize = 6;
/// How far in the trigger starts a hold, and ends one: apart, so a trigger
/// resting between them does not flicker.
const HOLD_STARTS: f32 = 0.3;
const HOLD_ENDS: f32 = 0.2;
/// Clicking both sticks at once turns a pad into a mouse, or back.
const STICK_CLICKS: [usize; 2] = [10, 11];

/// How far a button or a stick moves to be someone's doing. A worn stick
/// rests off center, and trembles there by less.
const USED_MOVE: f32 = 0.15;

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
    Third,
    Fourth,
    All,
}

impl Route {
    pub fn includes(self, pane: Pane) -> bool {
        self == Route::All || self == Route::only(pane)
    }

    fn only(pane: Pane) -> Route {
        match pane {
            Pane::Left => Route::Left,
            Pane::Right => Route::Right,
            Pane::Third => Route::Third,
            Pane::Fourth => Route::Fourth,
        }
    }

    /// Where it reaches while only the first `open` panes are: a closed
    /// pane's pads go round the open ones, so no pane gets them all.
    fn among(self, open: usize) -> Route {
        match Pane::ALL.into_iter().find(|pane| self == Route::only(*pane)) {
            Some(pane) => Route::only(Pane::ALL[pane.index() % open]),
            None => self,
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
pub struct Changed([bool; Pane::COUNT]);

impl Changed {
    pub const NONE: Changed = Changed([false; Pane::COUNT]);
    pub const ALL: Changed = Changed([true; Pane::COUNT]);

    pub fn only(pane: Pane) -> Changed {
        Changed(Pane::ALL.map(|p| p == pane))
    }

    /// The panes in either.
    #[must_use]
    pub fn and(self, other: Changed) -> Changed {
        Changed(std::array::from_fn(|i| self.0[i] || other.0[i]))
    }

    fn mark(&mut self, route: Route) {
        *self = self.and(Changed(Pane::ALL.map(|pane| route.includes(pane))));
    }

    pub fn includes(self, pane: Pane) -> bool {
        self.0[pane.index()]
    }

    pub fn any(self) -> bool {
        self != Changed::NONE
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
    /// Where it reaches now: an open pane, all of them, or none.
    pub route: Route,
    /// Whether it is set to be a mouse, not only while its trigger is held.
    pub pointer: bool,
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
    /// Whether a pad is being a mouse in this pane.
    pub pointing: bool,
}

struct Pad {
    name: String,
    gamepad_id: String,
    route: Route,
    /// How many panes are open.
    open: usize,
    /// Set to be a mouse: it moves the pointer in its panes, whose pages do not see it.
    pointer: bool,
    /// The trigger that makes it a mouse is held: pages see it at rest.
    holding: bool,
    /// Buttons, one bit each, that were down when it stopped being a mouse:
    /// pages see them up until they are let go.
    spent: u32,
    seq: u64,
    buttons: [f32; BUTTONS],
    axes: [f32; AXES],
    /// Where each button and each axis was when it last moved that far.
    used_at: [f32; BUTTONS + AXES],
}

impl Pad {
    /// The panes its route reaches now.
    fn reaches(&self) -> Route {
        self.route.among(self.open)
    }

    /// Where pages see this pad: nowhere while it is being a mouse.
    fn seen(&self) -> Route {
        if self.pointer { Route::Off } else { self.reaches() }
    }

    /// Whether a control now at `value` was moved by someone: `BUTTONS`
    /// buttons, then the axes.
    fn used(&mut self, control: usize, value: f32) -> bool {
        let used = (value - self.used_at[control]).abs() > USED_MOVE;
        if used {
            self.used_at[control] = value;
        }
        used
    }

    /// The buttons that are down, one bit each.
    fn down(&self) -> u32 {
        (0..BUTTONS).filter(|b| self.pressed(*b)).fold(0, |bits, b| bits | (1 << b))
    }

    fn pressed(&self, button: usize) -> bool {
        self.buttons[button] > PRESSED_THRESHOLD
    }

    fn pointing(&self) -> bool {
        self.pointer || self.holding
    }

    /// The buttons and axes pages see. Never the trigger that makes it a mouse.
    fn visible(&self) -> ([f32; BUTTONS], [f32; AXES]) {
        if self.holding {
            return ([0.0; BUTTONS], [0.0; AXES]);
        }
        let mut buttons = self.buttons;
        for (i, value) in buttons.iter_mut().enumerate() {
            if i == POINTER_HOLD || self.spent & (1 << i) != 0 {
                *value = 0.0;
            }
        }
        (buttons, self.axes)
    }

    /// Changes the pad, and keeps what a mouse was doing from reaching pages
    /// when it stops being one. True if what they see changed.
    fn change(&mut self, change: impl FnOnce(&mut Pad)) -> bool {
        let (was, pointed) = (self.visible(), self.pointing());
        change(self);
        let down = self.down();
        self.spent = if pointed && !self.pointing() { down } else { self.spent & down };
        let changed = self.visible() != was;
        self.seq += u64::from(changed);
        changed
    }
}

/// Pad state and routes for every pane.
pub struct Router {
    /// Connected pads, in connection order.
    pads: BTreeMap<PadId, Pad>,
    order: Vec<PadId>,
    /// The route a pad had when it disconnected, and whether it was being a
    /// mouse, restored if it returns.
    remembered: HashMap<PadId, (Route, bool)>,
    /// Per pane: pad -> Gamepad API index.
    slots: [BTreeMap<PadId, u32>; Pane::COUNT],
    /// How many panes are open: the first that many.
    open: usize,
    /// The panes someone used a pad in, since that was last asked, the last one at the end.
    used: Vec<Pane>,
    /// Panes whose page sees every pad at rest.
    resting: [bool; Pane::COUNT],
    /// Per pane, each pad's buttons, one bit each, that were down when its page
    /// last stopped seeing them at rest: it sees them up until they are let go.
    rested: [BTreeMap<PadId, u32>; Pane::COUNT],
}

impl Default for Router {
    /// Every pane open.
    fn default() -> Router {
        Router { pads: BTreeMap::new(), order: Vec::new(), remembered: HashMap::new(), slots: Default::default(), open: Pane::COUNT, used: Vec::new(), resting: Default::default(), rested: Default::default() }
    }
}

/// The Gamepad API `id` for a pad, in the form Chromium uses.
pub fn gamepad_id(name: &str, vendor: Option<u16>, product: Option<u16>) -> String {
    match (vendor, product) {
        (Some(v), Some(p)) => format!("{name} (STANDARD GAMEPAD Vendor: {v:04x} Product: {p:04x})"),
        _ => format!("{name} (STANDARD GAMEPAD)"),
    }
}

fn note_use(used: &mut Vec<Pane>, route: Route) {
    let reached = |pane: &Pane| route.includes(*pane);
    used.retain(|pane| !reached(pane));
    used.extend(Pane::ALL.into_iter().filter(reached));
}

impl Router {
    pub fn new() -> Router {
        Router::default()
    }

    /// Fold one event in; returns the panes whose snapshot changed.
    pub fn apply(&mut self, event: InputEvent) -> Changed {
        self.with_pointing(|r| r.fold(event))
    }

    /// Adds the panes a pointer came to or left to those `change` returns.
    fn with_pointing(&mut self, change: impl FnOnce(&mut Router) -> Changed) -> Changed {
        let pointing = |r: &Router| Pane::ALL.map(|pane| r.pointer_input(pane).is_some());
        let was = pointing(self);
        let changed = change(self);
        let now = pointing(self);
        changed.and(Changed(std::array::from_fn(|i| was[i] != now[i])))
    }

    fn fold(&mut self, event: InputEvent) -> Changed {
        match event {
            InputEvent::Connected { pad, name, vendor, product } => {
                if self.pads.contains_key(&pad) {
                    return Changed::NONE;
                }
                let (route, pointer) = self.remembered.remove(&pad).unwrap_or_else(|| (self.default_route(), false));
                self.pads.insert(
                    pad,
                    Pad {
                        gamepad_id: gamepad_id(&name, vendor, product),
                        name,
                        route: Route::Off,
                        open: self.open,
                        pointer,
                        holding: false,
                        spent: 0,
                        seq: 0,
                        buttons: [0.0; BUTTONS],
                        axes: [0.0; AXES],
                        used_at: [0.0; BUTTONS + AXES],
                    },
                );
                self.order.push(pad);
                self.set_route(pad, route)
            }
            InputEvent::Disconnected { pad } => {
                let Some(was) = self.pads.get(&pad).map(|p| (p.route, p.pointer)) else {
                    return Changed::NONE;
                };
                let changed = self.set_route(pad, Route::Off);
                self.pads.remove(&pad);
                self.rested.iter_mut().for_each(|rested| {
                    rested.remove(&pad);
                });
                self.order.retain(|p| *p != pad);
                self.remembered.insert(pad, was);
                changed
            }
            InputEvent::Button { pad, index, value } => {
                let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
                let Some(slot) = p.buttons.get(index) else { return Changed::NONE };
                let value = value.clamp(0.0, 1.0);
                if *slot == value {
                    return Changed::NONE;
                }
                let was_pressed = *slot > PRESSED_THRESHOLD;
                if p.used(index, value) {
                    note_use(&mut self.used, p.reaches());
                }
                let mut changed = Changed::NONE;
                let shows = p.change(|p| {
                    p.buttons[index] = value;
                    if index == POINTER_HOLD {
                        p.holding = value > if p.holding { HOLD_ENDS } else { HOLD_STARTS };
                    }
                });
                let down = p.down();
                for rested in &mut self.rested {
                    if let Some(buttons) = rested.get_mut(&pad) {
                        *buttons &= down;
                    }
                }
                if shows {
                    changed.mark(p.seen());
                }
                if STICK_CLICKS.contains(&index) && !was_pressed && STICK_CLICKS.iter().all(|b| p.pressed(*b)) {
                    let pointer = !p.pointer;
                    let c = self.set_pointer(pad, pointer);
                    changed = changed.and(c);
                }
                changed
            }
            InputEvent::Axis { pad, index, value } => {
                let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
                let Some(slot) = p.axes.get(index) else { return Changed::NONE };
                let value = value.clamp(-1.0, 1.0);
                if *slot == value {
                    return Changed::NONE;
                }
                if p.used(BUTTONS + index, value) {
                    note_use(&mut self.used, p.reaches());
                }
                let mut changed = Changed::NONE;
                if p.change(|p| p.axes[index] = value) {
                    changed.mark(p.seen());
                }
                changed
            }
        }
    }

    /// A new pad goes to the open pane that has fewer pads, the first on a
    /// tie. Among the routes that reach it, a closed pane's included, it takes
    /// the one fewest pads have, so the pads spread out when more panes open.
    fn default_route(&self) -> Route {
        let count = |route: Route, of: fn(&Pad) -> Route| self.pads.values().filter(|p| matches!(of(p), Route::All) || of(p) == route).count();
        let route = |pane: Pane| Route::only(pane);
        let fewest = Pane::ALL.into_iter().min_by_key(|pane| {
            let reached = route(*pane).among(self.open);
            (count(reached, Pad::reaches), Pane::ALL.into_iter().position(|p| route(p) == reached), count(route(*pane), |p| p.route))
        });
        fewest.map_or(Route::Left, route)
    }

    /// Route a connected pad. A pane the pad leaves sees it disconnect, which
    /// releases everything it held there; a pane it joins sees it connect at
    /// the lowest free index. Returns the panes whose snapshot changed.
    pub fn set_route(&mut self, pad: PadId, route: Route) -> Changed {
        self.with_pointing(|r| r.reroute(pad, route))
    }

    fn reroute(&mut self, pad: PadId, route: Route) -> Changed {
        let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
        let old = p.seen();
        p.route = route;
        let new = p.seen();
        self.reseat(pad, old, new)
    }

    /// Makes a connected pad a mouse in the panes it is routed to, or a pad
    /// again. Pages there see it disconnect, or connect. Returns the panes
    /// whose snapshot changed.
    pub fn set_pointer(&mut self, pad: PadId, pointer: bool) -> Changed {
        self.with_pointing(|r| r.repoint(pad, pointer))
    }

    fn repoint(&mut self, pad: PadId, pointer: bool) -> Changed {
        let Some(p) = self.pads.get_mut(&pad) else { return Changed::NONE };
        let old = p.seen();
        p.change(|p| p.pointer = pointer);
        let new = p.seen();
        self.reseat(pad, old, new)
    }

    /// Opens the first `open` panes and closes the rest. A pad routed to a
    /// closed pane reaches an open one until its own opens. Returns the panes
    /// whose snapshot changed.
    pub fn set_open(&mut self, open: usize) -> Changed {
        let open = open.clamp(1, Pane::COUNT);
        self.with_pointing(|r| {
            r.open = open;
            let mut changed = Changed::NONE;
            for id in r.order.clone() {
                let Some(p) = r.pads.get_mut(&id) else { continue };
                let old = p.seen();
                p.open = open;
                let new = p.seen();
                changed = changed.and(r.reseat(id, old, new));
            }
            changed
        })
    }

    /// Shows `pane`'s page every pad at rest, or what they do again. A button
    /// still down then was not pressed for the page, which sees it once it is
    /// pressed again. A pad there is a mouse as before.
    pub fn set_resting(&mut self, pane: Pane, resting: bool) -> Changed {
        let index = pane.index();
        if std::mem::replace(&mut self.resting[index], resting) == resting {
            return Changed::NONE;
        }
        self.rested[index] = if resting { BTreeMap::new() } else { self.pads.iter().map(|(id, p)| (*id, p.down())).collect() };
        for id in self.slots[index].keys() {
            if let Some(p) = self.pads.get_mut(id) {
                p.seq += 1;
            }
        }
        Changed::only(pane)
    }

    /// What the pads being a mouse in `pane` ask of its pointer; None if none
    /// is, or if `pane` is closed.
    pub fn pointer_input(&self, pane: Pane) -> Option<PointerInput> {
        if pane.index() >= self.open {
            return None;
        }
        self.pads.values().filter(|p| p.pointing() && p.reaches().includes(pane)).fold(None, |all, p| {
            let mut all: PointerInput = all.unwrap_or_default();
            for i in 0..2 {
                all.stick[i] = (all.stick[i] + p.axes[i]).clamp(-1.0, 1.0);
                all.scroll[i] = (all.scroll[i] + p.axes[2 + i]).clamp(-1.0, 1.0);
            }
            all.held |= POINTER_PRESS.iter().any(|b| p.pressed(*b));
            Some(all)
        })
    }

    /// Moves a pad between the panes whose pages see it.
    fn reseat(&mut self, pad: PadId, old: Route, new: Route) -> Changed {
        let mut changed = Changed::NONE;
        for pane in Pane::ALL {
            let slots = &mut self.slots[pane.index()];
            match (old.includes(pane), new.includes(pane)) {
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

    /// Where to draw a pad on the built-in controller check, including gaps.
    pub fn pad_index(&self, pane: Pane, pad: PadId) -> Option<u32> {
        self.slots[pane.index()].get(&pad).copied()
    }

    /// The panes someone has used a pad in since this was last asked, the one
    /// used last at the end. A pad being a mouse uses its panes too.
    pub fn take_used(&mut self) -> Vec<Pane> {
        std::mem::take(&mut self.used)
    }

    /// Connected pads in connection order.
    pub fn pads(&self) -> Vec<PadSummary> {
        self.order
            .iter()
            .filter_map(|id| self.pads.get(id).map(|p| PadSummary { id: *id, name: p.name.clone(), route: p.reaches(), pointer: p.pointer }))
            .collect()
    }

    /// What `pane`'s pages see, ordered by index.
    pub fn snapshot(&self, pane: Pane) -> PaneSnapshot {
        let mut pads: Vec<PadView> = self.slots[pane.index()]
            .iter()
            .filter_map(|(id, index)| {
                let p = self.pads.get(id)?;
                let (mut buttons, mut axes) = p.visible();
                if self.resting[pane.index()] {
                    (buttons, axes) = ([0.0; BUTTONS], [0.0; AXES]);
                }
                let rested = self.rested[pane.index()].get(id).copied().unwrap_or(0);
                buttons.iter_mut().enumerate().filter(|(i, _)| rested & (1 << i) != 0).for_each(|(_, value)| *value = 0.0);
                let pressed = buttons
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| **v > PRESSED_THRESHOLD)
                    .fold(0u32, |bits, (i, _)| bits | (1 << i));
                Some(PadView {
                    index: *index,
                    id: p.gamepad_id.clone(),
                    seq: p.seq,
                    buttons,
                    pressed,
                    axes,
                })
            })
            .collect();
        pads.sort_by_key(|v| v.index);
        PaneSnapshot { pads, pointing: self.pointer_input(pane).is_some() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: PadId = PadId(1);
    const B: PadId = PadId(2);
    const C: PadId = PadId(3);

    /// A router with two panes open.
    fn two() -> Router {
        let mut r = Router::new();
        r.set_open(2);
        r
    }

    fn changed(panes: &[Pane]) -> Changed {
        panes.iter().fold(Changed::NONE, |all, pane| all.and(Changed::only(*pane)))
    }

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
    fn a_pane_is_used_by_presses_and_pushes_not_by_a_stick_at_rest() {
        let mut r = two();
        r.apply(connect(A));
        r.apply(connect(B));
        assert!(r.take_used().is_empty());
        let (button, axis) = (|pad, value| InputEvent::Button { pad, index: 0, value }, |pad, value| InputEvent::Axis { pad, index: 0, value });
        r.apply(button(B, 1.0));
        r.apply(button(A, 1.0));
        assert_eq!(r.take_used(), [Pane::Right, Pane::Left]);
        r.apply(button(A, 0.0));
        r.apply(button(B, 0.0));
        r.apply(button(A, 1.0));
        assert_eq!(r.take_used(), [Pane::Right, Pane::Left]);
        // A worn stick rests at 0.3 and trembles.
        r.apply(axis(A, 0.3));
        r.take_used();
        for value in [0.28, 0.31, 0.25, 0.35, 0.3] {
            r.apply(axis(A, value));
        }
        assert!(r.take_used().is_empty());
        r.apply(axis(A, 0.9));
        assert_eq!(r.take_used(), [Pane::Left]);
        // A mouse uses its pane, and a pad routed nowhere uses none.
        r.set_pointer(A, true);
        r.apply(axis(A, 0.0));
        assert_eq!(r.take_used(), [Pane::Left]);
        r.set_route(A, Route::Off);
        r.apply(axis(A, 0.9));
        assert!(r.take_used().is_empty());
    }

    #[test]
    fn a_resting_pane_sees_its_pads_at_rest_and_no_press_from_meanwhile() {
        let mut r = two();
        r.apply(connect(A));
        r.set_route(A, Route::All);
        let button = |index, value| InputEvent::Button { pad: A, index, value };
        let sees = |r: &Router, pane| {
            let pad = &r.snapshot(pane).pads[0];
            (pad.pressed, pad.axes[0])
        };
        r.apply(button(0, 1.0));
        r.apply(InputEvent::Axis { pad: A, index: 0, value: 1.0 });
        let seq = r.snapshot(Pane::Left).pads[0].seq;
        assert_eq!(r.set_resting(Pane::Left, true), Changed::only(Pane::Left));
        assert_eq!(r.set_resting(Pane::Left, true), Changed::NONE);
        assert!(r.snapshot(Pane::Left).pads[0].seq > seq);
        // Connected still, and only that pane's page is told nothing.
        r.apply(button(1, 1.0));
        assert_eq!((sees(&r, Pane::Left), sees(&r, Pane::Right)), ((0, 0.0), (0b11, 1.0)));
        // The pad is a mouse there as anywhere.
        r.apply(button(POINTER_HOLD, 1.0));
        assert!(r.pointer_input(Pane::Left).is_some_and(|input| input.held && input.moving()));
        r.apply(button(POINTER_HOLD, 0.0));
        r.apply(button(0, 0.0));
        r.apply(button(0, 1.0));
        r.set_resting(Pane::Left, false);
        // What was down meanwhile reaches the page once it is pressed again.
        assert_eq!(sees(&r, Pane::Left), (0, 1.0));
        r.apply(button(0, 0.0));
        r.apply(button(0, 1.0));
        assert_eq!(sees(&r, Pane::Left), (0b1, 1.0));
        r.apply(button(1, 0.0));
        r.apply(button(1, 1.0));
        assert_eq!(sees(&r, Pane::Left), (0b11, 1.0));
    }

    #[test]
    fn new_pads_alternate_left_then_right() {
        let mut r = two();
        assert_eq!(r.apply(connect(A)), Changed::only(Pane::Left));
        assert_eq!(r.apply(connect(B)), Changed::only(Pane::Right));
        assert_eq!(r.apply(connect(C)), Changed::only(Pane::Left));
        assert_eq!(routes(&r), vec![(A, Route::Left), (B, Route::Right), (C, Route::Left)]);
        assert_eq!(r.snapshot(Pane::Left).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![0, 1]);
        assert_eq!(r.snapshot(Pane::Right).pads.iter().map(|v| v.index).collect::<Vec<_>>(), vec![0]);
    }

    #[test]
    fn each_pane_numbers_its_own_pads_from_zero() {
        let mut r = two();
        r.apply(connect(A));
        r.apply(connect(B));
        let id = gamepad_id("Pad 2", Some(0x045e), Some(0x0b13));
        assert_eq!(indices(&r, Pane::Right), vec![(0, id)]);
    }

    #[test]
    fn input_reaches_only_the_routed_pane() {
        let mut r = two();
        r.apply(connect(A));
        r.apply(connect(B));
        let changed = r.apply(InputEvent::Button { pad: B, index: 0, value: 1.0 });
        assert_eq!(changed, Changed::only(Pane::Right));
        assert_eq!(r.snapshot(Pane::Right).pads[0].pressed, 1);
        assert_eq!(r.snapshot(Pane::Left).pads[0].pressed, 0);
    }

    #[test]
    fn all_shows_one_pad_in_every_pane() {
        let mut r = two();
        r.apply(connect(A));
        // A closed pane is told too: it has no page to hear it.
        assert_eq!(r.set_route(A, Route::All), changed(&[Pane::Right, Pane::Third, Pane::Fourth]));
        assert_eq!(r.apply(InputEvent::Axis { pad: A, index: 1, value: -0.5 }), Changed::ALL);
        assert_eq!(r.snapshot(Pane::Left).pads[0].axes[1], -0.5);
        assert_eq!(r.snapshot(Pane::Right).pads[0].axes[1], -0.5);
    }

    #[test]
    fn off_hides_a_pad_everywhere() {
        let mut r = two();
        r.apply(connect(A));
        assert_eq!(r.set_route(A, Route::Off), Changed::only(Pane::Left));
        assert!(r.snapshot(Pane::Left).pads.is_empty());
        assert_eq!(r.apply(InputEvent::Button { pad: A, index: 0, value: 1.0 }), Changed::NONE);
    }

    #[test]
    fn moving_a_pad_takes_the_lowest_free_index_and_keeps_others() {
        let mut r = two();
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
        let mut r = two();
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
        let mut r = two();
        r.apply(connect(A));
        r.set_route(A, Route::All);
        assert_eq!(r.apply(InputEvent::Disconnected { pad: A }), Changed::ALL);
        assert!(r.pads().is_empty());
        assert!(r.snapshot(Pane::Left).pads.is_empty());
        r.apply(connect(A));
        assert_eq!(routes(&r), vec![(A, Route::All)]);
    }

    #[test]
    fn a_reconnected_pad_starts_released() {
        let mut r = two();
        r.apply(connect(A));
        r.apply(InputEvent::Button { pad: A, index: 0, value: 1.0 });
        r.apply(InputEvent::Disconnected { pad: A });
        r.apply(connect(A));
        assert_eq!(r.snapshot(Pane::Left).pads[0].pressed, 0);
    }

    #[test]
    fn unknown_pads_indices_and_repeats_change_nothing() {
        let mut r = two();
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
        let mut r = two();
        r.apply(connect(A));
        r.apply(InputEvent::Button { pad: A, index: 6, value: PRESSED_THRESHOLD });
        r.apply(InputEvent::Button { pad: A, index: 7, value: 2.0 });
        r.apply(InputEvent::Axis { pad: A, index: 0, value: -3.0 });
        let v = &r.snapshot(Pane::Left).pads[0];
        assert_eq!(v.pressed, 1 << 7);
        assert_eq!(v.buttons[7], 1.0);
        assert_eq!(v.axes[0], -1.0);
    }

    fn press(r: &mut Router, pad: PadId, index: usize, value: f32) -> Changed {
        r.apply(InputEvent::Button { pad, index, value })
    }

    #[test]
    fn a_pad_being_a_mouse_points_in_its_pane_and_pages_do_not_see_it() {
        let mut r = two();
        r.apply(connect(A));
        r.apply(connect(B));
        assert_eq!(r.pointer_input(Pane::Right), None);
        assert_eq!(r.set_pointer(B, true), Changed::only(Pane::Right));
        assert!(r.snapshot(Pane::Right).pads.is_empty());
        assert_eq!(r.apply(InputEvent::Axis { pad: B, index: 0, value: 0.5 }), Changed::NONE);
        press(&mut r, B, 0, 1.0);
        assert_eq!(r.pointer_input(Pane::Right), Some(PointerInput { stick: [0.5, 0.0], scroll: [0.0; 2], held: true }));
        assert_eq!(r.pointer_input(Pane::Left), None);
        // Its route is its own still: it moves the pointer to the other pane.
        assert!(r.snapshot(Pane::Right).pointing);
        assert_eq!(r.set_route(B, Route::Left), changed(&[Pane::Left, Pane::Right]));
        assert!(r.snapshot(Pane::Left).pointing && !r.snapshot(Pane::Right).pointing);
        assert_eq!(r.pointer_input(Pane::Right), None);
        assert!(r.pointer_input(Pane::Left).is_some());
        assert_eq!(r.snapshot(Pane::Left).pads.len(), 1);
        assert_eq!(r.set_pointer(B, false), Changed::only(Pane::Left));
        assert_eq!(r.snapshot(Pane::Left).pads[1].index, 1);
    }

    #[test]
    fn clicking_both_sticks_makes_a_pad_a_mouse_and_back() {
        let mut r = two();
        r.apply(connect(A));
        press(&mut r, A, 10, 1.0);
        assert!(!r.pads()[0].pointer);
        assert_eq!(press(&mut r, A, 11, 1.0), Changed::only(Pane::Left));
        assert!(r.pads()[0].pointer);
        // Holding them does not turn it back; letting go and clicking again does.
        press(&mut r, A, 11, 0.9);
        assert!(r.pads()[0].pointer);
        press(&mut r, A, 11, 0.0);
        press(&mut r, A, 11, 1.0);
        assert!(!r.pads()[0].pointer);
        assert_eq!(r.snapshot(Pane::Left).pads.len(), 1);
    }

    #[test]
    fn holding_the_left_trigger_is_a_mouse_and_pages_see_the_pad_at_rest() {
        let mut r = two();
        r.apply(connect(A));
        r.apply(InputEvent::Axis { pad: A, index: 0, value: 1.0 });
        // A light touch does nothing, and no page hears of it.
        assert_eq!(press(&mut r, A, 6, 0.25), Changed::NONE);
        assert_eq!(r.pointer_input(Pane::Left), None);
        assert_eq!(press(&mut r, A, 6, 0.5), Changed::only(Pane::Left));
        assert_eq!(press(&mut r, A, 6, 0.25), Changed::NONE);
        assert_eq!(press(&mut r, A, 0, 1.0), Changed::NONE);
        assert_eq!(r.pointer_input(Pane::Left), Some(PointerInput { stick: [1.0, 0.0], scroll: [0.0; 2], held: true }));
        // Still connected, with nothing pressed or pushed.
        let v = &r.snapshot(Pane::Left).pads[0];
        assert_eq!((v.pressed, v.axes), (0, [0.0; AXES]));
        // Let go with A down: the click ends there, and the game never sees it.
        assert_eq!(press(&mut r, A, 6, 0.1), Changed::only(Pane::Left));
        assert_eq!(r.pointer_input(Pane::Left), None);
        let v = &r.snapshot(Pane::Left).pads[0];
        assert_eq!((v.pressed, v.axes[0], v.buttons[6]), (0, 1.0, 0.0));
        press(&mut r, A, 0, 0.0);
        press(&mut r, A, 0, 1.0);
        assert_eq!(r.snapshot(Pane::Left).pads[0].pressed, 1);
    }

    #[test]
    fn a_mouse_still_counts_toward_its_pane_and_returns_as_a_mouse() {
        let mut r = two();
        r.apply(connect(A));
        r.set_pointer(A, true);
        r.apply(connect(B));
        assert_eq!(routes(&r), vec![(A, Route::Left), (B, Route::Right)]);
        r.apply(InputEvent::Disconnected { pad: A });
        assert_eq!(r.pointer_input(Pane::Left), None);
        r.apply(connect(A));
        assert!(r.pointer_input(Pane::Left).is_some());
        assert!(r.snapshot(Pane::Left).pads.is_empty());
    }

    const D: PadId = PadId(4);

    fn seen(r: &Router) -> [Vec<u32>; Pane::COUNT] {
        Pane::ALL.map(|pane| r.snapshot(pane).pads.iter().map(|p| p.index).collect())
    }

    #[test]
    fn four_pads_take_a_pane_each() {
        let mut r = Router::new();
        for pad in [A, B, C, D] {
            r.apply(connect(pad));
        }
        assert_eq!(routes(&r), vec![(A, Route::Left), (B, Route::Right), (C, Route::Third), (D, Route::Fourth)]);
        assert_eq!(press(&mut r, C, 0, 1.0), Changed::only(Pane::Third));
        r.set_route(A, Route::Fourth);
        r.apply(connect(PadId(5)));
        assert_eq!(r.pads()[4].route, Route::Left);
    }

    #[test]
    fn a_closed_panes_pads_go_round_the_open_ones_and_return() {
        let mut r = Router::new();
        for pad in [A, B, C, D] {
            r.apply(connect(pad));
        }
        assert_eq!(r.set_open(2), Changed::ALL);
        assert_eq!(routes(&r), vec![(A, Route::Left), (B, Route::Right), (C, Route::Left), (D, Route::Right)]);
        assert_eq!(seen(&r), [vec![0, 1], vec![0, 1], vec![], vec![]]);
        assert_eq!(r.set_open(3), changed(&[Pane::Left, Pane::Right, Pane::Third]));
        assert_eq!(routes(&r)[2..], [(C, Route::Third), (D, Route::Left)]);
        r.set_open(1);
        assert_eq!(seen(&r)[0], vec![0, 1, 2, 3]);
        // As a mouse it points there too, and off is still off.
        r.set_pointer(B, true);
        assert!(r.pointer_input(Pane::Left).is_some());
        r.set_route(A, Route::Off);
        r.set_open(4);
        assert_eq!(routes(&r), vec![(A, Route::Off), (B, Route::Right), (C, Route::Third), (D, Route::Fourth)]);
        assert!(r.pointer_input(Pane::Right).is_some());
    }

    #[test]
    fn a_mouse_routed_to_all_points_only_in_the_open_panes() {
        let mut r = Router::new();
        r.apply(connect(A));
        r.set_route(A, Route::All);
        r.set_pointer(A, true);
        assert!(Pane::ALL.iter().all(|pane| r.snapshot(*pane).pointing));
        assert_eq!(r.set_open(2), changed(&[Pane::Third, Pane::Fourth]));
        assert!(r.pointer_input(Pane::Right).is_some());
        assert_eq!(r.pointer_input(Pane::Third), None);
        assert!(!r.snapshot(Pane::Fourth).pointing);
        assert_eq!(r.set_open(4), changed(&[Pane::Third, Pane::Fourth]));
        assert!(r.pointer_input(Pane::Third).is_some());
    }

    #[test]
    fn pads_connected_to_few_panes_spread_out_when_more_open() {
        let mut r = Router::new();
        r.set_open(1);
        for pad in [A, B, C, D] {
            r.apply(connect(pad));
        }
        assert!(routes(&r).iter().all(|(_, route)| *route == Route::Left));
        r.set_open(4);
        assert_eq!(seen(&r), [vec![0], vec![0], vec![0], vec![0]]);
    }

    #[test]
    fn a_pad_routed_by_hand_stays_there_when_more_panes_open() {
        let mut r = two();
        for pad in [A, B, C] {
            r.apply(connect(pad));
        }
        r.set_route(C, Route::Left);
        r.set_open(4);
        assert_eq!(routes(&r)[2], (C, Route::Left));
    }

    #[test]
    fn snapshot_serializes_as_the_shim_reads_it() {
        let mut r = two();
        r.apply(InputEvent::Connected { pad: A, name: "X".into(), vendor: None, product: None });
        let json = serde_json_like(&r.snapshot(Pane::Left));
        assert!(json.starts_with("{\"pads\":[{\"index\":0,\"id\":\"X (STANDARD GAMEPAD)\",\"seq\":0,\"buttons\":["));
        assert!(json.contains("\"pressed\":0,\"axes\":[0.0,0.0,0.0,0.0]"));
    }

    fn serde_json_like(s: &PaneSnapshot) -> String {
        serde_json::to_string(s).unwrap()
    }
}
