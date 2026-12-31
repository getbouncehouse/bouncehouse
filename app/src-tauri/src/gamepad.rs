//! The device reader: gilrs events in the W3C standard mapping, folded into
//! the router on a thread of their own, and each changed pane's snapshot
//! pushed into its webview.

use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::{Duration, Instant};

use bounce_input::{Changed, InputEvent, PadId, Pane, Router};
use gilrs::{Axis, Button, EventType, GamepadId, Gilrs};
use tauri::{AppHandle, Emitter, EventTarget, Runtime};

use crate::Shared;
use crate::problems::{Code, Problem, forced, lock, panic_message};

/// The fastest the reader pushes snapshots to the panes.
const MIN_PUSH_INTERVAL: Duration = Duration::from_millis(4);
/// A pane hears its snapshot at least this often, so a page that loaded
/// between changes catches up without asking.
const RESEND_INTERVAL: Duration = Duration::from_millis(500);

/// How often a pushed stick moves a pointer: as often as a mouse reports, since
/// a page may do its work anew for every move.
const POINTER_INTERVAL: Duration = Duration::from_millis(8);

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

/// Starts the reader thread. When the reader can't start, or stops, the
/// toolbar hears that controllers are off, every pad is released in every
/// pane, and the panes go on without pads.
pub fn spawn<R: Runtime>(app: AppHandle<R>, shared: Arc<Shared>) {
    let (thread_app, thread_shared) = (app.clone(), shared.clone());
    let spawned = std::thread::Builder::new().name("gamepads".into()).spawn(move || {
        let (app, shared) = (&thread_app, &thread_shared);
        let error = match std::panic::catch_unwind(AssertUnwindSafe(|| read(app, shared))) {
            Ok(Ok(never)) => match never {},
            Ok(Err(e)) => e,
            Err(panic) => format!("the controller reader stopped: {}", panic_message(&*panic)),
        };
        release_all(app, shared);
        crate::report(app, shared, Problem::new(Code::Pads, None, &error));
    });
    if let Err(e) = spawned {
        crate::report(&app, &shared, Problem::new(Code::Pads, None, &format!("no thread for the controller reader: {e}")));
    }
}

/// Whether each pane has a pointer, and whether it is pressed.
fn pressing(router: &Router) -> [Option<bool>; Pane::COUNT] {
    Pane::ALL.map(|pane| router.pointer_input(pane).map(|input| input.held))
}

/// Disconnects every pad, so no pane is left holding a button.
fn release_all<R: Runtime>(app: &AppHandle<R>, shared: &Shared) {
    let changed = {
        let mut router = lock(&shared.router);
        let pads: Vec<PadId> = router.pads().iter().map(|pad| pad.id).collect();
        pads.into_iter().fold(Changed::NONE, |all, pad| {
            let c = router.apply(InputEvent::Disconnected { pad });
            all.and(c)
        })
    };
    crate::push_snapshots(app, shared, changed);
    crate::drive_pointers(app, shared, false);
}

#[cfg(windows)]
fn refresh_identities(shared: &Shared) -> bool {
    let pads = lock(&shared.router).pads();
    let identities = crate::controller_identity::identify(&pads);
    let mut current = lock(&shared.identities);
    if *current == identities {
        return false;
    }
    *current = identities;
    true
}

/// Reads pads until it fails.
fn read<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> Result<std::convert::Infallible, String> {
    forced("pads")?;
    let mut gilrs = match Gilrs::new() {
        Ok(g) => g,
        Err(gilrs::Error::NotImplemented(_)) => return Err("this platform has no gamepad backend".into()),
        Err(e) => return Err(e.to_string()),
    };
    let initial: Vec<GamepadId> = gilrs.gamepads().map(|(id, _)| id).collect();
    let mut pads_changed = false;
    {
        let mut router = lock(&shared.router);
        for id in initial {
            router.apply(connected(&gilrs, id));
            pads_changed = true;
        }
    }
    #[cfg(windows)]
    let mut recheck = pads_changed.then(Instant::now);
    if pads_changed {
        #[cfg(windows)]
        refresh_identities(shared);
        crate::notify_toolbar(app, shared);
    }
    if forced("pads-panic").is_err() {
        // Holding the router, so its lock is poisoned for the threads after.
        let _router = lock(&shared.router);
        panic!("forced by {}=pads-panic", crate::problems::FORCE_VAR);
    }
    let mut last_push = Instant::now() - RESEND_INTERVAL;
    let mut last_drive = last_push;
    loop {
        let mut changed = Changed::NONE;
        let pads = lock(&shared.router).pads();
        let mut topology_changed = false;
        let wait = if crate::pointers_moving(shared) { POINTER_INTERVAL } else { RESEND_INTERVAL };
        let mut next = gilrs.next_event_blocking(Some(wait));
        while let Some(event) = next {
            let pad = pad_id(event.id);
            topology_changed |= matches!(event.event, EventType::Connected | EventType::Disconnected);
            if matches!(event.event, EventType::ButtonPressed(..)) {
                let _ = app.emit_to(EventTarget::webview(crate::TOOLBAR), "pad-press", pad.0);
            }
            let events = match event.event {
                EventType::Connected => vec![connected(&gilrs, event.id)],
                EventType::Disconnected => vec![InputEvent::Disconnected { pad }],
                EventType::ButtonChanged(button, value, _) => button_index(button)
                    .map(|index| vec![InputEvent::Button { pad, index, value }])
                    .unwrap_or_default(),
                EventType::AxisChanged(axis, value, _) => axis_events(pad, axis, value),
                _ => vec![],
            };
            let mut router = lock(&shared.router);
            let was = pressing(&router);
            for e in events {
                let c = router.apply(e);
                changed = changed.and(c);
            }
            let button = pressing(&router) != was;
            drop(router);
            // Each press in turn, so a press and its release both arrive.
            // Sticks report far more often than a pointer need move.
            if button {
                crate::drive_pointers(app, shared, false);
            }
            next = gilrs.next_event();
        }
        let now = Instant::now();
        let resend = now - last_push >= RESEND_INTERVAL;
        if resend || now - last_drive >= POINTER_INTERVAL {
            crate::drive_pointers(app, shared, resend);
            last_drive = now;
        }
        if resend {
            changed = Changed::ALL;
        }
        if changed.any() {
            crate::push_snapshots(app, shared, changed);
            last_push = now;
        }
        // One came, went, or was made a mouse from its own buttons.
        // Windows enumerates raw devices asynchronously. Recheck on the
        // normal reader loop without sleeping through any input.
        #[cfg(windows)]
        {
            if topology_changed {
                recheck = Some(now);
                refresh_identities(shared);
            } else if recheck.is_some_and(|start| now - start >= Duration::from_secs(2)) {
                recheck = None;
                topology_changed = refresh_identities(shared);
            }
        }
        if topology_changed || lock(&shared.router).pads() != pads {
            crate::notify_toolbar(app, shared);
        }
        let since = Instant::now() - now;
        if since < MIN_PUSH_INTERVAL {
            std::thread::sleep(MIN_PUSH_INTERVAL - since);
        }
    }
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
