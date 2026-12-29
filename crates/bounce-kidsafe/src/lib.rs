//! Kid safe: one bundle of protections, on or off together for a profile.
//!
//! 1. Search engines, and YouTube, with safe search locked on.
//! 2. Search engines that can't be locked, blocked.
//! 3. Web proxies, which would open any other site, blocked.
//! 4. Adult and harmful sites, blocked by a family filter that is asked
//!    about every other site before it opens.
//!
//! `rules` and `filter` are the bundle, the same on every platform: `decide`
//! is what they make of a host. `proxy` applies it where a webview can be
//! given a proxy. No Tauri. Contract: docs/specs/kid-safe.md.

pub mod filter;
pub mod proxy;
pub mod rules;

pub use filter::Filter;
pub use proxy::{Profiles, Switch, bind, serve, serve_shared};
pub use rules::Rule;

/// Why a site doesn't open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// A search engine whose safe search can't be locked on.
    Search,
    /// It opens other sites.
    Proxy,
    /// The family filter blocks it.
    Filter,
    /// The family filter did not answer.
    Unchecked,
}

impl Why {
    pub fn name(self) -> &'static str {
        match self {
            Why::Search => "search",
            Why::Proxy => "proxy",
            Why::Filter => "filter",
            Why::Unchecked => "unchecked",
        }
    }
}

/// What the bundle does with a connection to a host.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Open,
    /// Goes to this server, which answers for the host with safe search forced.
    Locked(&'static str),
    Blocked(Why),
}

/// What the bundle does with a host, asking the filter where no rule settles it.
pub async fn decide(host: &str, filter: &Filter) -> Decision {
    match rules::rule(host) {
        Rule::Open => Decision::Open,
        Rule::Locked(server) => Decision::Locked(server),
        Rule::Blocked(why) => Decision::Blocked(why),
        Rule::Ask => match filter.blocks(host).await {
            Ok(false) => Decision::Open,
            Ok(true) => Decision::Blocked(Why::Filter),
            Err(_) => Decision::Blocked(Why::Unchecked),
        },
    }
}
