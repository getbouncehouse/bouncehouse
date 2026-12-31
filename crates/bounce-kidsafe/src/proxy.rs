//! Applies the bundle to a webview that is given a proxy: every connection a
//! profile makes comes here, and opens, goes to a safe server, or is refused.
//! The page's encryption is end to end, so the proxy sees which host is asked
//! for and nothing of what is said.

use std::collections::HashMap;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, lookup_host};
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

use crate::rules::rule;
use crate::{Decision, Filter, Why, decide};

/// A request's head may be this long, and take this long to arrive.
const HEAD_MAX: usize = 8 * 1024;
const HEAD_WAIT: Duration = Duration::from_secs(10);
const DIAL_WAIT: Duration = Duration::from_secs(30);
/// How long each of a host's addresses gets before the next is tried beside it.
const NEXT_ADDRESS: Duration = Duration::from_millis(250);

/// Whether kid safe is on for one profile, shared with its proxy.
pub struct Switch(watch::Sender<bool>);

impl Switch {
    pub fn new(on: bool) -> Switch {
        Switch(watch::Sender::new(on))
    }

    /// Turns it on or off. A change ends every open connection, so nothing
    /// made under the old setting outlives it.
    pub fn set(&self, on: bool) {
        self.0.send_if_modified(|was| std::mem::replace(was, on) != on);
    }
}

/// A listener for `serve`, on this computer only.
pub fn bind() -> io::Result<std::net::TcpListener> {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

/// Told of each connection refused, before the page is: the host, and why.
/// It may block.
pub type OnBlocked = Arc<dyn Fn(&str, Why) + Send + Sync>;

/// Serves one profile's connections for as long as it is polled, and `switch`
/// is kept. An error is the listener's: a connection's own ends only that
/// connection.
pub fn serve(listener: std::net::TcpListener, switch: &Switch, filter: Arc<Filter>, on_blocked: OnBlocked) -> impl Future<Output = io::Result<()>> + Send + use<> {
    let on = switch.0.subscribe();
    accept_each(listener, move |client| {
        let (mut on, filter, on_blocked) = (on.clone(), filter.clone(), on_blocked.clone());
        tokio::spawn(async move {
            let filter = on.borrow_and_update().then_some(&*filter);
            tokio::select! {
                _ = tunnel(client, filter, on_blocked) => {}
                _ = on.changed() => {}
            }
        });
    })
}

async fn accept_each(listener: std::net::TcpListener, each: impl Fn(TcpStream)) -> io::Result<()> {
    let listener = TcpListener::from_std(listener)?;
    loop {
        match listener.accept().await {
            Ok((client, _)) => each(client),
            // Out of files, or a client already gone: the next may do.
            Err(_) => sleep(Duration::from_millis(50)).await,
        }
    }
}

/// The profiles that share one proxy, where a browser takes one for all of
/// them. Each connection names its profile by the pass it signs in with.
#[derive(Default)]
pub struct Profiles(Mutex<HashMap<String, (watch::Receiver<bool>, OnBlocked)>>);

impl Profiles {
    /// Lets in the connections that sign in with `pass`, as user name and
    /// password both, under `switch` for as long as it is kept.
    pub fn add(&self, pass: &str, switch: &Switch, on_blocked: OnBlocked) {
        let sent = format!("Basic {}", BASE64_STANDARD.encode(format!("{pass}:{pass}")));
        self.0.lock().unwrap_or_else(PoisonError::into_inner).insert(sent, (switch.0.subscribe(), on_blocked));
    }

    fn signed_in(&self, head: &[u8]) -> Option<(watch::Receiver<bool>, OnBlocked)> {
        let sent = headers(head).find(|(name, _)| name.eq_ignore_ascii_case(b"proxy-authorization"))?.1;
        self.0.lock().unwrap_or_else(PoisonError::into_inner).get(std::str::from_utf8(sent).ok()?).cloned()
    }
}

/// Serves the connections of every profile in `profiles`, for as long as it
/// is polled. One that names none of them is asked to sign in to `realm`, and
/// opens nothing.
pub async fn serve_shared(listener: std::net::TcpListener, realm: String, profiles: Arc<Profiles>, filter: Arc<Filter>) -> io::Result<()> {
    let realm: Arc<str> = realm.into();
    accept_each(listener, move |client| {
        tokio::spawn(shared(client, realm.clone(), profiles.clone(), filter.clone()));
    })
    .await
}

async fn shared(mut client: TcpStream, realm: Arc<str>, profiles: Arc<Profiles>, filter: Arc<Filter>) -> io::Result<()> {
    let Ok(Ok((head, early))) = timeout(HEAD_WAIT, read_head(&mut client)).await else { return Ok(()) };
    if target(&String::from_utf8_lossy(&head)).is_none() {
        return refuse(&mut client, "405 Method Not Allowed").await;
    }
    let Some((mut on, on_blocked)) = profiles.signed_in(&head) else {
        return refuse(&mut client, &format!("407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"{realm}\"")).await;
    };
    let filter = on.borrow_and_update().then_some(&*filter);
    tokio::select! {
        ended = carry(client, &head, &early, filter, on_blocked) => ended,
        _ = on.changed() => Ok(()),
    }
}

/// One connection of `serve`'s. With no filter, kid safe is off.
async fn tunnel(mut client: TcpStream, filter: Option<&Filter>, on_blocked: OnBlocked) -> io::Result<()> {
    let Ok(Ok((head, early))) = timeout(HEAD_WAIT, read_head(&mut client)).await else { return Ok(()) };
    carry(client, &head, &early, filter, on_blocked).await
}

/// A CONNECT request, then bytes both ways until either ends; or one plain
/// HTTP request, which is how Chromium and WebKitGTK ask a proxy for a page
/// with no encryption.
async fn carry(mut client: TcpStream, head: &[u8], early: &[u8], filter: Option<&Filter>, on_blocked: OnBlocked) -> io::Result<()> {
    let text = String::from_utf8_lossy(head);
    let Some((host, port)) = target(&text) else { return refuse(&mut client, "405 Method Not Allowed").await };
    let Some(server) = open(&mut client, host, port, filter, on_blocked).await? else { return Ok(()) };
    if connect_target(&text).is_some() { join(client, server, early).await } else { pass_on(client, server, head, early).await }
}

/// A connection to a host, or to the safe server that answers for it. None
/// where there is none, and the client has been told.
async fn open(client: &mut TcpStream, host: &str, port: u16, filter: Option<&Filter>, on_blocked: OnBlocked) -> io::Result<Option<TcpStream>> {
    // Dialled while the filter is asked, so asking costs no time; nothing is
    // sent until it answers.
    let mut dials = JoinSet::new();
    let mut start = |server: &str| {
        let server = server.to_string();
        dials.spawn(async move { timeout(DIAL_WAIT, dial(&server, port)).await });
    };
    if filter.is_none() || matches!(rule(host), None | Some(Decision::Open)) {
        start(host);
    }
    if let Some(filter) = filter {
        match decide(host, filter).await {
            Decision::Open => {}
            Decision::Locked(server) => start(server),
            Decision::Blocked(why) => {
                let host = host.to_string();
                let _ = tokio::task::spawn_blocking(move || on_blocked(&host, why)).await;
                return refuse(client, "403 Forbidden").await.map(|()| None);
            }
        }
    }
    let Some(Ok(Ok(Ok(server)))) = dials.join_next().await else { return refuse(client, "502 Bad Gateway").await.map(|()| None) };
    // Games send small messages that can't wait for more.
    client.set_nodelay(true)?;
    server.set_nodelay(true)?;
    Ok(Some(server))
}

async fn join(mut client: TcpStream, mut server: TcpStream, early: &[u8]) -> io::Result<()> {
    client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    server.write_all(early).await?;
    tokio::io::copy_bidirectional(&mut client, &mut server).await.map(drop)
}

/// Passes on one plain HTTP request and its answer. Only one: the browser may
/// send its next on this connection to another host, which nobody has decided
/// on, so anything past the first request's body ends the connection, and the
/// browser asks again on a new one.
async fn pass_on(mut client: TcpStream, mut server: TcpStream, head: &[u8], early: &[u8]) -> io::Result<()> {
    let Some((request, body)) = own_request(head).filter(|(_, body)| early.len() as u64 <= *body) else {
        return refuse(&mut client, "400 Bad Request").await;
    };
    let (mut from_client, mut to_client) = client.split();
    let (mut from_server, mut to_server) = server.split();
    let up = async {
        to_server.write_all(&request).await?;
        to_server.write_all(early).await?;
        tokio::io::copy(&mut (&mut from_client).take(body - early.len() as u64), &mut to_server).await?;
        from_client.read(&mut [0]).await.map(drop)
    };
    tokio::select! {
        ended = up => ended,
        ended = tokio::io::copy(&mut from_server, &mut to_client) => ended.map(drop),
    }
}

async fn refuse(client: &mut TcpStream, status: &str) -> io::Result<()> {
    client.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await
}

/// A request's head, and whatever came after it.
async fn read_head(client: &mut TcpStream) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut read = Vec::new();
    loop {
        if let Some(end) = read.windows(4).position(|w| w == b"\r\n\r\n") {
            let early = read.split_off(end + 4);
            return Ok((read, early));
        }
        if read.len() > HEAD_MAX || client.read_buf(&mut read).await? == 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
}

/// The host and port a request to a proxy names, of either kind.
fn target(head: &str) -> Option<(&str, u16)> {
    connect_target(head).or_else(|| plain_target(head))
}

/// The host and port a CONNECT request names.
fn connect_target(head: &str) -> Option<(&str, u16)> {
    let mut words = head.lines().next()?.split(' ');
    let (method, target) = (words.next()?, words.next()?);
    let (host, port) = target.rsplit_once(':')?;
    let host = unbracketed(host);
    (method == "CONNECT" && !host.is_empty()).then_some((host, port.parse().ok()?))
}

/// The host and port a request to a proxy for a plain HTTP page names.
fn plain_target(head: &str) -> Option<(&str, u16)> {
    let target = strip_http(head.lines().next()?.split(' ').nth(1)?)?;
    let authority = target.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !port.ends_with(']') => (host, port.parse().ok()?),
        _ => (authority, 80),
    };
    let host = unbracketed(host);
    (!host.is_empty()).then_some((host, port))
}

fn strip_http(target: &str) -> Option<&str> {
    target.get(..7).filter(|scheme| scheme.eq_ignore_ascii_case("http://")).map(|_| &target[7..])
}

fn unbracketed(host: &str) -> &str {
    host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host)
}

/// A head's lines after its first, as names and values.
fn headers(head: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    head.split(|b| *b == b'\n').skip(1).filter_map(|line| {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let colon = line.iter().position(|b| *b == b':')?;
        Some((&line[..colon], line[colon + 1..].trim_ascii()))
    })
}

/// A plain request to a proxy as the site itself is asked, once and without
/// the pass, and how long its body is. None for one whose end can't be told.
fn own_request(head: &[u8]) -> Option<(Vec<u8>, u64)> {
    let line = std::str::from_utf8(head.split(|b| *b == b'\r').next()?).ok()?;
    let mut words = line.split(' ');
    let (method, target, version) = (words.next()?, strip_http(words.next()?)?, words.next()?);
    let path = target.find(['/', '?']).map_or("", |at| &target[at..]);
    let slash = if path.starts_with('/') { "" } else { "/" };
    let mut request = format!("{method} {slash}{path} {version}\r\n").into_bytes();
    let mut body = None;
    for (name, value) in headers(head) {
        let is = |other: &str| name.eq_ignore_ascii_case(other.as_bytes());
        if is("transfer-encoding") {
            return None;
        }
        if is("content-length") {
            let length: u64 = std::str::from_utf8(value).ok()?.parse().ok()?;
            if body.replace(length).is_some() {
                return None;
            }
        }
        if is("connection") || is("keep-alive") || is("proxy-connection") || is("proxy-authorization") {
            continue;
        }
        request.extend([name, b": ", value, b"\r\n"].concat());
    }
    request.extend(b"Connection: close\r\n\r\n");
    Some((request, body.unwrap_or(0)))
}

/// Connects to whichever of a host's addresses answers first, starting them a
/// moment apart, the two kinds in turn: on a network where one kind goes
/// nowhere, the other is used without a long wait.
async fn dial(host: &str, port: u16) -> io::Result<TcpStream> {
    let mut dials = JoinSet::new();
    for (i, address) in in_turn(lookup_host((host, port)).await?.collect()).into_iter().enumerate() {
        dials.spawn(async move {
            sleep(NEXT_ADDRESS * i as u32).await;
            TcpStream::connect(address).await
        });
    }
    let mut error = io::Error::from(io::ErrorKind::NotFound);
    while let Some(dialled) = dials.join_next().await {
        match dialled.map_err(io::Error::other).flatten() {
            Ok(stream) => return Ok(stream),
            Err(e) => error = e,
        }
    }
    Err(error)
}

/// IPv6 and IPv4 addresses alternating, whichever kind the system put first leading.
fn in_turn(addresses: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let first = addresses.first().is_some_and(SocketAddr::is_ipv6);
    let (lead, other): (Vec<_>, Vec<_>) = addresses.into_iter().partition(|a| a.is_ipv6() == first);
    let (mut lead, mut other) = (lead.into_iter(), other.into_iter());
    let mut turns = Vec::new();
    while lead.len() + other.len() > 0 {
        turns.extend(lead.next());
        turns.extend(other.next());
    }
    turns
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filter::tests::stand_in;
    use std::sync::Mutex;

    #[test]
    fn only_connect_names_a_target() {
        assert_eq!(connect_target("CONNECT poki.com:443 HTTP/1.1\r\nHost: poki.com\r\n\r\n"), Some(("poki.com", 443)));
        assert_eq!(connect_target("CONNECT [::1]:8080 HTTP/1.1\r\n\r\n"), Some(("::1", 8080)));
        for head in ["GET http://poki.com:80/ HTTP/1.1\r\n\r\n", "CONNECT poki.com HTTP/1.1\r\n\r\n", "CONNECT :443 HTTP/1.1\r\n\r\n", "CONNECT a:99999 HTTP/1.1\r\n\r\n", "\r\n\r\n"] {
            assert_eq!(connect_target(head), None, "{head:?}");
        }
    }

    #[test]
    fn the_two_kinds_of_address_take_turns() {
        let list = |s: &[&str]| s.iter().map(|a| a.parse().unwrap()).collect::<Vec<SocketAddr>>();
        assert_eq!(in_turn(list(&["[::1]:1", "[::2]:1", "[::3]:1", "1.1.1.1:1"])), list(&["[::1]:1", "1.1.1.1:1", "[::2]:1", "[::3]:1"]));
    }

    /// A connection to a proxy with kid safe on or off, its switch, and what
    /// it says it refused.
    async fn proxy(on: bool) -> (TcpStream, Switch, Arc<Mutex<Vec<(String, Why)>>>) {
        let listener = bind().unwrap();
        let address = listener.local_addr().unwrap();
        assert!(address.ip().is_loopback());
        let switch = Switch::new(on);
        let refused = Arc::new(Mutex::new(Vec::new()));
        let (filter, _) = stand_in(1).await;
        let told = refused.clone();
        tokio::spawn(serve(listener, &switch, Arc::new(filter), Arc::new(move |host, why| told.lock().unwrap().push((host.to_string(), why)))));
        (TcpStream::connect(address).await.unwrap(), switch, refused)
    }

    /// The port of a server that sends back what it gets.
    async fn echo() -> u16 {
        let echo = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = echo.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut peer, _) = echo.accept().await.unwrap();
            let (mut from, mut to) = peer.split();
            tokio::io::copy(&mut from, &mut to).await.unwrap();
        });
        port
    }

    async fn answer(client: &mut TcpStream, request: &str) -> String {
        client.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        client.read_to_string(&mut answer).await.unwrap();
        answer
    }

    #[tokio::test]
    async fn bytes_cross_both_ways_from_the_first_and_the_end_crosses_too() {
        let port = echo().await;
        let (mut client, _switch, _) = proxy(true).await;
        client.write_all(format!("CONNECT localhost:{port} HTTP/1.1\r\n\r\nearly").as_bytes()).await.unwrap();
        client.write_all(b" late").await.unwrap();
        client.shutdown().await.unwrap();
        assert_eq!(answer(&mut client, "").await, "HTTP/1.1 200 Connection Established\r\n\r\nearly late");
    }

    #[tokio::test]
    async fn turning_it_on_or_off_ends_what_was_open_and_setting_it_again_does_not() {
        let port = echo().await;
        let (mut client, switch, _) = proxy(false).await;
        client.write_all(format!("CONNECT localhost:{port} HTTP/1.1\r\n\r\na").as_bytes()).await.unwrap();
        let mut start = [0; 40];
        client.read_exact(&mut start).await.unwrap();
        assert_eq!(start.last(), Some(&b'a'));
        switch.set(false);
        client.write_all(b"b").await.unwrap();
        assert_eq!(client.read_u8().await.unwrap(), b'b');
        switch.set(true);
        assert_eq!(timeout(Duration::from_secs(5), client.read(&mut start)).await.unwrap().unwrap_or(0), 0);
    }

    #[tokio::test]
    async fn a_blocked_host_is_refused_and_told_of_first() {
        for (host, why) in [("www.startpage.com", Why::Search), ("www.croxyproxy.com", Why::Proxy), ("bad.example", Why::Filter)] {
            for request in [format!("CONNECT {host}:443"), format!("GET http://{host}/")] {
                let (mut client, _switch, refused) = proxy(true).await;
                assert!(answer(&mut client, &format!("{request} HTTP/1.1\r\n\r\n")).await.starts_with("HTTP/1.1 403 "), "{request}");
                assert_eq!(*refused.lock().unwrap(), [(host.to_string(), why)]);
            }
        }
    }

    #[tokio::test]
    async fn a_plain_page_opens_through_a_profiles_own_proxy() {
        let port = echo().await;
        let (mut client, _switch, _) = proxy(true).await;
        client.write_all(format!("GET http://localhost:{port}/a HTTP/1.1\r\n\r\n").as_bytes()).await.unwrap();
        let mut start = [0; 16];
        client.read_exact(&mut start).await.unwrap();
        assert_eq!(&start, b"GET /a HTTP/1.1\r");
    }

    #[tokio::test]
    async fn with_kid_safe_off_nothing_is_asked_or_refused() {
        // Dialled, and not there: `.invalid` never is.
        let (mut client, _switch, refused) = proxy(false).await;
        assert!(answer(&mut client, "CONNECT bad.invalid:443 HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 502 "));
        assert!(refused.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_page_that_fetches_the_proxy_itself_gets_nothing() {
        let (mut client, _switch, _) = proxy(true).await;
        assert!(answer(&mut client, "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await.starts_with("HTTP/1.1 405 "));
    }

    #[tokio::test]
    async fn a_host_that_does_not_answer_is_a_bad_gateway() {
        let closed = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
        let (mut client, _switch, _) = proxy(true).await;
        assert!(answer(&mut client, &format!("CONNECT 127.0.0.1:{closed} HTTP/1.1\r\n\r\n")).await.starts_with("HTTP/1.1 502 "));
    }

    /// A shared proxy with two profiles, one with kid safe on and one off:
    /// its address, their switches, and what the first was refused.
    async fn two_profiles() -> (SocketAddr, [Switch; 2], Arc<Mutex<Vec<String>>>) {
        let listener = bind().unwrap();
        let address = listener.local_addr().unwrap();
        let (filter, _) = stand_in(9).await;
        let (profiles, refused, switches) = (Arc::new(Profiles::default()), Arc::new(Mutex::new(Vec::new())), [Switch::new(true), Switch::new(false)]);
        let told = refused.clone();
        profiles.add("kid", &switches[0], Arc::new(move |host, _| told.lock().unwrap().push(host.to_string())));
        profiles.add("adult", &switches[1], Arc::new(|host, _| panic!("{host} was refused")));
        tokio::spawn(serve_shared(listener, "here".into(), profiles, Arc::new(filter)));
        (address, switches, refused)
    }

    fn pass(name: &str) -> String {
        format!("Proxy-Authorization: Basic {}\r\n", BASE64_STANDARD.encode(format!("{name}:{name}")))
    }

    async fn ask(address: SocketAddr, request: &str) -> String {
        answer(&mut TcpStream::connect(address).await.unwrap(), request).await
    }

    #[tokio::test]
    async fn a_shared_proxy_opens_nothing_for_a_connection_that_names_no_profile() {
        let (address, _switches, _) = two_profiles().await;
        for pass in [String::new(), pass("stranger"), "Proxy-Authorization: Basic\r\n".into()] {
            for request in ["CONNECT localhost:1", "GET http://localhost:1/"] {
                let answer = ask(address, &format!("{request} HTTP/1.1\r\n{pass}\r\n")).await;
                assert!(answer.starts_with("HTTP/1.1 407 ") && answer.contains("\r\nProxy-Authenticate: Basic realm=\"here\"\r\n"), "{answer}");
            }
        }
        // A page that fetches the port itself isn't told where to sign in.
        assert!(ask(address, "GET / HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 405 "));
    }

    #[tokio::test]
    async fn a_shared_proxy_keeps_each_profiles_own_setting() {
        let (address, switches, refused) = two_profiles().await;
        let port = echo().await;
        for request in ["CONNECT bad.invalid:443", "GET http://bad.invalid/"] {
            let request = |name| format!("{request} HTTP/1.1\r\n{}\r\n", pass(name));
            assert!(ask(address, &request("kid")).await.starts_with("HTTP/1.1 403 "));
            assert!(ask(address, &request("adult")).await.starts_with("HTTP/1.1 502 "));
        }
        assert_eq!(*refused.lock().unwrap(), ["bad.invalid", "bad.invalid"]);
        // Switching one profile leaves what the other has open.
        let mut adult = TcpStream::connect(address).await.unwrap();
        adult.write_all(format!("CONNECT localhost:{port} HTTP/1.1\r\n{}\r\na", pass("adult")).as_bytes()).await.unwrap();
        let mut start = [0; 40];
        adult.read_exact(&mut start).await.unwrap();
        switches[0].set(false);
        adult.write_all(b"b").await.unwrap();
        assert_eq!(adult.read_u8().await.unwrap(), b'b');
        switches[1].set(true);
        assert_eq!(timeout(Duration::from_secs(5), adult.read(&mut start)).await.unwrap().unwrap_or(0), 0);
    }

    #[tokio::test]
    async fn a_plain_request_reaches_the_site_as_its_own_and_a_second_never_does() {
        let (address, _switches, _) = two_profiles().await;
        let site = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = site.local_addr().unwrap().port();
        let seen = tokio::spawn(async move {
            // A site that keeps the connection open though asked to close it.
            let (mut peer, _) = site.accept().await.unwrap();
            let mut seen = vec![0; 1024];
            let mut length = 0;
            while !seen[..length].ends_with(b"body") {
                length += peer.read(&mut seen[length..]).await.unwrap();
            }
            peer.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await.unwrap();
            let more = peer.read(&mut seen[length..]).await.unwrap_or(0);
            String::from_utf8(seen[..length + more].to_vec()).unwrap()
        });
        let mut client = TcpStream::connect(address).await.unwrap();
        let head = format!("POST http://localhost:{port}/a?b HTTP/1.1\r\nHost: localhost\r\nProxy-Connection: keep-alive\r\n{}Content-Length: 4\r\n\r\nbo", pass("kid"));
        client.write_all(head.as_bytes()).await.unwrap();
        client.write_all(b"dy").await.unwrap();
        let mut answer = [0; 40];
        client.read_exact(&mut answer).await.unwrap();
        assert!(answer.ends_with(b"\r\n\r\nok"));
        client.write_all(format!("GET http://bad.example/ HTTP/1.1\r\n{}\r\n", pass("kid")).as_bytes()).await.unwrap();
        assert_eq!(client.read(&mut answer).await.unwrap_or(0), 0);
        assert_eq!(seen.await.unwrap(), "POST /a?b HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbody");
    }

    #[test]
    fn a_plain_request_names_its_host_and_where_its_body_ends() {
        for (target, host) in [("http://a.example/x:9", ("a.example", 80)), ("HTTP://a.example:81?q", ("a.example", 81)), ("http://b@[::1]/", ("::1", 80)), ("http://[::1]:82/", ("::1", 82))] {
            assert_eq!(plain_target(&format!("GET {target} HTTP/1.1\r\n\r\n")), Some(host), "{target}");
        }
        for target in ["/", "https://a.example/", "http:///", "http://a.example:x/", "a.example:80"] {
            assert_eq!(plain_target(&format!("GET {target} HTTP/1.1\r\n\r\n")), None, "{target}");
        }
        assert_eq!(own_request(b"GET http://a.example?q HTTP/1.1\r\n\r\n"), Some((b"GET /?q HTTP/1.1\r\nConnection: close\r\n\r\n".to_vec(), 0)));
        for unclear in ["Transfer-Encoding: chunked", "Content-Length: 1\r\nContent-Length: 2", "Content-Length: x"] {
            assert_eq!(own_request(format!("POST http://a.example/ HTTP/1.1\r\n{unclear}\r\n\r\n").as_bytes()), None, "{unclear}");
        }
    }
}
