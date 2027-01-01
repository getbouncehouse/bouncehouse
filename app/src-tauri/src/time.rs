//! The time: the family's, which the server says and a timer carries on, and
//! the two timers it is measured with. Contract: docs/specs/family-data.md -> "Time".

use std::sync::{Mutex, RwLock};

use bounce_history::{Clock, Now, Zones};
use bounce_store::{Error, Store};

use crate::problems::{lock, log, read, write};

/// A difference between the clocks smaller than this is not worth a write.
const AHEAD_NEWS_MS: i64 = 1_000;

/// The server's time, as an answer of its says it.
#[derive(Clone, Debug)]
pub struct Heard {
    pub server_ms: i64,
    /// What the timer read before it was asked, and once it had answered.
    pub asked_ms: i64,
    pub answered_ms: i64,
}

pub struct Time {
    clock: Mutex<Clock>,
    /// `None` outside a family.
    zones: RwLock<Option<Zones>>,
}

fn zones(store: &Store) -> Result<Option<Zones>, Error> {
    let rows = store.time_zones()?;
    Ok(Zones::new(rows.iter().map(|(from, name)| (*from, name.as_str()))))
}

fn system_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

impl Time {
    /// Until the server is heard, the computer's clock is trusted, by as much
    /// as it was off when last compared.
    pub fn new(store: &Store) -> Result<Time, Error> {
        let clock = Clock::at(system_ms() + store.clock_ahead_ms()?, timer_ms());
        Ok(Time { clock: Mutex::new(clock), zones: RwLock::new(zones(store)?) })
    }

    pub fn now(&self) -> Now {
        let timer_ms = timer_ms();
        Now { moment_ms: lock(&self.clock).moment_ms(timer_ms), timer_ms, awake_ms: awake_ms() }
    }

    pub fn zones(&self) -> Option<Zones> {
        read(&self.zones).clone()
    }

    /// Today's date, as days since 1970-01-01: the family's, or this computer's own.
    pub fn today(&self) -> i64 {
        match &*read(&self.zones) {
            Some(zones) => zones.day(self.now().moment_ms),
            None => chrono::Local::now().date_naive().signed_duration_since(chrono::NaiveDate::default()).num_days(),
        }
    }

    /// Takes the server's time, and the family's time zones as the store now has them.
    pub fn heard(&self, store: &mut Store, heard: &Heard) -> Result<(), Error> {
        *write(&self.zones) = zones(store)?;
        if !lock(&self.clock).learn(heard.server_ms, heard.asked_ms, heard.answered_ms) {
            log("family: the server's time came too late to use");
            return Ok(());
        }
        let ahead = self.now().moment_ms - system_ms();
        if (ahead - store.clock_ahead_ms()?).abs() >= AHEAD_NEWS_MS {
            store.set_clock_ahead_ms(ahead)?;
        }
        Ok(())
    }

    /// This computer is in no family any more: its time is its own again.
    pub fn forget(&self) {
        *write(&self.zones) = None;
        *lock(&self.clock) = Clock::at(system_ms(), timer_ms());
    }
}

/// This computer's time zone, such as `America/Los_Angeles`.
pub fn zone_name() -> Option<String> {
    iana_time_zone::get_timezone().ok()
}

/// A timer that only runs forward, and runs on while the computer sleeps.
#[cfg(windows)]
pub fn timer_ms() -> i64 {
    unsafe { windows::Win32::System::SystemInformation::GetTickCount64() as i64 }
}

/// A timer that only runs forward, and stops while the computer sleeps. Rust's
/// `Instant` does not stop on Windows.
#[cfg(windows)]
pub fn awake_ms() -> i64 {
    let mut ticks = 0;
    // In units of 100 nanoseconds. It fails only for a null pointer.
    let _ = unsafe { windows::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime(&mut ticks) };
    (ticks / 10_000) as i64
}

/// How long ago the mouse or the keyboard was last used, in any app.
#[cfg(windows)]
pub fn idle_ms() -> Option<i64> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // Both count in 32 bits, and start again at 0 every 49 days.
    unsafe { GetLastInputInfo(&mut last).as_bool().then(|| i64::from(GetTickCount().wrapping_sub(last.dwTime))) }
}

/// `mach_continuous_time`, in milliseconds: a timer that only runs forward, and
/// by Apple's headers runs on while the computer sleeps.
#[cfg(target_os = "macos")]
pub fn timer_ms() -> i64 {
    unsafe extern "C" {
        fn mach_continuous_time() -> u64;
    }
    mach_ms(unsafe { mach_continuous_time() })
}

/// `mach_absolute_time`, which stops while the computer sleeps.
#[cfg(target_os = "macos")]
pub fn awake_ms() -> i64 {
    unsafe extern "C" {
        fn mach_absolute_time() -> u64;
    }
    mach_ms(unsafe { mach_absolute_time() })
}

#[cfg(target_os = "macos")]
fn mach_ms(ticks: u64) -> i64 {
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }
    unsafe extern "C" {
        fn mach_timebase_info(info: *mut Timebase) -> i32;
    }
    static BASE: std::sync::OnceLock<Timebase> = std::sync::OnceLock::new();
    let base = BASE.get_or_init(|| {
        let mut base = Timebase { numer: 1, denom: 1 };
        unsafe { mach_timebase_info(&mut base) };
        base
    });
    (u128::from(ticks) * u128::from(base.numer) / u128::from(base.denom.max(1)) / 1_000_000) as i64
}

#[cfg(target_os = "macos")]
pub fn idle_ms() -> Option<i64> {
    use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGEventType};
    // `kCGAnyInputEventType`.
    let any = CGEventType(u32::MAX);
    let seconds = CGEventSource::seconds_since_last_event_type(CGEventSourceStateID::CombinedSessionState, any);
    (seconds.is_finite() && seconds >= 0.0).then_some((seconds * 1000.0) as i64)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn timer_ms() -> i64 {
    static START: std::sync::LazyLock<std::time::Instant> = std::sync::LazyLock::new(std::time::Instant::now);
    START.elapsed().as_millis() as i64
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn awake_ms() -> i64 {
    timer_ms()
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn idle_ms() -> Option<i64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_timers_run_at_the_speed_of_time() {
        let (timer, awake, real) = (timer_ms(), awake_ms(), std::time::Instant::now());
        std::thread::sleep(std::time::Duration::from_millis(400));
        let passed = real.elapsed().as_millis() as i64;
        for (name, ran) in [("timer", timer_ms() - timer), ("awake", awake_ms() - awake)] {
            assert!((ran - passed).abs() <= 60, "{name}: {ran} ms in {passed}");
        }
        // Since the computer started, one has run at least as long as the other.
        assert!(timer_ms() >= awake_ms() - 100);
    }

    #[test]
    fn the_servers_time_is_kept_and_a_family_has_its_own_day() {
        let mut store = Store::open_in_memory().unwrap();
        let time = Time::new(&store).unwrap();
        assert!(time.zones().is_none());
        assert!((time.now().moment_ms - system_ms()).abs() < 100);
        store.take_time_zones(&[(0, "Pacific/Kiritimati".into())]).unwrap();
        // The computer's clock is three days slow.
        let (server_ms, now) = (system_ms() + 3 * 86_400_000, timer_ms());
        time.heard(&mut store, &Heard { server_ms, asked_ms: now, answered_ms: now }).unwrap();
        assert!((time.now().moment_ms - server_ms).abs() < 1_000);
        assert_eq!(time.today(), (server_ms + 14 * 3_600_000) / 86_400_000);
        // The next run starts from there, with no internet.
        assert!((Time::new(&store).unwrap().now().moment_ms - server_ms).abs() < 1_000);
        time.forget();
        assert!(time.zones().is_none());
        assert!((time.now().moment_ms - system_ms()).abs() < 100);
    }
}
