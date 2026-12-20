//! The device reader: gilrs events in the W3C standard mapping, folded into
//! the router on a thread of their own, and each changed pane's snapshot
//! pushed into its webview.

use std::sync::Arc;
use std::time::{Duration, Instant};

use bounce_input::{Changed, InputEvent, PadId};
use gilrs::{Axis, Button, EventType, GamepadId, Gilrs};
use tauri::{AppHandle, Runtime};

use crate::Shared;

/// The fastest the reader pushes snapshots to the panes.
const MIN_PUSH_INTERVAL: Duration = Duration::from_millis(4);
/// A pane hears its snapshot at least this often, so a page that loaded
/// between changes catches up without asking.
const RESEND_INTERVAL: Duration = Duration::from_millis(500);

/// The standard-mapping button index for a gilrs button.
pub fn button_index(button: Button) -> Option<usize> {
    Some(match button {
        Button::South => 0,
        Button::East => 1,
        Button::West => 2,
        Button::North => 3,
        Button::LeftTrigger => 4,
        Button::RightTrigger => 5,
        Button::LeftTrigger2 => 6,
        Button::RightTrigger2 => 7,
        Button::Select => 8,
        Button::Start => 9,
        Button::LeftThumb => 10,
        Button::RightThumb => 11,
        Button::DPadUp => 12,
        Button::DPadDown => 13,
        Button::DPadLeft => 14,
        Button::DPadRight => 15,
        Button::Mode => 16,
        Button::C | Button::Z | Button::Unknown => return None,
    })
}

/// The standard-mapping events for one gilrs axis change. Sticks keep their
/// index with Y flipped to point down; a D-pad reported as an axis becomes
/// its two buttons.
pub fn axis_events(pad: PadId, axis: Axis, value: f32) -> Vec<InputEvent> {
    let stick = |index: usize, value: f32| vec![InputEvent::Axis { pad, index, value }];
    let dpad = |neg: usize, pos: usize| {
        vec![
            InputEvent::Button { pad, index: neg, value: if value < -0.5 { 1.0 } else { 0.0 } },
            InputEvent::Button { pad, index: pos, value: if value > 0.5 { 1.0 } else { 0.0 } },
        ]
    };
    match axis {
        Axis::LeftStickX => stick(0, value),
        Axis::LeftStickY => stick(1, -value),
        Axis::RightStickX => stick(2, value),
        Axis::RightStickY => stick(3, -value),
        // gilrs reports DPadY positive up.
        Axis::DPadX => dpad(14, 15),
        Axis::DPadY => dpad(13, 12),
        Axis::LeftZ | Axis::RightZ | Axis::Unknown => vec![],
    }
}

fn pad_id(id: GamepadId) -> PadId {
    PadId(usize::from(id) as u32)
}

fn connected(gilrs: &Gilrs, id: GamepadId) -> InputEvent {
    let pad = gilrs.gamepad(id);
    InputEvent::Connected {
        pad: pad_id(id),
        name: pad.name().to_string(),
        vendor: pad.vendor_id(),
        product: pad.product_id(),
    }
}

/// Start the reader thread. Without a gamepad backend the app runs with no pads.
pub fn spawn<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>) {
    std::thread::Builder::new()
        .name("gamepads".into())
        .spawn(move || {
            let mut gilrs = match Gilrs::new() {
                Ok(g) => g,
                Err(gilrs::Error::NotImplemented(g)) => {
                    eprintln!("gamepads: this platform has no gamepad backend");
                    g
                }
                Err(e) => {
                    eprintln!("gamepads: {e}");
                    return;
                }
            };
            let initial: Vec<GamepadId> = gilrs.gamepads().map(|(id, _)| id).collect();
            let mut pads_changed = false;
            {
                let mut router = shared.router.lock().unwrap();
                for id in initial {
                    router.apply(connected(&gilrs, id));
                    pads_changed = true;
                }
            }
            if pads_changed {
                crate::notify_toolbar(&app, &shared);
            }
            let mut last_push = Instant::now() - RESEND_INTERVAL;
            loop {
                let mut changed = Changed::NONE;
                let mut pads_changed = false;
                let mut next = gilrs.next_event_blocking(Some(RESEND_INTERVAL));
                while let Some(event) = next {
                    let pad = pad_id(event.id);
                    let events = match event.event {
                        EventType::Connected => {
                            pads_changed = true;
                            vec![connected(&gilrs, event.id)]
                        }
                        EventType::Disconnected => {
                            pads_changed = true;
                            vec![InputEvent::Disconnected { pad }]
                        }
                        EventType::ButtonChanged(button, value, _) => button_index(button)
                            .map(|index| vec![InputEvent::Button { pad, index, value }])
                            .unwrap_or_default(),
                        EventType::AxisChanged(axis, value, _) => axis_events(pad, axis, value),
                        _ => vec![],
                    };
                    let mut router = shared.router.lock().unwrap();
                    for e in events {
                        let c = router.apply(e);
                        changed.left |= c.left;
                        changed.right |= c.right;
                    }
                    drop(router);
                    next = gilrs.next_event();
                }
                let now = Instant::now();
                if now - last_push >= RESEND_INTERVAL {
                    changed = Changed { left: true, right: true };
                }
                if changed.any() {
                    crate::push_snapshots(&app, &shared, changed);
                    last_push = now;
                }
                if pads_changed {
                    crate::notify_toolbar(&app, &shared);
                }
                let since = Instant::now() - now;
                if since < MIN_PUSH_INTERVAL {
                    std::thread::sleep(MIN_PUSH_INTERVAL - since);
                }
            }
        })
        .expect("spawn the gamepad thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    use bounce_input::AXES;

    #[test]
    fn every_standard_button_has_one_gilrs_button() {
        let all = [
            Button::South, Button::East, Button::West, Button::North, Button::LeftTrigger, Button::RightTrigger,
            Button::LeftTrigger2, Button::RightTrigger2, Button::Select, Button::Start, Button::LeftThumb,
            Button::RightThumb, Button::DPadUp, Button::DPadDown, Button::DPadLeft, Button::DPadRight, Button::Mode,
        ];
        let mut seen: Vec<usize> = all.iter().filter_map(|b| button_index(*b)).collect();
        seen.sort();
        assert_eq!(seen, (0..bounce_input::BUTTONS).collect::<Vec<_>>());
    }

    #[test]
    fn sticks_point_y_down() {
        let p = PadId(0);
        assert_eq!(axis_events(p, Axis::LeftStickY, 1.0), vec![InputEvent::Axis { pad: p, index: 1, value: -1.0 }]);
        assert_eq!(axis_events(p, Axis::RightStickX, 0.5), vec![InputEvent::Axis { pad: p, index: 2, value: 0.5 }]);
        assert!(axis_events(p, Axis::LeftZ, 1.0).is_empty());
        assert!(axis_events(p, Axis::RightStickY, 0.0).iter().all(|e| matches!(e, InputEvent::Axis { index, .. } if *index < AXES)));
    }

    #[test]
    fn dpad_axes_become_buttons() {
        let p = PadId(0);
        assert_eq!(
            axis_events(p, Axis::DPadY, 1.0),
            vec![InputEvent::Button { pad: p, index: 13, value: 0.0 }, InputEvent::Button { pad: p, index: 12, value: 1.0 }]
        );
        assert_eq!(
            axis_events(p, Axis::DPadX, -1.0),
            vec![InputEvent::Button { pad: p, index: 14, value: 1.0 }, InputEvent::Button { pad: p, index: 15, value: 0.0 }]
        );
    }
}
