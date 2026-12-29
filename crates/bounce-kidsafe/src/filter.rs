//! The family filter: Cloudflare for Families, asked over HTTPS whether it
//! would give a host's address. It answers 0.0.0.0 for a host it blocks. Its
//! answer is only that yes or no: names are still looked up as the system
//! does, so a filter on the home's own network counts too.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const HOST: &str = "family.cloudflare-dns.com";
/// Its addresses, so that nothing on the network can answer in its place or
/// has to be asked for them.
const ADDRESSES: [&str; 4] = ["1.1.1.3", "1.0.0.3", "2606:4700:4700::1113", "2606:4700:4700::1003"];
const WAIT: Duration = Duration::from_secs(3);
const TRIES: usize = 2;
const KEEP: Duration = Duration::from_secs(10 * 60);
const KEEP_MOST: usize = 4096;

pub struct Filter {
    client: reqwest::Client,
    url: String,
    /// What it said of each host, and when.
    said: Mutex<HashMap<String, (bool, Instant)>>,
}

impl Filter {
    pub fn new() -> Result<Filter, String> {
        set_tls();
        let addresses: Vec<SocketAddr> = ADDRESSES.iter().filter_map(|a| a.parse::<IpAddr>().ok()).map(|ip| (ip, 443).into()).collect();
        Filter::at(format!("https://{HOST}/dns-query"), reqwest::Client::builder().resolve_to_addrs(HOST, &addresses))
    }

    pub(crate) fn at(url: String, client: reqwest::ClientBuilder) -> Result<Filter, String> {
        let client = client.no_proxy().timeout(WAIT).build().map_err(|e| e.to_string())?;
        Ok(Filter { client, url, said: Mutex::default() })
    }

    /// Whether it blocks a host. What it last said stands when it can't be
    /// reached; an error is a host it has said nothing of.
    pub async fn blocks(&self, host: &str) -> Result<bool, String> {
        let host = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
        let last = self.said().get(&host).copied();
        if let Some((blocked, at)) = last
            && at.elapsed() < KEEP
        {
            return Ok(blocked);
        }
        let question = question(&host).ok_or("not a host's name")?;
        let mut error = String::new();
        for _ in 0..TRIES {
            match self.ask(question.clone()).await {
                Ok(blocked) => {
                    let mut said = self.said();
                    if said.len() >= KEEP_MOST {
                        said.retain(|_, (_, at)| at.elapsed() < KEEP);
                        if said.len() >= KEEP_MOST {
                            said.clear();
                        }
                    }
                    said.insert(host, (blocked, Instant::now()));
                    return Ok(blocked);
                }
                Err(e) => error = e,
            }
        }
        last.map(|(blocked, _)| blocked).ok_or(error)
    }

    fn said(&self) -> std::sync::MutexGuard<'_, HashMap<String, (bool, Instant)>> {
        self.said.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn ask(&self, question: Vec<u8>) -> Result<bool, String> {
        const DNS: &str = "application/dns-message";
        let request = self.client.post(&self.url).header("content-type", DNS).header("accept", DNS).body(question);
        let answer = request.send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
        let answer = answer.bytes().await.map_err(|e| e.to_string())?;
        blocked(&answer).ok_or_else(|| "an answer that can't be read".into())
    }
}

/// The updater's TLS, if it isn't set yet.
fn set_tls() {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// A DNS question for a host's IPv4 addresses.
fn question(host: &str) -> Option<Vec<u8>> {
    let mut message = vec![0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    for label in host.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        message.push(label.len() as u8);
        message.extend(label.as_bytes());
    }
    message.extend([0, 0, 1, 0, 1]);
    (host.len() <= 253).then_some(message)
}

/// Whether a DNS answer gives 0.0.0.0. None for one that is cut short or
/// says the lookup itself failed; a host that doesn't exist isn't blocked.
fn blocked(answer: &[u8]) -> Option<bool> {
    let word = |at: usize| Some(u16::from_be_bytes([*answer.get(at)?, *answer.get(at + 1)?]));
    let name_end = |mut at: usize| loop {
        match *answer.get(at)? {
            0 => return Some(at + 1),
            pointer if pointer >= 0xc0 => return Some(at + 2),
            length => at += 1 + usize::from(length),
        }
    };
    if !matches!(answer.get(3)? & 15, 0 | 3) {
        return None;
    }
    let mut at = 12;
    for _ in 0..word(4)? {
        at = name_end(at)? + 4;
    }
    for _ in 0..word(6)? {
        at = name_end(at)?;
        let (kind, length) = (word(at)?, usize::from(word(at + 8)?));
        let data = answer.get(at + 10..at + 10 + length)?;
        if kind == 1 && data == [0, 0, 0, 0] {
            return Some(true);
        }
        at += 10 + length;
    }
    Some(false)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// An answer to `question` that gives `ip` after an alias.
    fn answer(question: &[u8], ip: [u8; 4]) -> Vec<u8> {
        let mut message = question.to_vec();
        (message[2], message[7]) = (0x81, 2);
        message.extend([0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 60, 0, 2, 0xc0, 12]);
        message.extend([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4]);
        message.extend(ip);
        message
    }

    /// A filter that blocks names with `bad` in them, and how often it was
    /// asked. It stops answering after `answers`.
    pub(crate) async fn stand_in(answers: usize) -> (Filter, Arc<AtomicUsize>) {
        set_tls();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/dns-query", listener.local_addr().unwrap());
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        tokio::spawn(async move {
            while let Ok((mut peer, _)) = listener.accept().await {
                if count.fetch_add(1, Ordering::SeqCst) >= answers {
                    continue;
                }
                let mut read = Vec::new();
                let body = loop {
                    peer.read_buf(&mut read).await.unwrap();
                    if let Some(end) = read.windows(4).position(|w| w == b"\r\n\r\n")
                        && read.ends_with(&[0, 0, 1, 0, 1])
                    {
                        break read.split_off(end + 4);
                    }
                };
                let bad = body.windows(3).any(|w| w == b"bad");
                let answer = answer(&body, if bad { [0; 4] } else { [93, 184, 216, 34] });
                let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", answer.len());
                peer.write_all(&[head.as_bytes(), &answer].concat()).await.unwrap();
            }
        });
        (Filter::at(url, reqwest::Client::builder()).unwrap(), asked)
    }

    #[test]
    fn only_an_answer_of_all_zeros_is_a_block() {
        let question = question("a.example").unwrap();
        assert_eq!(question[12..], *b"\x01a\x07example\0\0\x01\0\x01");
        assert_eq!(blocked(&answer(&question, [0; 4])), Some(true));
        assert_eq!(blocked(&answer(&question, [1, 2, 3, 4])), Some(false));
        let mut missing = question.clone();
        missing[3] = 3;
        assert_eq!(blocked(&missing), Some(false));
        missing[3] = 2;
        assert_eq!(blocked(&missing), None);
    }

    #[test]
    fn an_answer_cut_short_anywhere_is_not_read() {
        let whole = answer(&question("a.example").unwrap(), [0; 4]);
        for end in 0..whole.len() {
            assert_eq!(blocked(&whole[..end]), None, "{end}");
        }
    }

    #[test]
    fn a_name_dns_cannot_carry_is_no_question() {
        for host in ["", "a..b", ".", &"a".repeat(64), &["abc"; 70].join(".")] {
            assert_eq!(question(host), None, "{host}");
        }
    }

    #[tokio::test]
    async fn a_host_is_asked_about_once_and_an_unreachable_filter_opens_nothing_new() {
        let (filter, asked) = stand_in(2).await;
        assert_eq!(filter.blocks("bad.example").await, Ok(true));
        assert_eq!(filter.blocks("fine.example").await, Ok(false));
        assert_eq!((filter.blocks("BAD.example.").await, filter.blocks("fine.example").await), (Ok(true), Ok(false)));
        assert_eq!(asked.load(Ordering::SeqCst), 2);
        assert!(filter.blocks("new.example").await.is_err());
        // What it said long ago stands while it can't be reached.
        let long_ago = Instant::now().checked_sub(KEEP).unwrap();
        filter.said().values_mut().for_each(|(_, at)| *at = long_ago);
        assert_eq!(filter.blocks("bad.example").await, Ok(true));
    }
}
