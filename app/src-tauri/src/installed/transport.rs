//! Fixed native destination and the complete v1 service vocabulary.
use super::*;
use base64::Engine as _;
use reqwest::{ blocking::{ Body, Client }, header::{ self, HeaderValue }, redirect::Policy };
use std::io::{ Cursor, Read };
use serde::de::{ self, MapAccess, SeqAccess, Visitor };

const TIMEOUT: Duration = Duration::from_secs(8);
const LIVE_SHA256: &str = "523137b2bdbcbefec161d753ff14ca6f3a003a8f40720c1a7d6b68ed83eabdd9";
fn allowed(origin: &str) -> bool {
    if origin == "https://127.0.0.1:54443" { return true }
    let Some(host) = origin.strip_prefix("https://") else { return false };
    host.strip_suffix(".supabase.co").is_some_and(|id|id.len() == 20 && id.bytes().all(|c|c.is_ascii_lowercase()))
         && hash(host.as_bytes()) == LIVE_SHA256
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(super) enum Op<'a> {
    Start { verifier: &'a str },
    Collect { request: &'a str, secret: &'a str, #[serde(rename = "pub")] public: &'a str, claim: bool },
    Renew { device: &'a str, #[serde(rename = "pub")] public: &'a str, next: &'a str, proof: &'a str },
    Push { device: &'a str, source: &'a str, events: &'a [Value] },
    Pull { device: &'a str, after: &'a str },
    Disconnect { device: &'a str },
}
#[derive(Serialize)]
struct Wire<'a> { v: u8, #[serde(flatten)] op: &'a Op<'a> }

pub(super) trait Service {
    fn send(&mut self, op: &Op<'_>, access: Option<&str>) -> Result<(u16, Value)>;
    fn wait(&self, seconds: u64) { std::thread::sleep(Duration::from_secs(seconds)) }
}
pub(super) struct Http;
impl Http {
    fn request(op: &Op<'_>, access: Option<&str>) -> Result<reqwest::blocking::RequestBuilder> {
        let origin = option_env!("OMALANG_CONNECTION_ORIGIN").filter(|o|allowed(o)).ok_or_else(|| fail("forbidden"))?;
        let limit = if matches!(op, Op::Push { .. }) { MAX } else { 2048 };
        let bytes = Zeroizing::new(serde_json::to_vec(&Wire { v: 1, op }).map_err(|_|fail("bad-request"))?);
        if bytes.len()>limit { return Err(fail("too-large")) }
        let client = Client::builder().https_only(true).http1_only().no_proxy()
            .redirect(Policy::none()).referer(false).retry(reqwest::retry::never())
            .no_gzip().no_brotli().no_deflate().no_zstd().timeout(TIMEOUT)
            .build().map_err(|_|fail("retry"))?;
        let size = bytes.len() as u64;
        let mut req = client.post(format!("{origin}/functions/v1/installed-connection"))
            .header(header::CONTENT_TYPE, "application/json").timeout(TIMEOUT)
            .body(Body::sized(Cursor::new(bytes), size));
        match (op, access) {
            (Op::Disconnect { .. } | Op::Push { .. } | Op::Pull { .. }, Some(token)) => {
                let bearer = Zeroizing::new(format!("Bearer {token}"));
                let mut h = HeaderValue::from_bytes(bearer.as_bytes()).map_err(|_|fail("retry"))?;
                h.set_sensitive(true);
                req = req.header(header::AUTHORIZATION, h);
            }
            (Op::Start { .. } | Op::Collect { .. } | Op::Renew { .. }, None) => (),
            _ => return Err(fail("forbidden")),
        }
        Ok(req)
    }

    fn read_reply(op: &Op<'_>, response: reqwest::blocking::Response, started: Instant) -> Result<(u16, Value)> {
        // Gateway cookies have no bearing on the protocol. There is no jar,
        // and each request builds a fresh client with explicit headers only.
        let reply_limit = if matches!(op, Op::Pull { .. }) { MAX } else { 2048 };
        let status = response.status().as_u16();
        let h = response.headers();
        let single = |name: header::HeaderName| {
            let mut values = h.get_all(name).iter();
            let value = values.next()?.to_str().ok()?;
            values.next().is_none().then_some(value)
        };
        let ct = single(header::CONTENT_TYPE).unwrap_or_default().to_ascii_lowercase();
        if !matches!(ct.as_str(), "application/json"|"application/json;charset=utf-8"|"application/json; charset=utf-8")
             || !single(header::CACHE_CONTROL).is_some_and(|c|c.eq_ignore_ascii_case("no-store"))
             || h.contains_key(header::CONTENT_ENCODING)
             || response.content_length().is_some_and(|n|n>reply_limit as u64) { return Err(ambiguous()) }
        let mut raw = Zeroizing::new(Vec::with_capacity(reply_limit+1));
        response.take(reply_limit as u64+1).read_to_end(&mut raw).map_err(|_|ambiguous())?;
        if raw.len()>reply_limit || started.elapsed()>TIMEOUT { return Err(ambiguous()) }
        Ok((status, parse(&raw)?))
    }
}

impl Service for Http {
    fn send(&mut self, op: &Op<'_>, access: Option<&str>) -> Result<(u16, Value)> {
        let req = Self::request(op, access)?;
        let started = Instant::now();
        let response = req.send().map_err(|error| {
            // Only definite pre-connect failures can establish offline status.
            use std::error::Error;
            if error.is_connect() {
                let mut cause = error.source();
                while let Some(e) = cause {
                    if e.downcast_ref::<std::io::Error>().is_some_and(|io|matches!(io.raw_os_error(), Some(100|101))) {
                        return fail("offline")
                    }
                    cause = e.source();
                }
                return fail("retry")
            }
            ambiguous()
        })?;
        Self::read_reply(op, response, started)
    }
}

// serde_json::Value normally overwrites duplicate names. Visit every map,
// including event payloads, before accepting a service reply.
struct Unique(Value);
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Check;
        impl<'de> Visitor<'de> for Check {
            type Value = Unique;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("JSON") }
            fn visit_map<M: MapAccess<'de>>(self, mut m: M) -> std::result::Result<Unique, M::Error> {
                let mut map = serde_json::Map::new();
                while let Some(k) = m.next_key::<String>()? {
                    if map.contains_key(&k) { return Err(de::Error::custom("duplicate")) }
                    map.insert(k, m.next_value::<Unique>()?.0);
                }
                Ok(Unique(Value::Object(map)))
            }

            fn visit_seq<S: SeqAccess<'de>>(self, mut s: S) -> std::result::Result<Unique, S::Error> {
                let mut values = Vec::new();
                while let Some(v) = s.next_element::<Unique>()? { values.push(v.0) }
                Ok(Unique(Value::Array(values)))
            }

            fn visit_str<E>(self, s: &str) -> std::result::Result<Unique, E> { Ok(Unique(s.into())) }
            fn visit_bool<E>(self, b: bool) -> std::result::Result<Unique, E> { Ok(Unique(b.into())) }
            fn visit_unit<E>(self) -> std::result::Result<Unique, E> { Ok(Unique(Value::Null)) }
            fn visit_i64<E>(self, n: i64) -> std::result::Result<Unique, E> { Ok(Unique(n.into())) }
            fn visit_u64<E>(self, n: u64) -> std::result::Result<Unique, E> { Ok(Unique(n.into())) }
            fn visit_f64<E>(self, n: f64) -> std::result::Result<Unique, E> { Ok(Unique(n.into())) }
        }
        d.deserialize_any(Check)
    }
}

pub(super) fn parse(bytes: &[u8]) -> Result<Value> {
    let Unique(v) = serde_json::from_slice(bytes).map_err(|_|ambiguous())?;
    if !depth(&v, 24) { return Err(ambiguous()) }
    Ok(v)
}

fn error(status: u16, v: &Value, count: usize) -> Failure {
    let code = match (status, text(v, "error")) {
        (400, "bad-request") => "bad-request", (405, "method") => "method", (413, "too-large") => "too-large",
        (415, "media") => "media", (403, "forbidden") => "forbidden", (403, "unavailable") => "unavailable",
        (401, "access-ended") => "access-ended", (401, "proof-failed") => "proof-failed",
        (409, "used") => "used", (410, "expired") => "expired", (409, "update") => "update",
        (422, "unsupported") => "unsupported", (422, "invalid-event") => "invalid-event",
        (429, "wait") => "wait", (429, "budget") => "budget", (503, "paused") => "paused",
        _ => return ambiguous(),
    };
    let mut e = fail(code);
    match code {
        "unsupported"|"invalid-event" if exact(v, "v error index") && v["index"].as_u64().is_some_and(|i|i<count as u64) => e.extra = json!({ "index": v["index"] }),
        "budget" if exact(v, "v error serverNow resetAt") && millis(text(v, "serverNow")).is_some() && millis(text(v, "resetAt")).is_some() => e.extra = json!({ "serverNow": v["serverNow"], "resetAt": v["resetAt"] }),
        "unsupported"|"invalid-event"|"budget" => return ambiguous(),
        _ if !exact(v, "v error") => return ambiguous(),
        _ => (),
    }
    e
}

pub(super) fn hint(s: &str) -> bool {
    let Some((local, domain)) = s.split_once('@') else { return false };
    let Some((first, last)) = local.split_once('…') else { return false };
    let shortest_local = if first.is_empty() { 1 } else if last.is_empty() { 2 } else { 4 };
    shortest_local + 1 + domain.len() <= 254 && s.len() <= 259 && first.len() <= 1 && last.len() <= first.len()
         && first.bytes().chain(last.bytes()).all(|b|b.is_ascii_graphic() && b != b'@')
         && domain.len() <= 253 && domain.split('.').all(|l| (1..=63).contains(&l.len())
             && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b|b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
}

fn rows(v: &Value, after: &str) -> bool {
    let (Some(mut id), Some(end), Some(rows), Some(more)) = (cursor(after), cursor(text(v, "through")), v["rows"].as_array(), v["more"].as_bool()) else { return false };
    if rows.len()>100 || end<id || more && end == id || rows.len() == 100 && !more { return false }
    for r in rows {
        let Some(next) = cursor(text(r, "id")) else { return false };
        let p = &r["payload"];
        if !exact(r, "id user_id instance device_id event_ulid payload") || next <= id || next>end
             || r["instance"] != "omalang" || r["user_id"] != v["account"] || !source(text(r, "device_id"))
             || r["device_id"] != p["device"] || r["event_ulid"] != p["id"] || !envelope(p)
             || prohibited(p) { return false }
        id = next;
    }
    true
}

pub(super) fn validate(op: &Op<'_>, status: u16, v: Value) -> Result<Value> {
    if v["v"].as_u64() != Some(1) { return Err(ambiguous()) }
    if !matches!(status, 200|202) {
        return Err(error(status, &v, match op { Op::Push { events, .. } => events.len(), _ => 0 }))
    }
    let name = match op { Op::Start { .. } => "start", Op::Collect { .. } => "collect", Op::Renew { .. } => "renew", Op::Push { .. } => "push", Op::Pull { .. } => "pull", Op::Disconnect { .. } => "disconnect" };
    if v["op"] != name { return Err(ambiguous()) }
    let owner = |device: &str| v["device"] == device && uuid(text(&v, "account")) && millis(text(&v, "last")).is_some();
    let ok = match (op, status) {
        (Op::Start { .. }, 200) => exact(&v, "v op request code serverNow expires") && uuid(text(&v, "request"))
             && text(&v, "code").len() == 8 && text(&v, "code").bytes().all(|b|ALPHABET.contains(&b)),
        (Op::Collect { .. }, 202) => exact(&v, "v op step serverNow expires") && matches!(text(&v, "step"), "approval"|"collection"),
        (Op::Collect { request: device, claim: true, .. } | Op::Renew { device, .. }, 200) => {
            exact(&v, "v op account device accountHint last until access") && owner(device)
             && (v["accountHint"].is_null() || hint(text(&v, "accountHint")))
             && millis(text(&v, "until")).zip(millis(text(&v, "last"))).is_some_and(|(u, l)|u-l == 900000)
             && B64.decode(text(&v, "access")).is_ok_and(|b|Zeroizing::new(b).len() == 32)
        }
        (Op::Push { device, events, .. }, 200) => exact(&v, "v op account device last inserted") && owner(device)
             && v["inserted"].as_u64().is_some_and(|i|i <= events.len() as u64),
        (Op::Pull { device, after }, 200) => exact(&v, "v op account device last rows through more") && owner(device) && rows(&v, after),
        (Op::Disconnect { .. }, 200) => exact(&v, "v op ended") && v["ended"] == true,
        _ => false,
    };
    if !ok { return Err(ambiguous()) }
    Ok(v)
}

#[test]
fn gateway_cookie_is_ignored_and_not_returned() {
    // Exercise the real header and body checks with an in-memory response.
    // Build the next request without executing it.
    let response = tauri::http::Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::SET_COOKIE, "gateway=fixture; Path=/; Secure; HttpOnly")
        .body(r#"{"v":1,"op":"disconnect","ended":true}"#)
        .unwrap();
    let op = Op::Disconnect { device: "20000000-0000-4000-8000-000000000002" };
    let (status, body) = Http::read_reply(&op, response.into(), Instant::now()).ok().unwrap();
    assert!(validate(&op, status, body).is_ok());
    let verifier = hash(&[1; 32]);
    let next = Http::request(&Op::Start { verifier: &verifier }, None).ok().unwrap().build().unwrap();
    assert!(!next.headers().contains_key(header::COOKIE));
}
