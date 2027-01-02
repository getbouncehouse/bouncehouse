//! What is kept of a page's address: not its secrets, and of a sign-in page
//! only the site.

use url::{Url, form_urlencoded};

use crate::site_of;

/// The longest address kept, in bytes. A longer one loses its query, then its path.
const MAX_URL: usize = 2048;
/// The longest title kept, in characters.
const MAX_TITLE: usize = 300;

/// Hosts where people sign in, by their first label.
const SIGN_IN_LABELS: [&str; 8] = ["login", "signin", "accounts", "auth", "sso", "oauth", "idp", "passport"];
/// Other hosts where people sign in.
const SIGN_IN_HOSTS: [&str; 4] = ["appleid.apple.com", "idmsa.apple.com", "id.twitch.tv", "id.atlassian.com"];
/// Parts of a path that say people sign in there, written as `plain` does.
const SIGN_IN_PARTS: [&str; 32] = [
    "login", "logon", "signin", "signon", "signup", "signout", "logout", "wplogin", "auth", "authorize", "authenticate", "authentication", "oauth",
    "oauth2", "sso", "saml", "saml2", "openid", "openidconnect", "resetpassword", "passwordreset", "forgotpassword", "changepassword", "newpassword",
    "magiclink", "verifyemail", "confirmemail", "emailverification", "otp", "mfa", "2fa", "twofactor",
];
/// Parameters only a sign-in has.
const SIGN_IN_PARAMS: [&str; 4] = ["idtoken", "samlresponse", "samlrequest", "loginchallenge"];

/// Parameters that let someone in, or say who they are.
const SECRETS: [&str; 30] = [
    "code", "state", "nonce", "csrf", "xsrf", "session", "sid", "phpsessid", "jsessionid", "auth", "authorization", "authkey", "jwt", "key", "passwd",
    "pwd", "pass", "otp", "ticket", "sig", "hmac", "credential", "credentials", "assertion", "email", "username", "login", "loginhint", "authuser", "magic",
];
const SECRET_ENDINGS: [&str; 6] = ["token", "secret", "password", "signature", "sessionid", "apikey"];
/// Parameters that follow a person from one site to another.
const TRACKING: [&str; 17] = [
    "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "fbclid", "msclkid", "yclid", "twclid", "ttclid", "igshid", "igsh", "mccid", "mceid",
    "hsenc", "hsmi", "veroid",
];
const PREFIXES: [&str; 3] = ["utm", "xamz", "xgoog"];

/// A page as history keeps it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Page {
    pub site: String,
    /// `None`: the site's sign-in pages.
    pub url: Option<String>,
}

impl Page {
    /// `None` for what is not an `http` or `https` page.
    pub fn at(url: &Url) -> Option<Page> {
        Some(Page { site: site_of(url)?, url: cleaned(url, true) })
    }

    /// A page that did not open. Of a sign-in page the host is kept too, so
    /// that an adult can allow it and not its whole site.
    pub fn blocked_at(url: &Url) -> Option<Page> {
        let Page { site, url: kept } = Page::at(url)?;
        Some(Page { site, url: Some(kept.unwrap_or_else(|| format!("{}/", url.origin().ascii_serialization()))) })
    }
}

/// A title as it is kept: on one line, and not too long. `None` if it says nothing.
pub fn title_kept(title: &str) -> Option<String> {
    let line: String = title.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let kept: String = line.trim().chars().take(MAX_TITLE).collect();
    (!kept.is_empty()).then(|| kept.trim_end().into())
}

/// A name without what people write differently: case, `-`, `_` and `.`.
fn plain(name: &str) -> String {
    name.chars().filter(|c| !matches!(c, '-' | '_' | '.')).collect::<String>().to_lowercase()
}

fn is_secret(name: &str, value: &str) -> bool {
    let name = plain(name);
    SECRETS.contains(&name.as_str())
        || TRACKING.contains(&name.as_str())
        || SECRET_ENDINGS.iter().any(|end| name.ends_with(end))
        || PREFIXES.iter().any(|start| name.starts_with(start))
        // A signed token, whatever it is called.
        || (value.starts_with("eyJ") && value.matches('.').count() == 2)
}

fn is_sign_in(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let by_host = SIGN_IN_HOSTS.contains(&host) || host.split_once('.').is_some_and(|(label, _)| SIGN_IN_LABELS.contains(&label));
    let by_path = || {
        url.path_segments().into_iter().flatten().any(|part| {
            let stem = part.rsplit_once('.').map_or(part, |(stem, _)| stem);
            SIGN_IN_PARTS.contains(&plain(stem).as_str())
        })
    };
    let by_query = || {
        let names: Vec<String> = url.query_pairs().map(|(name, _)| plain(&name)).collect();
        let has = |wanted: &str| names.iter().any(|name| name == wanted);
        SIGN_IN_PARAMS.into_iter().any(has) || (has("code") && has("state"))
    };
    by_host || by_path() || by_query()
}

/// The address without its secrets. `None` for a sign-in page. `outer` is
/// false for an address inside another one's query.
fn cleaned(url: &Url, outer: bool) -> Option<String> {
    if is_sign_in(url) {
        return None;
    }
    let mut kept = url.clone();
    kept.set_fragment(None);
    let _ = kept.set_username("");
    let _ = kept.set_password(None);
    let path = url.path();
    // Some servers write the session into the path.
    if let Some(at) = path.to_ascii_lowercase().find(";jsessionid=") {
        kept.set_path(&path[..at]);
    }
    let pairs: Vec<String> = url.query().unwrap_or_default().split('&').filter(|pair| !pair.is_empty()).filter_map(|pair| parameter(pair, outer)).collect();
    kept.set_query((!pairs.is_empty()).then(|| pairs.join("&")).as_deref());
    if kept.as_str().len() > MAX_URL {
        kept.set_query(None);
    }
    if kept.as_str().len() > MAX_URL {
        kept.set_path("/");
    }
    Some(kept.into())
}

/// One `name=value` as it is kept, in the page's own spelling, if it is.
fn parameter(pair: &str, outer: bool) -> Option<String> {
    let (name, value) = form_urlencoded::parse(pair.as_bytes()).next()?;
    if is_secret(&name, &value) {
        return None;
    }
    match Url::parse(&value).ok().filter(|inner| matches!(inner.scheme(), "http" | "https")) {
        Some(inner) if outer => {
            let inner = cleaned(&inner, false)?;
            Some(form_urlencoded::Serializer::new(String::new()).append_pair(&name, &inner).finish())
        }
        // An address in an address in an address is nothing an adult reads.
        Some(_) => None,
        None => Some(pair.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kept(url: &str) -> Option<String> {
        Page::at(&Url::parse(url).unwrap()).unwrap().url
    }

    #[test]
    fn an_address_loses_its_secrets_and_keeps_what_was_looked_at() {
        for (url, wanted) in [
            ("https://www.youtube.com/watch?v=abc&t=30s#comments", "https://www.youtube.com/watch?v=abc&t=30s"),
            ("https://www.google.com/search?q=red+pandas&utm_source=x", "https://www.google.com/search?q=red+pandas"),
            ("https://a.example/play?level=3&access_token=s&fbclid=f", "https://a.example/play?level=3"),
            ("https://a.example/play?X-Amz-Signature=s&x-amz-date=d", "https://a.example/play"),
            ("https://a.example/play?data=eyJhbGciOi.eyJzdWIi.c2ln&n=1", "https://a.example/play?n=1"),
            ("https://mia:secret@a.example/", "https://a.example/"),
            ("https://a.example/play;JSESSIONID=1A?n=1", "https://a.example/play?n=1"),
            // Kept as the page spells it.
            ("https://a.example/?q=a%20b&q=c+d&flag", "https://a.example/?q=a%20b&q=c+d&flag"),
            // An address in the query is cleaned too, and a sign-in one goes.
            ("https://a.example/go?to=https%3A%2F%2Fb.example%2F%3Fn%3D1%26token%3Ds", "https://a.example/go?to=https%3A%2F%2Fb.example%2F%3Fn%3D1"),
            ("https://a.example/go?to=https%3A%2F%2Fb.example%2Flogin%3Fu%3Dmia", "https://a.example/go"),
        ] {
            assert_eq!(kept(url).as_deref(), Some(wanted), "{url}");
        }
    }

    #[test]
    fn of_a_sign_in_page_only_the_site_is_kept() {
        for url in [
            "https://accounts.google.com/v3/signin/identifier?continue=x",
            "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
            "https://github.com/login",
            "https://a.example/users/sign_in",
            "https://a.example/wp-login.php",
            "https://a.example/callback?code=1&state=2",
            "https://a.example/done?id_token=1",
            "https://a.example/reset-password/c2VjcmV0",
        ] {
            assert_eq!(kept(url), None, "{url}");
        }
        assert_eq!(Page::at(&Url::parse("https://accounts.google.com/x").unwrap()).unwrap().site, "google.com");
        // Words that only contain one.
        for url in ["https://a.example/blogin", "https://a.example/authors/mia", "https://a.example/play?code=ABC"] {
            assert!(kept(url).is_some(), "{url}");
        }
    }

    #[test]
    fn a_blocked_sign_in_page_keeps_its_host() {
        let blocked = |url: &str| Page::blocked_at(&Url::parse(url).unwrap()).unwrap().url;
        assert_eq!(blocked("https://accounts.google.com/v3/signin/identifier?continue=x").as_deref(), Some("https://accounts.google.com/"));
        assert_eq!(blocked("http://a.example:8080/login").as_deref(), Some("http://a.example:8080/"));
        // Any other page as it would be kept.
        assert_eq!(blocked("https://a.example/play?level=3&token=s").as_deref(), Some("https://a.example/play?level=3"));
    }

    #[test]
    fn an_address_or_a_title_without_end_is_cut() {
        let long = "x".repeat(MAX_URL);
        assert_eq!(kept(&format!("https://a.example/play?q={long}")).unwrap(), "https://a.example/play");
        assert_eq!(kept(&format!("https://a.example/{long}")).unwrap(), "https://a.example/");
        assert_eq!(title_kept(" Tetris\n\u{7} ").as_deref(), Some("Tetris"));
        assert_eq!(title_kept(&"é".repeat(400)).unwrap().chars().count(), MAX_TITLE);
        assert_eq!(title_kept(" \n"), None);
    }
}
