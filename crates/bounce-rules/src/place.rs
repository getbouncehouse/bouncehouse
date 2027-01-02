//! A place: what an activity or a block names, and what it covers.

use bounce_history::site_of_host;
use percent_encoding::percent_decode_str;
use url::Url;

/// A host, a path and parameters. A page's address is one too, the narrowest
/// that covers it, so both are read and spelled the same way.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    /// Lowercase, without a leading `www.` or a dot at the end.
    host: String,
    /// `None` for the usual ones.
    port: Option<u16>,
    /// Each part decoded, and none of them empty.
    path: Vec<Vec<u8>>,
    /// Decoded, and none of them twice.
    params: Vec<(String, String)>,
}

/// How narrow a place is: its host, then a longer path, then more parameters.
pub(crate) type Narrowness = (usize, usize, usize);

impl Place {
    /// A place as an adult's phone writes it, such as `scratch.mit.edu/projects`.
    pub fn parse(text: &str) -> Option<Place> {
        let text = text.trim();
        let has_scheme = text.split_once("://").is_some_and(|(scheme, _)| scheme.chars().all(|c| c.is_ascii_alphanumeric()));
        let url = if has_scheme { Url::parse(text) } else { Url::parse(&format!("https://{text}")) };
        Place::at(&url.ok()?)
    }

    /// The place a page is at. `None` for what is not an `http` or `https` page.
    pub fn at(url: &Url) -> Option<Place> {
        if !matches!(url.scheme(), "http" | "https") {
            return None;
        }
        let host = url.host_str()?.trim_end_matches('.');
        let host = host.strip_prefix("www.").unwrap_or(host);
        if host.is_empty() {
            return None;
        }
        let mut params: Vec<(String, String)> = vec![];
        for (name, value) in url.query_pairs() {
            let param = (name.into(), value.into());
            // Once each, or naming one twice would make a place narrower than the page.
            if !params.contains(&param) {
                params.push(param);
            }
        }
        Some(Place {
            host: host.into(),
            // Whichever scheme it is for, since a place has none.
            port: url.port().filter(|port| !matches!(port, 80 | 443)),
            path: url.path_segments()?.filter(|part| !part.is_empty()).map(|part| percent_decode_str(part).collect()).collect(),
            params,
        })
    }

    /// Whether the page at `address` is at this place or under it.
    pub fn covers(&self, address: &Place) -> bool {
        self.covers_host(address) && address.path.starts_with(&self.path) && self.params.iter().all(|param| address.params.contains(param))
    }

    fn covers_host(&self, address: &Place) -> bool {
        // Some hosts are sites of their own under another site's domain.
        let site = site_of_host(&self.host);
        self.port == address.port
            && site == site_of_host(&address.host)
            && (self.host == site || address.host.strip_suffix(&self.host).is_some_and(|rest| rest.is_empty() || rest.ends_with('.')))
    }

    pub(crate) fn narrowness(&self) -> Narrowness {
        // A site's own domain is the widest of its hosts, whatever their names.
        let host = if self.host == site_of_host(&self.host) { 0 } else { self.host.split('.').count() };
        (host, self.path.len(), self.params.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[track_caller]
    fn check(place: &str, covered: &[&str], not: &[&str]) {
        let parsed = Place::parse(place).unwrap();
        let covers = |url: &str| parsed.covers(&Place::at(&Url::parse(url).unwrap()).unwrap());
        for url in covered {
            assert!(covers(url), "{place} covers {url}");
        }
        for url in not {
            assert!(!covers(url), "{place} does not cover {url}");
        }
    }

    #[test]
    fn a_sites_own_domain_covers_the_whole_site() {
        check(
            "poki.com",
            &["https://poki.com/", "http://poki.com/en/g/x?y=1#z", "https://www.poki.com/", "https://games.poki.com/a", "https://a.b.poki.com/"],
            &["https://notpoki.com/", "https://poki.com.example.org/", "https://poki.co/"],
        );
        check("youtube.com", &["https://youtu.be/abc", "https://m.youtube.com/watch?v=abc", "https://kids.youtube.com/"], &["https://youtube-nocookie.com/"]);
    }

    #[test]
    fn a_site_of_its_own_is_not_the_one_its_domain_is_under() {
        check("mit.edu", &["https://web.mit.edu/", "https://mit.edu/"], &["https://scratch.mit.edu/", "https://cdn.scratch.mit.edu/"]);
        check("scratch.mit.edu", &["https://scratch.mit.edu/projects/1", "https://cdn.scratch.mit.edu/"], &["https://mit.edu/", "https://notscratch.mit.edu/"]);
        check("google.com", &["https://docs.google.com/"], &["https://classroom.google.com/"]);
        // Nor does a public suffix cover what people have under it.
        check("github.io", &["https://github.io/"], &["https://mia.github.io/"]);
        check("co.uk", &[], &["https://bbc.co.uk/"]);
        check("www.gov.uk", &["https://www.gov.uk/x", "https://gov.uk/x"], &["https://tax.service.gov.uk/"]);
    }

    #[test]
    fn a_host_covers_itself_and_its_subdomains() {
        check("kids.youtube.com", &["https://kids.youtube.com/watch?v=1", "https://a.kids.youtube.com/"], &["https://youtube.com/", "https://notkids.youtube.com/", "https://youtu.be/1"]);
        check("youtu.be", &["https://youtu.be/abc", "https://www.youtu.be/abc"], &["https://youtube.com/", "https://m.youtube.com/"]);
        check("192.168.1.20", &["http://192.168.1.20/x"], &["http://1.192.168.1.20.example/", "http://192.168.1.2/", "http://192.168.1.20:8080/"]);
        check("[::1]", &["http://[::1]/x"], &["http://[::2]/"]);
        check("localhost", &["http://localhost/"], &["http://localhost:3000/"]);
    }

    #[test]
    fn a_path_covers_what_is_under_it_and_not_what_begins_the_same() {
        check(
            "scratch.mit.edu/projects",
            &["https://scratch.mit.edu/projects", "https://scratch.mit.edu/projects/", "https://scratch.mit.edu/projects/1/editor?x=1", "https://cdn.scratch.mit.edu/projects/1", "https://scratch.mit.edu//projects/1", "https://scratch.mit.edu/a/../projects/1"],
            &["https://scratch.mit.edu/projects-old", "https://scratch.mit.edu/projectsold/1", "https://scratch.mit.edu/", "https://scratch.mit.edu/a/projects", "https://scratch.mit.edu/projects/../users", "https://scratch.mit.edu/Projects"],
        );
        check("scratch.mit.edu/projects/", &["https://scratch.mit.edu/projects"], &["https://scratch.mit.edu/projects-old"]);
    }

    #[test]
    fn a_parameter_must_be_there_whatever_others_are() {
        check(
            "youtube.com/watch?v=abc",
            &["https://www.youtube.com/watch?v=abc", "https://m.youtube.com/watch?t=30s&v=abc&list=x#c", "https://youtu.be/watch?v=abc", "https://youtube.com/watch/?v=abc", "https://youtube.com/watch/more?v=abc"],
            &["https://youtube.com/watch", "https://youtube.com/watch?v=abcd", "https://youtube.com/watch?v=ABC", "https://youtube.com/watch?w=abc", "https://youtube.com/?v=abc", "https://youtu.be/abc"],
        );
        check("a.example/p?x=1&y=2", &["https://a.example/p?y=2&z=3&x=1"], &["https://a.example/p?x=1", "https://a.example/p?x=2&y=1"]);
        check("a.example/p?flag", &["https://a.example/p?flag", "https://a.example/p?flag="], &["https://a.example/p?flag=1"]);
        check("a.example/p?q=red+pandas", &["https://a.example/p?q=red%20pandas"], &["https://a.example/p?q=red%2Bpandas"]);
    }

    #[test]
    fn a_port_is_part_of_the_host_unless_it_is_the_usual_one() {
        check("localhost:3000", &["http://localhost:3000/x", "https://localhost:3000/"], &["http://localhost/", "http://localhost:3001/"]);
        check("a.example", &["http://a.example:80/", "https://a.example:443/", "https://a.example:80/"], &["https://a.example:8443/"]);
        check("a.example:443", &["http://a.example/"], &["http://a.example:444/"]);
        check("a.example:8080", &["http://b.a.example:8080/"], &["http://b.a.example/"]);
    }

    #[test]
    fn a_pages_own_address_is_narrower_than_any_other_place_that_covers_it() {
        let places = [
            "youtube.com", "youtube.com/abc", "youtube.com/abc?t=30", "youtube.com/abc?t=30&t=30&t=30", "youtu.be", "youtu.be/abc", "youtu.be/abc?t=30", "m.youtube.com", "m.youtube.com/abc", "a.m.youtube.com",
            "a.m.youtube.com/abc?t=30&x=1", "192.168.1.20", "192.168.1.20/abc", "localhost:3000", "scratch.mit.edu", "cdn.scratch.mit.edu/abc",
        ];
        let pages = [
            "https://youtu.be/", "https://youtu.be/abc", "https://youtu.be/abc?t=30", "https://www.youtube.com/abc?t=30", "https://m.youtube.com/abc?t=30&t=30", "https://a.m.youtube.com/abc?t=30&x=1&y=2",
            "http://192.168.1.20/abc/d", "http://localhost:3000/a", "https://cdn.scratch.mit.edu/abc/d",
        ];
        for page in pages {
            let own = Place::parse(page).unwrap();
            assert_eq!(Some(&own), Place::at(&Url::parse(page).unwrap()).as_ref());
            for place in places.into_iter().chain(pages).map(|text| Place::parse(text).unwrap()).filter(|place| place.covers(&own) && *place != own) {
                assert!(own.narrowness() > place.narrowness(), "{page} is narrower than {place:?}");
            }
        }
    }

    #[test]
    fn spelling_makes_no_difference() {
        check("HTTP://WWW.Poki.COM./EN/#x", &["https://poki.com/EN/g", "https://poki.com./EN"], &["https://poki.com/en"]);
        check("a.example/%7Emia/caf%C3%A9", &["https://a.example/~mia/caf%c3%a9", "https://a.example/%7emia/café/x"], &["https://a.example/mia"]);
        check("a.example/%70lay", &["https://a.example/play"], &["https://a.example/%2570lay"]);
        // An encoded slash separates nothing.
        check("a.example/a/b", &[], &["https://a.example/a%2Fb"]);
        check("bücher.example", &["https://xn--bcher-kva.example/", "https://BÜCHER.example/"], &[]);
        check("  poki.com ", &["https://poki.com/"], &[]);
        check("a.example/go?to=http://b.example", &["https://a.example/go?to=http%3A%2F%2Fb.example"], &[]);
    }

    #[test]
    fn what_is_not_a_page_is_no_place() {
        for text in ["", " ", "https://", "ftp://a.example/", "a b.example", "a.example:99999"] {
            assert_eq!(Place::parse(text), None, "{text}");
        }
        for url in ["about:blank", "data:text/html,hi", "file:///C:/x.html", "tauri://localhost/padtest.html", "blob:https://a.example/1"] {
            assert_eq!(Place::at(&Url::parse(url).unwrap()), None, "{url}");
        }
    }
}
