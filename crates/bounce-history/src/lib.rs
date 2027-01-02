//! A child's history, with no webview and no Tauri: which site a page is on,
//! what of its address is kept, the family's clock and days, and when a visit
//! begins, counts and ends. Contract: docs/specs/family-data.md.

mod page;
mod recorder;
mod site;
mod time;

pub use page::{Page, title_kept};
pub use recorder::{Counted, Now, Recorder, Signals, Toward, Visit};
pub use site::{site_of, site_of_host};
pub use time::{Clock, Zones, weekday};
