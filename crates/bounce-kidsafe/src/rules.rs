//! What is known of a host from its name alone.

use std::net::IpAddr;

use crate::Why;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rule {
    /// On this computer or this home's network, or an address with no name.
    Open,
    /// Has a server that answers for it with safe search forced.
    Locked(&'static str),
    Blocked(Why),
    /// For the filter to say.
    Ask,
}

/// Search engines with no safe server, or none seen to work. Each stands for
/// its subdomains too, so a portal is named by its search host alone.
const SEARCH: [&str; 45] = [
    "search.yahoo.com", "search.yahoo.co.jp", "search.aol.com", "startpage.com", "qwant.com", "ya.ru", "baidu.com", "mojeek.com", "swisscows.com",
    "ask.com", "dogpile.com", "webcrawler.com", "excite.com", "info.com", "search.lycos.com", "metager.org", "metager.de", "kagi.com", "you.com",
    "yep.com", "gibiru.com", "presearch.com", "presearch.io", "search.naver.com", "search.daum.net", "search.seznam.cz", "sogou.com", "so.com",
    "lukol.com", "zapmeta.com", "entireweb.com", "stract.com", "marginalia-search.com", "search.marginalia.nu", "etools.ch", "karmasearch.org",
    "lilo.org", "4get.ca", "searx.be", "priv.au", "searx.space", "search.disroot.org", "search.sapti.me", "infospace.com", "search.com",
];

/// Sites that open any other site inside themselves, with their subdomains.
/// The filter leaves these open.
const PROXIES: [&str; 26] = [
    "translate.goog", "croxyproxy.com", "croxyproxy.net", "croxyproxy.rocks", "croxy.network", "croxy.org", "proxysite.com", "proxyium.com", "blockaway.net",
    "4everproxy.com", "kproxy.com", "hidester.com", "hide.me", "hidemyass.com", "filterbypass.me", "genmirror.com", "proxyscrape.com", "proxyfree.com",
    "steganos.com", "unblockvideos.com", "vpnbook.com", "whoer.net", "zalmos.com", "zend2.com", "megaproxy.com", "anonymouse.org",
];

/// Names that a home's own network gives, which no filter knows: endings that
/// are nobody's on the internet, and the ones routers are sold with.
const HOME: [&str; 13] = [
    "localhost", "local", "lan", "internal", "home.arpa", "test", "home", "corp", "intranet", "private", "localdomain", "fritz.box", "speedport.ip",
];

/// What is known of a host, however it is written.
pub fn rule(host: &str) -> Rule {
    let host = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    let under = |domain: &str| host.strip_suffix(domain).is_some_and(|rest| rest.is_empty() || rest.ends_with('.'));
    if host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok() || !host.contains('.') || HOME.into_iter().any(under) {
        return Rule::Open;
    }
    if PROXIES.into_iter().any(under) {
        return Rule::Blocked(Why::Proxy);
    }
    let bare = host.strip_prefix("www.").unwrap_or(&host);
    // google.com, google.fr, google.co.uk, google.com.au: the certificate is
    // Google's or the page doesn't load, so this need not be a list.
    let of_a_country = |tld: &str| tld == "com" || tld.strip_prefix("com.").or_else(|| tld.strip_prefix("co.")).unwrap_or(tld).len() == 2;
    if bare.strip_prefix("google.").is_some_and(|tld| of_a_country(tld) || tld == "cat") {
        return Rule::Locked("forcesafesearch.google.com");
    }
    // www2.bing.com and www4.bing.com answer searches themselves.
    if bare.strip_suffix(".bing.com").is_some_and(|name| name.strip_prefix("www").is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()))) {
        return Rule::Locked("strict.bing.com");
    }
    if SEARCH.into_iter().any(under) || host.rsplit_once("yandex.").is_some_and(|(sub, tld)| (sub.is_empty() || sub.ends_with('.')) && of_a_country(tld)) {
        return Rule::Blocked(Why::Search);
    }
    Rule::Locked(match bare {
        // Search itself, at addresses that don't redirect to www.
        "ipv4.google.com" | "ipv6.google.com" | "images.google.com" | "wap.google.com" => "forcesafesearch.google.com",
        "bing.com" | "a4.bing.com" => "strict.bing.com",
        "duckduckgo.com" | "html.duckduckgo.com" | "lite.duckduckgo.com" | "links.duckduckgo.com" | "noai.duckduckgo.com" | "start.duckduckgo.com"
        | "beta.duckduckgo.com" | "next.duckduckgo.com" => "safe.duckduckgo.com",
        "youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtubei.googleapis.com" | "youtube.googleapis.com" | "youtube-nocookie.com" => {
            "restrict.youtube.com"
        }
        "search.brave.com" => "forcesafe.search.brave.com",
        "ecosia.org" => "strict-safe-search.ecosia.org",
        _ => return Rule::Ask,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_search_engine_goes_to_its_safe_server_however_its_host_is_written() {
        for host in [
            "google.com", "www.google.com", "WWW.Google.Com", "www.google.com.", "www.google.fr", "google.co.uk", "www.google.com.au", "www.google.cat",
            "ipv4.google.com",
        ] {
            assert_eq!(rule(host), Rule::Locked("forcesafesearch.google.com"), "{host}");
        }
        for host in ["bing.com", "www.bing.com", "www2.bing.com", "www4.bing.com"] {
            assert_eq!(rule(host), Rule::Locked("strict.bing.com"), "{host}");
        }
        assert_eq!(rule("html.duckduckgo.com"), Rule::Locked("safe.duckduckgo.com"));
        assert_eq!(rule("www.youtube-nocookie.com"), Rule::Locked("restrict.youtube.com"));
        assert_eq!(rule("search.brave.com"), Rule::Locked("forcesafe.search.brave.com"));
        assert_eq!(rule("www.ecosia.org"), Rule::Locked("strict-safe-search.ecosia.org"));
    }

    #[test]
    fn a_search_engine_with_no_safe_server_is_blocked_with_its_subdomains() {
        for host in ["search.yahoo.com", "images.search.yahoo.com", "WWW.StartPage.com.", "yandex.com", "www.yandex.com.tr", "yandex.ru", "so.com", "www.so.com"] {
            assert_eq!(rule(host), Rule::Blocked(Why::Search), "{host}");
        }
    }

    #[test]
    fn the_filter_is_asked_about_every_other_site() {
        for host in [
            "accounts.google.com", "docs.google.com", "google.example.com", "notgoogle.com", "google.com.evil.example", "i.ytimg.com", "th.bing.com",
            "mail.yahoo.com", "www.yahoo.com", "notso.com", "myyandex.com", "poki.com", "local.example",
        ] {
            assert_eq!(rule(host), Rule::Ask, "{host}");
        }
    }

    #[test]
    fn a_site_that_opens_other_sites_is_blocked() {
        for host in ["www.croxyproxy.com", "www-example-com.translate.goog", "de.hideproxy.hide.me"] {
            assert_eq!(rule(host), Rule::Blocked(Why::Proxy), "{host}");
        }
        assert_eq!(rule("translate.google.com"), Rule::Ask);
    }

    #[test]
    fn this_computer_and_this_home_are_open() {
        for host in ["localhost", "127.0.0.1", "::1", "[::1]", "192.168.1.20", "nas", "nas.local", "game.localhost", "router.lan.", "fritz.box", "nas.fritz.box", "tv.home"] {
            assert_eq!(rule(host), Rule::Open, "{host}");
        }
    }
}
