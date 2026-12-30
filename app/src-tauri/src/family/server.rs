//! What a computer says to the family server, and hears: its routes under
//! `/api/computer` (`server/worker/family-routes.ts`), as one function each.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64URL;
use bounce_store::{FamilyLook, FamilyProfile, Membership};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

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

/// A profile, in the server's words.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireProfile {
    id: i64,
    player_key: String,
    name: String,
    avatar: String,
    color: i64,
    is_child: bool,
    adult_id: Option<i64>,
    kid_safe: bool,
    card_code: Option<String>,
    last_changed_ms: i64,
}

fn profiles(wire: Vec<WireProfile>) -> Answer<Vec<FamilyProfile>> {
    let one = |p: WireProfile| {
        let card_code = match p.card_code {
            Some(code) => Some(decode(&code)?),
            None => None,
        };
        Some(FamilyProfile {
            id: p.id,
            player_key: decode(&p.player_key)?,
            is_child: p.is_child,
            adult_id: p.adult_id,
            kid_safe: p.kid_safe,
            name: p.name,
            card_code,
            avatar: p.avatar,
            color: p.color,
            last_changed_ms: p.last_changed_ms,
        })
    };
    wire.into_iter().map(one).collect::<Option<_>>().ok_or_else(|| Failure::Offline("a profile made no sense".into()))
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
    /// The adult's own profile, if they are new.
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
    /// The adult's own profile. None: they start a new family.
    pub you: Option<i64>,
    pub name: String,
    pub is_admin: bool,
    pub profiles: Vec<FamilyProfile>,
}

pub struct Finished {
    pub membership: Membership,
    pub you: i64,
    pub profiles: Vec<FamilyProfile>,
    /// The names of those whose invitations could not be sent.
    pub not_invited: Vec<String>,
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
        Ok(Verified { you: field(&answer, "you")?, name: field(&answer, "name")?, is_admin: field(&answer, "isAdmin")?, profiles: profiles(field(&answer, "profiles")?)? })
    }

    pub async fn finish(&self, token: &Token, choices: &Choices) -> Answer<Finished> {
        let mut body = system();
        body["you"] = json!(choices.you);
        body["children"] = json!(choices.children);
        body["changed"] = json!(choices.changed);
        body["invitations"] = json!(choices.invitations);
        body["known"] = json!(choices.known);
        let answer = self.ask(Method::POST, "pairing/finish", token, Some(body)).await?;
        Ok(Finished {
            membership: Membership { family: field(&answer, "familyId")?, device: field(&answer, "deviceId")? },
            you: field(&answer, "you")?,
            profiles: profiles(field(&answer, "profiles")?)?,
            not_invited: field(&answer, "notInvited")?,
        })
    }

    /// Sends each look, and takes this computer's name and every profile.
    pub async fn sync(&self, token: &Token, family: i64, looks: &[FamilyLook]) -> Answer<(String, Vec<FamilyProfile>)> {
        let mut body = system();
        body["familyId"] = json!(family);
        body["changed"] = looks.iter().map(|l| json!({ "id": l.id, "avatar": l.avatar, "color": l.color, "lastChangedMs": l.last_changed_ms })).collect();
        let answer = self.ask(Method::POST, "sync", token, Some(body)).await?;
        Ok((field(&answer, "name")?, profiles(field(&answer, "profiles")?)?))
    }

    /// Asks the family's admins for a profile: a child's, or an adult's by their address.
    pub async fn request(&self, token: &Token, family: i64, name: &str, email: Option<&str>) -> Answer<()> {
        self.ask(Method::POST, "requests", token, Some(json!({ "familyId": family, "name": name, "email": email }))).await.map(drop)
    }

    /// Asks for an adult's profile. Its code, and the address its QR code holds.
    pub async fn open(&self, token: &Token, family: i64, profile: i64) -> Answer<(String, String)> {
        let answer = self.ask(Method::POST, "openings", token, Some(json!({ "familyId": family, "profileId": profile }))).await?;
        let code: String = field(&answer, "code")?;
        let page = self.page("open", &code);
        Ok((code, page))
    }

    /// The profile a phone has approved opening, said once. None: not yet.
    pub async fn opened(&self, token: &Token, family: i64, code: &str) -> Answer<Option<i64>> {
        let answer = self.ask(Method::POST, "openings/check", token, Some(json!({ "familyId": family, "code": code }))).await?;
        if field::<String>(&answer, "state")? == "open" { Ok(Some(field(&answer, "profileId")?)) } else { Ok(None) }
    }
}

fn system() -> Value {
    json!({ "os": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH), "version": env!("CARGO_PKG_VERSION") })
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
    fn a_profile_with_a_key_that_is_not_one_is_no_answer() {
        let wire = |key: &str| serde_json::from_value::<WireProfile>(json!({
            "id": 2, "playerKey": key, "name": "Mia", "avatar": "🦄", "color": 1, "isChild": true, "adultId": null, "kidSafe": true, "cardCode": null, "lastChangedMs": 5
        })).unwrap();
        assert_eq!(profiles(vec![wire(&encode(&[7; 16]))]).unwrap()[0].player_key, [7; 16]);
        assert!(profiles(vec![wire("AAAA")]).is_err());
    }
}
