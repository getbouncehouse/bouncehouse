//! Applies the bundle to a webview that is given a proxy: every connection a
//! profile makes comes here, and opens, goes to a safe server, or is refused.
//! The page's encryption is end to end, so the proxy sees which host is asked
//! for and nothing of what is said.

use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, lookup_host};
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

use crate::rules::{Rule, rule};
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
    async move {
        let listener = TcpListener::from_std(listener)?;
        loop {
            match listener.accept().await {
                Ok((client, _)) => {
                    let (mut on, filter, on_blocked) = (on.clone(), filter.clone(), on_blocked.clone());
                    tokio::spawn(async move {
                        let filter = on.borrow_and_update().then_some(&*filter);
                        tokio::select! {
                            _ = tunnel(client, filter, on_blocked) => {}
                            _ = on.changed() => {}
                        }
                    });
                }
                // Out of files, or a client already gone: the next may do.
                Err(_) => sleep(Duration::from_millis(50)).await,
            }
        }
    }
}

/// One connection: a CONNECT request, then bytes both ways until either ends.
/// With no filter, kid safe is off.
async fn tunnel(mut client: TcpStream, filter: Option<&Filter>, on_blocked: OnBlocked) -> io::Result<()> {
    let Ok(Ok((head, early))) = timeout(HEAD_WAIT, read_head(&mut client)).await else { return Ok(()) };
    let Some((host, port)) = connect_target(&head) else { return refuse(&mut client, "405 Method Not Allowed").await };
    // Dialled while the filter is asked, so asking costs no time; nothing is
    // sent until it answers.
    let mut dials = JoinSet::new();
    let mut start = |server: &str| {
        let server = server.to_string();
        dials.spawn(async move { timeout(DIAL_WAIT, dial(&server, port)).await });
    };
    if filter.is_none() || rule(host) == Rule::Ask {
        start(host);
    }
    if let Some(filter) = filter {
        match decide(host, filter).await {
            Decision::Open if rule(host) == Rule::Ask => {}
            Decision::Open => start(host),
            Decision::Locked(server) => start(server),
            Decision::Blocked(why) => {
                let host = host.to_string();
                let _ = tokio::task::spawn_blocking(move || on_blocked(&host, why)).await;
                return refuse(&mut client, "403 Forbidden").await;
            }
        }
    }
    let Some(Ok(Ok(Ok(mut server)))) = dials.join_next().await else { return refuse(&mut client, "502 Bad Gateway").await };
    // Games send small messages that can't wait for more.
    client.set_nodelay(true)?;
    server.set_nodelay(true)?;
    client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    server.write_all(&early).await?;
    tokio::io::copy_bidirectional(&mut client, &mut server).await.map(drop)
}

async fn refuse(client: &mut TcpStream, status: &str) -> io::Result<()> {
    client.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await
}

/// A request's head, and whatever came after it.
async fn read_head(client: &mut TcpStream) -> io::Result<(String, Vec<u8>)> {
    let mut read = Vec::new();
    loop {
        if let Some(end) = read.windows(4).position(|w| w == b"\r\n\r\n") {
            let early = read.split_off(end + 4);
            return Ok((String::from_utf8_lossy(&read).into_owned(), early));
        }
        if read.len() > HEAD_MAX || client.read_buf(&mut read).await? == 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
}

/// The host and port a CONNECT request names.
fn connect_target(head: &str) -> Option<(&str, u16)> {
    let mut words = head.lines().next()?.split(' ');
    let (method, target) = (words.next()?, words.next()?);
    let (host, port) = target.rsplit_once(':')?;
    let host = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
    (method == "CONNECT" && !host.is_empty()).then_some((host, port.parse().ok()?))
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
    let mut turns: Vec<_> = lead.into_iter().enumerate().map(|(i, a)| (2 * i, a)).collect();
    turns.extend(other.into_iter().enumerate().map(|(i, a)| (2 * i + 1, a)));
    turns.sort_by_key(|(turn, _)| *turn);
    turns.into_iter().map(|(_, a)| a).collect()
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
            let (mut client, _switch, refused) = proxy(true).await;
            assert!(answer(&mut client, &format!("CONNECT {host}:443 HTTP/1.1\r\n\r\n")).await.starts_with("HTTP/1.1 403 "), "{host}");
            assert_eq!(*refused.lock().unwrap(), [(host.to_string(), why)]);
        }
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
}
