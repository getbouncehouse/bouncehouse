//! What a computer says to the family server, and hears: its routes under
//! `/api/computer` (`server/worker/family-routes.ts`), as one function each.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64URL;
use bounce_history::Page;
use bounce_limits::{Extra, Kind, Night, Used};
use bounce_rules::Mode;
use bounce_store::{
    Ask, FamilyActivity, FamilyBedtime, FamilyBlock, FamilyLimit, FamilyLook, FamilyPerson, FamilyRules, Favorite, Membership, TimeAsk, UnsentBlocked, UnsentVisit,
};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::time::{Heard, timer_ms, zone_name};

/// Where families live.
const SERVER: &str = "https://bouncehou.se";
/// In a development build, another place to look for them.
const SERVER_VAR: &str = "BOUNCEHOUSE_SERVER";
const TIMEOUT: Duration = Duration::from_secs(15);

/// Why a request came to nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failure {
    /// No answer, or one that says to ask again: nothing is known to have happened.
    Offline(String),
    /// The server's answer is no: its code, if it has one, and words for a person.
    Refused { code: String, message: String },
    /// This computer itself failed, which asking again won't mend.
    Local(String),
}

impl Failure {
    pub fn is(&self, wanted: &str) -> bool {
        matches!(self, Failure::Refused { code, .. } if code == wanted)
    }

    /// For the person who asked.
    pub fn message(&self) -> String {
        match self {
            Failure::Offline(_) => "Can’t reach Bounce House. Check the internet, then try again.".into(),
            Failure::Refused { message, .. } => message.clone(),
            Failure::Local(_) => "Something went wrong on this computer. Try again.".into(),
        }
    }
}

type Answer<T> = Result<T, Failure>;

/// This computer's secret. The server keeps only its hash.
#[derive(Clone)]
pub struct Token(String);

impl Token {
    pub fn new() -> Token {
        Token(BASE64URL.encode([bounce_store::random_key(), bounce_store::random_key()].concat()))
    }

    pub fn parse(text: &str) -> Option<Token> {
        (BASE64URL.decode(text).ok()?.len() == 32).then(|| Token(text.into()))
    }

    pub fn text(&self) -> &str {
        &self.0
    }
}

pub fn encode(key: &[u8; 16]) -> String {
    BASE64URL.encode(key)
}

pub fn decode(text: &str) -> Option<[u8; 16]> {
    BASE64URL.decode(text).ok()?.try_into().ok()
}

/// A person, in the server's words.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WirePerson {
    id: i64,
    player_key: String,
    name: String,
    avatar: String,
    color: i64,
    is_child: bool,
    /// None for an adult.
    mode: Option<i64>,
    kid_safe: bool,
    card_code: Option<String>,
    last_changed_ms: i64,
}

fn people(wire: Vec<WirePerson>) -> Answer<Vec<FamilyPerson>> {
    let one = |p: WirePerson| {
        let card_code = match p.card_code {
            Some(code) => Some(decode(&code)?),
            None => None,
        };
        let mode = match p.mode {
            Some(number) => Some(Mode::from_number(number)?),
            None => None,
        };
        Some(FamilyPerson {
            id: p.id,
            player_key: decode(&p.player_key)?,
            is_child: p.is_child,
            mode,
            kid_safe: p.kid_safe,
            name: p.name,
            card_code,
            avatar: p.avatar,
            color: p.color,
            last_changed_ms: p.last_changed_ms,
        })
    };
    wire.into_iter().map(one).collect::<Option<_>>().ok_or_else(|| Failure::Offline("a person made no sense".into()))
}

/// Someone new to the family. Its key is made here, so asking again adds nobody twice.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewPerson {
    pub player_key: String,
    pub name: String,
    pub avatar: String,
    pub color: i64,
}

/// Someone the family has, as the adult made them while joining.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Changed {
    pub id: i64,
    pub name: String,
    pub avatar: String,
    pub color: i64,
}

/// An adult to invite by email.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Invitee {
    pub name: String,
    pub email: String,
    pub makes_admin: bool,
}

/// What an adult chose, kept until the server has answered: asking again
/// sends the same people with the same keys.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Choices {
    /// The adult, if they are new.
    pub you: Option<NewPerson>,
    pub children: Vec<NewPerson>,
    pub changed: Vec<Changed>,
    pub invitations: Vec<Invitee>,
    /// Everyone the adult was shown.
    pub known: Vec<i64>,
}

/// Who is in the family of the adult whose digits were right.
#[derive(Clone, Debug)]
pub struct Verified {
    /// The adult's number. None: they start a new family.
    pub you: Option<i64>,
    pub name: String,
    pub is_admin: bool,
    pub people: Vec<FamilyPerson>,
}

pub struct Finished {
    pub membership: Membership,
    pub you: i64,
    pub people: Vec<FamilyPerson>,
    /// The names of those whose invitations could not be sent.
    pub not_invited: Vec<String>,
    pub zones: Vec<(i64, String)>,
    pub heard: Heard,
}

/// What a sync brings back.
pub struct Synced {
    /// What this computer is called.
    pub name: String,
    pub people: Vec<FamilyPerson>,
    /// Whether the server keeps the family's history.
    pub keeps_history: bool,
    /// Every rule, if they are not the ones this computer has.
    pub rules: Option<FamilyRules>,
    /// What the family's other computers counted for each child, by the
    /// family's number, on the day it is at the server's time.
    pub counted: Vec<(i64, Used)>,
    pub zones: Vec<(i64, String)>,
    pub heard: Heard,
}

/// The family's rules, in the server's words.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireRules {
    version: i64,
    activities: Vec<WireActivity>,
    blocks: Vec<WireBlock>,
    favorites: Vec<WireFavorite>,
    asks: Vec<WireAsk>,
    time_asks: Vec<WireTimeAsk>,
    limits: Vec<WireLimit>,
    bedtimes: Vec<WireBedtime>,
    weekend: u8,
    extra: Vec<WireExtra>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireLimit {
    person_id: Option<i64>,
    kind: i64,
    activity_id: Option<i64>,
    school_ms: Option<i64>,
    weekend_ms: Option<i64>,
}

#[derive(Deserialize)]
struct WireNight {
    from: i64,
    until: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireBedtime {
    person_id: Option<i64>,
    school: Option<WireNight>,
    weekend: Option<WireNight>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireExtra {
    person_id: i64,
    given_ms: i64,
    until_ms: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireCounted {
    person_id: i64,
    day_ms: i64,
    candy_ms: i64,
    activities: Vec<WireCountedActivity>,
}

#[derive(Deserialize)]
struct WireCountedActivity {
    id: i64,
    ms: i64,
}

impl From<WireCounted> for (i64, Used) {
    fn from(wire: WireCounted) -> (i64, Used) {
        let activities = wire.activities.into_iter().map(|activity| (activity.id, activity.ms)).collect();
        (wire.person_id, Used { day_ms: wire.day_ms, candy_ms: wire.candy_ms, activities })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireFavorite {
    person_id: i64,
    site: String,
    url: String,
    title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireAsk {
    id: i64,
    person_id: i64,
    site: String,
    url: String,
    asked_ms: i64,
    is_allowed: Option<bool>,
    message: Option<String>,
    said_by: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireTimeAsk {
    person_id: i64,
    asked_ms: i64,
    is_allowed: Option<bool>,
    message: Option<String>,
    said_by: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireActivity {
    id: i64,
    name: String,
    start_url: String,
    places: Vec<String>,
    is_candy: bool,
    children: Option<Vec<i64>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireBlock {
    id: i64,
    person_id: Option<i64>,
    place: String,
    message: Option<String>,
    said_by: Option<String>,
}

impl From<WireRules> for FamilyRules {
    fn from(wire: WireRules) -> FamilyRules {
        let activity = |WireActivity { id, name, start_url, places, is_candy, children }| FamilyActivity { id, name, start_url, places, is_candy, children };
        let block = |WireBlock { id, person_id, place, message, said_by }| FamilyBlock { id, person: person_id, place, message, said_by };
        let favorite = |WireFavorite { person_id, site, url, title }| (person_id, Favorite { page: Page { site, url: Some(url) }, title });
        let ask = |WireAsk { id, person_id, site, url, asked_ms, is_allowed, message, said_by }| (person_id, Ask { id, page: Page { site, url: Some(url) }, asked_ms, is_allowed, message, said_by });
        let time_ask = |WireTimeAsk { person_id, asked_ms, is_allowed, message, said_by }| (person_id, TimeAsk { asked_ms, is_allowed, message, said_by });
        let limit = |WireLimit { person_id, kind, activity_id, school_ms, weekend_ms }| Some(FamilyLimit { person: person_id, kind: Kind::from_number(kind, activity_id)?, school_ms, weekend_ms });
        let night = |WireNight { from, until }| Night { from, until };
        let bedtime = |WireBedtime { person_id, school, weekend }| FamilyBedtime { person: person_id, school: school.map(night), weekend: weekend.map(night) };
        let extra = |WireExtra { person_id, given_ms, until_ms }| (person_id, Extra { given_ms, until_ms });
        FamilyRules {
            version: wire.version,
            activities: wire.activities.into_iter().map(activity).collect(),
            blocks: wire.blocks.into_iter().map(block).collect(),
            favorites: wire.favorites.into_iter().map(favorite).collect(),
            asks: wire.asks.into_iter().map(ask).collect(),
            time_asks: wire.time_asks.into_iter().map(time_ask).collect(),
            limits: wire.limits.into_iter().filter_map(limit).collect(),
            bedtimes: wire.bedtimes.into_iter().map(bedtime).collect(),
            weekend: wire.weekend,
            extra: wire.extra.into_iter().map(extra).collect(),
        }
    }
}

/// Where the family was from a moment on, in the server's words.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireZone {
    from_ms: i64,
    name: String,
}

/// The server's time in an answer, and the family's time zones.
fn time(answer: &Value, asked_ms: i64) -> Answer<(Vec<(i64, String)>, Heard)> {
    let zones = field::<Vec<WireZone>>(answer, "timeZones")?.into_iter().map(|zone| (zone.from_ms, zone.name)).collect();
    Ok((zones, Heard { server_ms: field(answer, "nowMs")?, asked_ms, answered_ms: timer_ms() }))
}

pub struct Server {
    origin: String,
    http: reqwest::Client,
}

/// The other place a development build was told to look.
fn elsewhere() -> Option<String> {
    std::env::var(SERVER_VAR).ok().filter(|_| cfg!(debug_assertions))
}

/// What is kept for the server in use, by a name that says which: a computer
/// in a family on a development server keeps nothing where the real one looks.
pub fn kept_as(name: &str) -> String {
    match elsewhere() {
        None => name.into(),
        Some(origin) => format!("{}-{name}", origin.replace(|c: char| !c.is_ascii_alphanumeric(), "-")),
    }
}

impl Server {
    pub fn new() -> Result<Server, String> {
        Server::at(elsewhere().unwrap_or_else(|| SERVER.into()))
    }

    pub fn at(origin: String) -> Result<Server, String> {
        // Whoever asks first installs it; the updater and kid safe use the same.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder().timeout(TIMEOUT).build().map_err(|e| e.to_string())?;
        Ok(Server { origin, http })
    }

    /// The page a QR code opens on a phone. A browser sends nobody what follows `#`.
    fn page(&self, kind: &str, code: &str) -> String {
        let page = format!("{}/{kind}#{code}", self.origin);
        // A phone can't open a server on this computer, but a browser here can.
        if elsewhere().is_some() {
            println!("The QR code opens {page}");
        }
        page
    }

    async fn ask(&self, method: Method, path: &str, token: &Token, body: Option<Value>) -> Answer<Value> {
        let offline = |e: reqwest::Error| Failure::Offline(e.without_url().to_string());
        let mut request = self.http.request(method, format!("{}/api/computer/{path}", self.origin)).bearer_auth(token.text());
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        let response = request.send().await.map_err(offline)?;
        let status = response.status();
        read(status, &response.bytes().await.map_err(offline)?)
    }

    /// Starts a pairing. The address its QR code holds.
    pub async fn start(&self, token: &Token, name: &str) -> Answer<String> {
        let answer = self.ask(Method::POST, "pairing", token, Some(json!({ "name": name }))).await?;
        Ok(self.page("join", &field::<String>(&answer, "code")?))
    }

    /// Whether a phone has scanned it.
    pub async fn claimed(&self, token: &Token) -> Answer<bool> {
        let answer = self.ask(Method::GET, "pairing", token, None).await?;
        Ok(field::<String>(&answer, "state")? != "waiting")
    }

    pub async fn cancel(&self, token: &Token) -> Answer<()> {
        self.ask(Method::DELETE, "pairing", token, None).await.map(drop)
    }

    pub async fn digits(&self, token: &Token, digits: &str) -> Answer<Verified> {
        let answer = self.ask(Method::POST, "pairing/digits", token, Some(json!({ "digits": digits }))).await?;
        Ok(Verified { you: field(&answer, "you")?, name: field(&answer, "name")?, is_admin: field(&answer, "isAdmin")?, people: people(field(&answer, "people")?)? })
    }

    pub async fn finish(&self, token: &Token, choices: &Choices) -> Answer<Finished> {
        let mut body = with_system(json!(choices));
        // For a family that starts here.
        body["timeZone"] = zone_name().into();
        let asked_ms = timer_ms();
        let answer = self.ask(Method::POST, "pairing/finish", token, Some(body)).await?;
        let (zones, heard) = time(&answer, asked_ms)?;
        Ok(Finished {
            zones,
            heard,
            membership: Membership { family: field(&answer, "familyId")?, device: field(&answer, "deviceId")? },
            you: field(&answer, "you")?,
            people: people(field(&answer, "people")?)?,
            not_invited: field(&answer, "notInvited")?,
        })
    }

    /// Sends each look, and takes this computer's name, everyone, the rules if
    /// they are not of `rules_version`, and the time.
    pub async fn sync(&self, token: &Token, family: i64, looks: &[FamilyLook], rules_version: i64) -> Answer<Synced> {
        let changed: Value = looks.iter().map(|l| json!({ "id": l.id, "avatar": l.avatar, "color": l.color, "lastChangedMs": l.last_changed_ms })).collect();
        let asked_ms = timer_ms();
        let answer = self.ask(Method::POST, "sync", token, Some(with_system(json!({ "familyId": family, "changed": changed, "rulesVersion": rules_version })))).await?;
        let (zones, heard) = time(&answer, asked_ms)?;
        Ok(Synced {
            name: field(&answer, "name")?,
            people: people(field(&answer, "people")?)?,
            keeps_history: field(&answer, "keepsHistory")?,
            rules: field::<Option<WireRules>>(&answer, "rules")?.map(Into::into),
            counted: field::<Vec<WireCounted>>(&answer, "counted")?.into_iter().map(Into::into).collect(),
            zones,
            heard,
        })
    }

    /// A child's visits from every computer, as the toolbar takes them.
    pub async fn read_visits(&self, token: &Token, family: i64, reading: &Reading) -> Answer<Value> {
        let mut body = json!({ "familyId": family, "personId": reading.person, "before": reading.before });
        if let Some((from, to)) = &reading.dates {
            (body["from"], body["to"]) = (from.as_str().into(), to.as_str().into());
        }
        self.ask(Method::POST, "history/read", token, Some(body)).await
    }

    /// Sends visits, as far as each has counted. Sending one again changes nothing.
    pub async fn send_visits(&self, token: &Token, family: i64, visits: &[UnsentVisit]) -> Answer<()> {
        let visits: Value = visits.iter().map(wire_visit).collect();
        self.ask(Method::POST, "history", token, Some(json!({ "familyId": family, "visits": visits }))).await.map(drop)
    }

    /// Sends the pages that were blocked. Sending one again changes nothing.
    pub async fn send_blocked(&self, token: &Token, family: i64, blocked: &[UnsentBlocked]) -> Answer<()> {
        let wire = |b: &UnsentBlocked| {
            json!({
                "id": b.id, "personId": b.person, "blockedMs": b.at_ms, "site": b.site, "url": b.url,
                "activityId": b.activity, "reason": b.reason, "blockId": b.block, "times": b.times,
            })
        };
        let blocked: Value = blocked.iter().map(wire).collect();
        self.ask(Method::POST, "blocked", token, Some(json!({ "familyId": family, "blocked": blocked }))).await.map(drop)
    }

    /// Asks the family's adults to open a page for a child.
    pub async fn ask_for_page(&self, token: &Token, family: i64, asked: &Asked) -> Answer<()> {
        let Asked { person, page, activity, blocks } = asked;
        let body = json!({ "familyId": family, "personId": person, "site": page.site, "url": page.url, "activityId": activity, "blockIds": blocks });
        self.ask(Method::POST, "asks", token, Some(body)).await.map(drop)
    }

    /// Asks the family's adults to give a child more time.
    pub async fn ask_for_time(&self, token: &Token, family: i64, person: i64) -> Answer<()> {
        self.ask(Method::POST, "time-asks", token, Some(json!({ "familyId": family, "personId": person }))).await.map(drop)
    }

    /// Stars a page for a child, or takes its star away.
    pub async fn star(&self, token: &Token, family: i64, person: i64, favorite: &Favorite, is_starred: bool) -> Answer<()> {
        let Favorite { page, title } = favorite;
        let body = json!({ "familyId": family, "personId": person, "site": page.site, "url": page.url, "title": title, "isStarred": is_starred });
        self.ask(Method::POST, "favorites", token, Some(body)).await.map(drop)
    }

    /// What a child was kept from on every computer, as the toolbar takes it.
    pub async fn read_blocked(&self, token: &Token, family: i64, person: i64, before: Option<&Value>) -> Answer<Value> {
        self.ask(Method::POST, "blocked/read", token, Some(json!({ "familyId": family, "personId": person, "before": before }))).await
    }

    /// Asks the family's admins to add someone: a child, or an adult by their address.
    pub async fn request(&self, token: &Token, family: i64, name: &str, email: Option<&str>) -> Answer<()> {
        self.ask(Method::POST, "requests", token, Some(json!({ "familyId": family, "name": name, "email": email }))).await.map(drop)
    }

    /// Asks for an adult's profile. Its code, and the address its QR code holds.
    pub async fn open(&self, token: &Token, family: i64, person: i64) -> Answer<(String, String)> {
        let answer = self.ask(Method::POST, "openings", token, Some(json!({ "familyId": family, "personId": person }))).await?;
        let code: String = field(&answer, "code")?;
        let page = self.page("open", &code);
        Ok((code, page))
    }

    /// Whose profile a phone has approved opening, said once. None: not yet.
    pub async fn opened(&self, token: &Token, family: i64, code: &str) -> Answer<Option<i64>> {
        let answer = self.ask(Method::POST, "openings/check", token, Some(json!({ "familyId": family, "code": code }))).await?;
        if field::<String>(&answer, "state")? == "open" { Ok(Some(field(&answer, "personId")?)) } else { Ok(None) }
    }
}

/// A page a child asks for.
pub struct Asked {
    /// The family's number for the child.
    pub person: i64,
    pub page: Page,
    /// The activity they were in, and every block that covers the page.
    pub activity: Option<i64>,
    pub blocks: Vec<i64>,
}

/// What to read of a child's history.
pub struct Reading {
    /// The family's number for the child.
    pub person: i64,
    /// Where the last answer ended.
    pub before: Option<Value>,
    /// The first and last dates to add up each site's time over, such as 2026-12-31.
    pub dates: Option<(String, String)>,
}

fn wire_visit(v: &UnsentVisit) -> Value {
    json!({
        "id": v.id, "personId": v.person, "startedMs": v.started_ms, "lastMs": v.last_ms, "activeMs": v.active_ms, "unsharedMs": v.unshared_ms,
        "activityId": v.activity, "candyMs": v.candy_ms, "activityMs": v.activity_ms, "site": v.site, "url": v.url, "title": v.title,
    })
}

/// `body`, saying what this computer runs.
fn with_system(mut body: Value) -> Value {
    body["os"] = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH).into();
    body["version"] = env!("CARGO_PKG_VERSION").into();
    body
}

fn field<T: serde::de::DeserializeOwned>(answer: &Value, name: &str) -> Answer<T> {
    serde_json::from_value(answer.get(name).cloned().unwrap_or(Value::Null)).map_err(|e| Failure::Offline(format!("{name}: {e}")))
}

/// An answer is only the server's own if it is its JSON: a hotel's sign-in
/// page, or a gateway's error, is as good as no answer.
fn read(status: StatusCode, body: &[u8]) -> Answer<Value> {
    let Ok(answer) = serde_json::from_slice::<Value>(body) else { return Err(Failure::Offline(format!("{status}, not JSON"))) };
    if status.is_success() {
        return Ok(answer);
    }
    match answer.get("message").and_then(Value::as_str) {
        Some(message) if status.is_client_error() => {
            let code = answer.get("code").and_then(Value::as_str).unwrap_or_default();
            Err(Failure::Refused { code: code.into(), message: message.into() })
        }
        _ => Err(Failure::Offline(status.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_no_is_only_the_servers_own() {
        let no = |status: u16, body: &str| read(StatusCode::from_u16(status).unwrap(), body.as_bytes()).unwrap_err();
        assert!(no(410, r#"{"message":"Gone.","code":"removed"}"#).is("removed"));
        assert_eq!(no(400, r#"{"message":"Check it."}"#).message(), "Check it.");
        // None of these may tell a computer to erase itself.
        for (status, body) in [(410, "<html>gone</html>"), (503, r#"{"message":"Later.","code":"removed"}"#), (410, r#"{"code":"removed"}"#), (200, "<html>Sign in to the hotel</html>")] {
            assert!(matches!(no(status, body), Failure::Offline(_)), "{status} {body}");
        }
    }

    #[test]
    fn a_token_is_32_bytes_the_server_can_read() {
        let token = Token::new();
        assert_eq!(token.text().len(), 43);
        assert_eq!(Token::parse(token.text()).unwrap().text(), token.text());
        assert_ne!(Token::new().text(), token.text());
        assert!(Token::parse("short").is_none());
    }

    #[test]
    fn a_person_with_a_key_that_is_not_one_is_no_answer() {
        let wire = |key: &str| serde_json::from_value::<WirePerson>(json!({
            "id": 2, "playerKey": key, "name": "Mia", "avatar": "🦄", "color": 1, "isChild": true, "mode": 2, "adultId": null, "kidSafe": true, "cardCode": null, "lastChangedMs": 5
        })).unwrap();
        assert_eq!(people(vec![wire(&encode(&[7; 16]))]).unwrap()[0].player_key, [7; 16]);
        assert!(people(vec![wire("AAAA")]).is_err());
    }
}
