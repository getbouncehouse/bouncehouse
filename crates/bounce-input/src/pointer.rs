//! Pointer mode: the mouse pointer each pane gets while a pad routed to it is
//! being a mouse. Turns stick and button state into pointer events in the
//! pane's logical pixels; the app delivers them. Contract:
//! docs/specs/gamepad-routing.md -> "Pointer mode".

use std::time::Duration;

/// A stick rests while its deflection is under this.
const DEADZONE: f32 = 0.15;
/// Pointer speed at full deflection, in logical pixels a second.
const SPEED: f64 = 1100.0;
/// Scroll speed at full deflection, in logical pixels a second.
const SCROLL_SPEED: f64 = 1400.0;
/// The most time one step moves by, so a pointer that rested does not jump.
const MAX_STEP: Duration = Duration::from_millis(20);
/// Two presses this close in time and place are a double click.
const DOUBLE_CLICK: Duration = Duration::from_millis(400);
const DOUBLE_CLICK_DISTANCE: f64 = 6.0;

/// What the pads pointing in one pane ask of its pointer, taken together.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PointerInput {
    /// The moving stick, right and down positive.
    pub stick: [f32; 2],
    /// The scrolling stick, right and down positive.
    pub scroll: [f32; 2],
    pub held: bool,
}

impl PointerInput {
    /// Whether time alone moves the pointer or scrolls.
    pub fn moving(&self) -> bool {
        curve(self.stick) != [0.0; 2] || curve(self.scroll) != [0.0; 2]
    }
}

/// One thing the pointer does, at a place in the pane.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PointerEvent {
    Move { x: f64, y: f64, held: bool },
    /// `clicks` is 2 for the second press of a double click.
    Press { x: f64, y: f64, clicks: u32 },
    Release { x: f64, y: f64, clicks: u32 },
    /// Whole pixels, right and down positive.
    Scroll { x: f64, y: f64, dx: i32, dy: i32 },
}

/// One pane's pointer.
#[derive(Clone, Debug, Default)]
pub struct Pointer {
    /// None until a pad first points here, when it starts at the center.
    at: Option<[f64; 2]>,
    held: bool,
    clicks: u32,
    pressed: Option<(Duration, [f64; 2])>,
    last: Duration,
    /// Scrolling not yet sent, under a pixel each way.
    scroll: [f64; 2],
}

/// Deflection past the deadzone, squared so a slight push is precise.
fn curve([x, y]: [f32; 2]) -> [f64; 2] {
    let length = x.hypot(y);
    if length <= DEADZONE {
        return [0.0; 2];
    }
    let push = f64::from(((length - DEADZONE) / (1.0 - DEADZONE)).min(1.0)).powi(2);
    [f64::from(x / length) * push, f64::from(y / length) * push]
}

impl Pointer {
    pub fn at(&self) -> Option<[f64; 2]> {
        self.at
    }

    pub fn held(&self) -> bool {
        self.held
    }

    /// Carries the pointer to `now` in a pane of `size`. With no input, no pad
    /// points here any more: whatever it held is released, where it was.
    pub fn step(&mut self, input: Option<PointerInput>, size: [f64; 2], now: Duration) -> Vec<PointerEvent> {
        let dt = now.saturating_sub(self.last).min(MAX_STEP).as_secs_f64();
        self.last = now;
        let mut events = Vec::new();
        let limit = size.map(|s| (s - 1.0).max(0.0));
        let old = self.at;
        let from = old.unwrap_or(limit.map(|l| (l / 2.0).round()));
        let Some(input) = input else {
            if std::mem::take(&mut self.held) {
                events.push(PointerEvent::Release { x: from[0], y: from[1], clicks: self.clicks });
            }
            self.scroll = [0.0; 2];
            return events;
        };
        let push = curve(input.stick);
        let [x, y] = [0, 1].map(|i| (from[i] + push[i] * SPEED * dt).clamp(0.0, limit[i]));
        self.at = Some([x, y]);
        if old != self.at {
            events.push(PointerEvent::Move { x, y, held: self.held });
        }
        if input.held != self.held {
            self.held = input.held;
            if self.held {
                let again = self.clicks == 1
                    && self.pressed.is_some_and(|(when, [px, py])| {
                        now.saturating_sub(when) <= DOUBLE_CLICK && (x - px).hypot(y - py) <= DOUBLE_CLICK_DISTANCE
                    });
                self.clicks = if again { 2 } else { 1 };
                self.pressed = Some((now, [x, y]));
                events.push(PointerEvent::Press { x, y, clicks: self.clicks });
            } else {
                events.push(PointerEvent::Release { x, y, clicks: self.clicks });
            }
        }
        let scroll = curve(input.scroll);
        let whole = [0, 1].map(|i| {
            let total = self.scroll[i] + scroll[i] * SCROLL_SPEED * dt;
            self.scroll[i] = total.fract();
            total.trunc() as i32
        });
        if whole != [0, 0] {
            events.push(PointerEvent::Scroll { x, y, dx: whole[0], dy: whole[1] });
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: [f64; 2] = [641.0, 401.0];

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    fn stick(x: f32, y: f32) -> Option<PointerInput> {
        Some(PointerInput { stick: [x, y], ..Default::default() })
    }

    fn held(held: bool) -> Option<PointerInput> {
        Some(PointerInput { held, ..Default::default() })
    }

    #[test]
    fn starts_at_the_center_and_rests() {
        let mut p = Pointer::default();
        assert_eq!(p.step(None, SIZE, ms(0)), vec![]);
        assert_eq!(p.at(), None);
        assert_eq!(p.step(stick(0.1, 0.1), SIZE, ms(10)), vec![PointerEvent::Move { x: 320.0, y: 200.0, held: false }]);
        assert_eq!(p.step(stick(0.1, 0.1), SIZE, ms(20)), vec![]);
    }

    #[test]
    fn a_push_moves_it_by_time_and_never_out_of_the_pane() {
        let mut p = Pointer::default();
        p.step(stick(0.0, 0.0), SIZE, ms(0));
        p.step(stick(1.0, 0.0), SIZE, ms(10));
        assert_eq!(p.at(), Some([331.0, 200.0]));
        // A long rest counts as one short step.
        p.step(stick(1.0, 0.0), SIZE, ms(5000));
        assert_eq!(p.at(), Some([353.0, 200.0]));
        for i in 0..200 {
            p.step(stick(1.0, 1.0), SIZE, ms(5000 + i * 10));
        }
        assert_eq!(p.at(), Some([640.0, 400.0]));
        // A pane made smaller brings the pointer in.
        p.step(stick(0.0, 0.0), [101.0, 101.0], ms(9000));
        assert_eq!(p.at(), Some([100.0, 100.0]));
    }

    #[test]
    fn a_slight_push_is_slower_than_its_share() {
        let half = curve([0.5, 0.0])[0];
        assert!(half > 0.0 && half < 0.25, "{half}");
        assert_eq!(curve([0.0, -1.0]), [0.0, -1.0]);
        // A diagonal is no faster than a straight push.
        let [x, y] = curve([1.0, 1.0]);
        assert!((x.hypot(y) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn presses_drags_and_double_clicks() {
        let mut p = Pointer::default();
        p.step(held(false), SIZE, ms(0));
        let (x, y) = (320.0, 200.0);
        assert_eq!(p.step(held(true), SIZE, ms(10)), vec![PointerEvent::Press { x, y, clicks: 1 }]);
        assert_eq!(p.step(held(true), SIZE, ms(20)), vec![]);
        assert_eq!(p.step(held(false), SIZE, ms(30)), vec![PointerEvent::Release { x, y, clicks: 1 }]);
        assert_eq!(p.step(held(true), SIZE, ms(200)), vec![PointerEvent::Press { x, y, clicks: 2 }]);
        p.step(held(false), SIZE, ms(210));
        // A third press starts over.
        assert_eq!(p.step(held(true), SIZE, ms(300)), vec![PointerEvent::Press { x, y, clicks: 1 }]);
        let drag = Some(PointerInput { stick: [1.0, 0.0], held: true, ..Default::default() });
        assert_eq!(p.step(drag, SIZE, ms(310)), vec![PointerEvent::Move { x: 331.0, y, held: true }]);
    }

    #[test]
    fn losing_its_pads_releases_what_it_held() {
        let mut p = Pointer::default();
        p.step(held(true), SIZE, ms(0));
        assert_eq!(p.step(None, SIZE, ms(10)), vec![PointerEvent::Release { x: 320.0, y: 200.0, clicks: 1 }]);
        assert_eq!(p.step(None, SIZE, ms(20)), vec![]);
    }

    #[test]
    fn scrolls_whole_pixels_and_keeps_the_rest() {
        let mut p = Pointer::default();
        p.step(held(false), SIZE, ms(0));
        let down = Some(PointerInput { scroll: [0.0, 1.0], ..Default::default() });
        let mut total = 0;
        for i in 1..=1000 {
            for event in p.step(down, SIZE, ms(i)) {
                if let PointerEvent::Scroll { dx, dy, .. } = event {
                    assert_eq!(dx, 0);
                    total += dy;
                }
            }
        }
        assert!((1398..=1400).contains(&total), "{total}");
    }
}
