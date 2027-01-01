//! The site a page is on: its root domain, by the Public Suffix List.

use std::net::Ipv4Addr;

use url::Url;

/// Hosts that are sites of their own, with what is under them.
const OWN: [&str; 2] = ["scratch.mit.edu", "classroom.google.com"];
/// Root domains that are another name for a site.
const SAME: [(&str, &str); 1] = [("youtu.be", "youtube.com")];

/// The site of an `http` or `https` page.
pub fn site_of(url: &Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    (!host.is_empty()).then(|| site_of_host(host).into())
}

/// The site of a host, as `Url` writes one and with no dot at its end. A host
/// with no root domain, such as an IP address or a public suffix, is its own.
pub fn site_of_host(host: &str) -> &str {
    if host.starts_with('[') || host.parse::<Ipv4Addr>().is_ok() {
        return host;
    }
    if let Some(own) = OWN.into_iter().find(|own| host.strip_suffix(own).is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))) {
        return own;
    }
    let root = psl::domain_str(host).unwrap_or(host);
    SAME.into_iter().find(|(other, _)| *other == root).map_or(root, |(_, site)| site)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(url: &str) -> Option<String> {
        site_of(&Url::parse(url).unwrap())
    }

    #[test]
    fn a_site_is_a_root_domain_by_the_public_suffix_list() {
        for (url, wanted) in [
            ("https://games.poki.com/x", "poki.com"),
            ("https://POKI.com./", "poki.com"),
            ("https://www.bbc.co.uk/news", "bbc.co.uk"),
            ("https://a.b.example.com.au/", "example.com.au"),
            // The private section: each person's subdomain is its own site.
            ("https://mia.github.io/game/", "mia.github.io"),
            ("https://deep.mia.github.io/", "mia.github.io"),
            ("https://www.xn--85x722f.com.cn/", "xn--85x722f.com.cn"),
            // No root domain.
            ("https://github.io/", "github.io"),
            ("http://localhost:3000/", "localhost"),
            ("http://192.168.1.20:8080/", "192.168.1.20"),
            ("http://[::1]/", "[::1]"),
        ] {
            assert_eq!(site(url).as_deref(), Some(wanted), "{url}");
        }
        for none in ["about:blank", "data:text/html,hi", "file:///C:/x.html", "tauri://localhost/padtest.html", "blob:https://a.example/1"] {
            assert_eq!(site(none), None, "{none}");
        }
    }

    #[test]
    fn the_exceptions_are_sites_of_their_own_or_another_name_for_one() {
        for (url, wanted) in [
            ("https://scratch.mit.edu/projects/1", "scratch.mit.edu"),
            ("https://cdn.scratch.mit.edu/", "scratch.mit.edu"),
            ("https://web.mit.edu/", "mit.edu"),
            ("https://notscratch.mit.edu/", "mit.edu"),
            ("https://classroom.google.com/c/1", "classroom.google.com"),
            ("https://docs.google.com/", "google.com"),
            ("https://youtu.be/abc", "youtube.com"),
            ("https://m.youtube.com/watch?v=abc", "youtube.com"),
        ] {
            assert_eq!(site(url).as_deref(), Some(wanted), "{url}");
        }
    }
}
