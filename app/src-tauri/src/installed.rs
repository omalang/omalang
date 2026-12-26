//! Linux-only learning connection. The worker owns all authority. IPC can
//! enqueue one of nine actions and fence an outstanding call synchronously.
mod profile_lock;
mod store;
mod transport;
use base64::prelude::{ Engine as _, BASE64_URL_SAFE_NO_PAD as B64 };
use gtk::{gdk::WindowState, glib, prelude::WidgetExt};
use ring::{ digest, rand::{ SecureRandom, SystemRandom } };
use serde::{ Deserialize, Serialize };
use serde_json::{ json, Value };
use std::{ sync::{ Arc, Mutex, mpsc }, time::{ Duration, Instant } };
use store::{ Keys, Meta, Mode, Vault, public };
use tauri::{ Manager, Url, ipc::{ Invoke, InvokeBody, InvokeResolver } };
use transport::{ Http, Op, Service };
use zeroize::Zeroizing;

const MAX: usize = 1048576;
const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
pub(super) const MARKER: &str = r#"
if (window.top === window && location.protocol === "polku:" && location.host === "localhost" &&
    !location.port && !new URL(location.href).username && !new URL(location.href).password) {
    Object.defineProperty(window, "__OMALANG_INSTALLED_V1__", {value:true,writable:false,configurable:false,enumerable:false});
}"#;
pub(super) fn local(url: &Url) -> bool {
    crate::own_origin(url) && url.username().is_empty() && url.password().is_none() && url.port().is_none()
}

pub(super) fn policy_ok(policy: &str) -> bool {
    ["frame-src 'none'", "frame-ancestors 'none'", "connect-src 'self' ipc:"].iter().all(|expected| {
        let mut found = policy.split(';').map(str::trim).filter(|s|s.split_whitespace().next() == expected.split_whitespace().next());
        found.next() == Some(*expected) && found.next().is_none()
    })
}

fn authorized(id: &str, window: &str, webview: &str, url: &Url, acl: bool) -> bool {
    id == "com.omalang.app" && window == "main" && webview == "main" && local(url) && acl
}

struct Failure { code: &'static str, extra: Value, uncertain: bool }
type Result<T> = std::result::Result<T, Failure>;
fn fail(code: &'static str) -> Failure { Failure { code, extra: json!({}), uncertain: false } }
fn ambiguous() -> Failure { Failure { uncertain: true, ..fail("retry") } }
impl Failure {
    fn reply(mut self) -> Value {
        self.extra["ok"] = json!(false);
        self.extra["error"] = json!(self.code);
        self.extra
    }
}

fn response(r: Result<Value>) -> Value {
    match r {
        Err(e) => e.reply(),
        Ok(value) => {
            let v = json!({ "ok": true, "value": value });
            if fits(&v, MAX) && depth(&v, 24) { v } else { fail("too-large").reply() }
        }
    }
}

fn hash(bytes: &[u8]) -> String {
    digest::digest(&digest::SHA256, bytes).as_ref().iter().map(|b|format!("{b:02x}")).collect()
}

fn generation() -> String {
    let mut b = [0u8; 16];
    SystemRandom::new().fill(&mut b).expect("system random unavailable");
    b[6] = (b[6]&15)|64;
    b[8] = (b[8]&63)|128;
    let s = format!("{:032x}", u128::from_be_bytes(b));
    format!("{}-{}-{}-{}-{}", &s[..8], &s[8..12], &s[12..16], &s[16..20], &s[20..])
}

fn uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i, b)|if matches!(i, 8|13|18|23) { b == b'-' } else { lower_hex(b) })
}

fn lower_hex(b: u8) -> bool { b.is_ascii_digit() || matches!(b, b'a'..=b'f') }
fn cursor(s: &str) -> Option<u64> {
    let n = s.parse::<u64>().ok()?;
    (n <= i64::MAX as u64 && n.to_string() == s).then_some(n)
}

fn millis(s: &str) -> Option<i64> {
    if s.len() != 24 || !s.is_ascii() || !s.bytes().zip(b"0000-00-00T00:00:00.000Z").all(|(a, &b)|if b == b'0' { a.is_ascii_digit() } else { a == b }) { return None }
    let n = |range: std::ops::Range<usize>|s[range].parse::<i64>().ok();
    let (year, month, day, h, m, sec) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    let leap = year%4 == 0 && (year%100 != 0 || year%400 == 0);
    let months = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let index = month.checked_sub(1)? as usize;
    if year<1 || day<1 || day>*months.get(index)? || h>23 || m>59 || sec>59 { return None }
    let y = year-1;
    let days = 365*y+y/4-y/100+y/400+months[..index].iter().sum::<i64>()+day-1-719162;
    Some(((days*24+h)*3600+m*60+sec)*1000+n(20..23)?)
}

fn depth(v: &Value, left: u8) -> bool {
    match v {
        Value::Array(a) => left>0 && a.iter().all(|x|depth(x, left-1)),
        Value::Object(o) => left>0 && o.values().all(|x|depth(x, left-1)),
        _ => true,
    }
}

fn fits<T: Serialize+?Sized>(v: &T, max: usize) -> bool { serde_json::to_vec(v).is_ok_and(|b|b.len() <= max) }
fn text<'a>(v: &'a Value, k: &str) -> &'a str { v[k].as_str().unwrap_or_default() }
fn allowed_fields(v: &Value, names: &str) -> bool {
    v.as_object().is_some_and(|o|o.keys().all(|k|names.split_ascii_whitespace().any(|n|k == n)))
}

fn exact(v: &Value, names: &str) -> bool {
    allowed_fields(v, names) && v.as_object().is_some_and(|o|o.len() == names.split_ascii_whitespace().count())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Status {},
    Start { generation: String },
    Poll { generation: String, claim: bool },
    Cancel { generation: String },
    Resume { generation: String, account: String, device: String },
    Push { generation: String, account: String, device: String, source: String, events: Vec<Value> },
    Pull { generation: String, account: String, device: String, after: String },
    SignOut { generation: String },
    Exclusive { generation: String },
}
impl Request {
    fn generation(&self) -> Option<&str> {
        match self {
            Self::Status {} => None,
            Self::Start { generation } | Self::Cancel { generation } | Self::SignOut { generation } | Self::Exclusive { generation }
            |Self::Poll { generation, .. } | Self::Resume { generation, .. } | Self::Push { generation, .. } | Self::Pull { generation, .. } => Some(generation),
        }
    }

    fn bound(&self) -> Option<(&str, &str)> {
        match self {
            Self::Resume { account, device, .. } | Self::Push { account, device, .. } | Self::Pull { account, device, .. } => Some((account, device)),
            _ => None,
        }
    }

    fn fence(&self) -> bool { matches!(self, Self::SignOut { .. } | Self::Cancel { .. }) }
}

fn decode(body: &Value) -> Result<Request> {
    if !depth(body, 25) || !exact(body, "request") { return Err(fail("bad-request")) }
    if !fits(body, MAX) { return Err(fail("too-large")) }
    let mut v = body["request"].clone();
    if v["v"].as_u64() != Some(1) { return Err(fail("bad-request")) }
    v.as_object_mut().ok_or_else(|| fail("bad-request"))?.remove("v");
    let r: Request = serde_json::from_value(v).map_err(|_|fail("bad-request"))?;
    if r.generation().is_some_and(|g|!uuid(g)) || r.bound().is_some_and(|(a, d)|!uuid(a) || !uuid(d)) {
        return Err(fail("bad-request"))
    }
    Ok(r)
}

// No payload or keys in this shared admission state. Only the worker publishes
// new generations. An accepted fence invalidates earlier queued work too.
#[derive(Default)]
struct Gate {
    generation: String,
    pending: bool,
    barred: bool,
    queued: usize,
    background: bool,
    visibility_epoch: u64,
}
impl Gate {
    fn window_state(&mut self, visible: bool, state: WindowState) {
        // A visible, unfocused window can still display the comparison code.
        let hidden = !visible || state.intersects(WindowState::ICONIFIED | WindowState::WITHDRAWN);
        if hidden && !self.background {
            self.visibility_epoch += 1;
        }
        self.background = hidden;
    }

    fn admit(&mut self, req: &Request) -> Result<()> {
        if self.barred || req.generation().is_some_and(|g|g != self.generation) { return Err(fail("changed")) }
        if matches!(req, Request::Cancel { .. }) && !self.pending { return Err(fail("forbidden")) }
        // The last channel position is reserved for immediate denial.
        if !req.fence() && self.queued >= 15 { return Err(fail("busy")) }
        self.barred = req.fence();
        Ok(())
    }
}
type Job = (Request, InvokeResolver<tauri::Wry>);
pub(super) struct Bridge {
    tx: mpsc::SyncSender<Job>, gate: Arc<Mutex<Gate>>, _profile: Arc<profile_lock::Profile>,
}
impl Bridge {
    pub fn watch_visibility(&self, window: &gtk::ApplicationWindow) {
        // Observe GTK directly. A hide/restore between IPC calls must still
        // invalidate an approved probe, even without another focus change.
        let gate = self.gate.clone();
        let refresh = move |w: &gtk::ApplicationWindow| {
            let state = w.window().map(|native| native.state()).unwrap_or(WindowState::WITHDRAWN);
            gate.lock().unwrap().window_state(w.is_visible(), state);
        };
        refresh(window);
        window.connect_visible_notify(refresh);
        let gate = self.gate.clone();
        window.connect_window_state_event(move |w, event| {
            gate.lock().unwrap().window_state(w.is_visible(), event.new_window_state());
            glib::Propagation::Proceed
        });
    }

    pub fn open(root: std::path::PathBuf) -> std::result::Result<Self, &'static str> {
        let profile = Arc::new(profile_lock::Profile::open(&root)?);
        let gate = Arc::new(Mutex::new(Gate::default()));
        let (tx, rx) = mpsc::sync_channel::<Job>(16);
        let bridge = Self { tx, gate: gate.clone(), _profile: profile.clone() };
        std::thread::Builder::new().name("learning-connection".into()).spawn(move || {
            let fence = gate.clone();
            let vault = store::Store::new(profile, move || fence.lock().unwrap().barred);
            let mut worker = Worker::new(vault, Http, gate);
            for (request, reply) in rx {
                worker.gate.lock().unwrap().queued -= 1;
                let value = worker.run(&request);
                reply.resolve(value);
            }
        }).map_err(|_|"storage")?;
        Ok(bridge)
    }
}

pub(super) fn invoke(call: Invoke<tauri::Wry>) -> bool {
    use tauri::utils::acl::ExecutionContext;
    if call.message.command() != "installed_call" { return false }
    let web = call.message.webview();
    let acl = call.acl.as_ref().is_some_and(|a|a.len() == 1 && a[0].context == ExecutionContext::Local);
    let enqueue = || -> Result<()> {
        if !web.url().is_ok_and(|url|authorized(&web.app_handle().config().identifier, web.window().label(), web.label(), &url, acl)) {
            return Err(fail("forbidden"))
        }
        let InvokeBody::Json(body) = call.message.payload() else { return Err(fail("bad-request")) };
        let req = decode(body)?;
        let bridge = web.try_state::<Bridge>().ok_or_else(|| fail("forbidden"))?;
        let mut gate = bridge.gate.lock().map_err(|_|fail("storage"))?;
        gate.admit(&req)?;
        if bridge.tx.try_send((req, call.resolver.clone())).is_err() {
            gate.barred = false;
            return Err(fail("busy"))
        }
        gate.queued += 1;
        Ok(())
    };
    if let Err(e) = enqueue() { call.resolver.resolve(e.reply()) }
    true
}

struct Pending {
    request: String, secret: Zeroizing<String>, public: String, code: String,
    step: &'static str, expires: String, deadline: Instant, confirmed: Option<u64>,
}
impl Pending {
    fn update(&mut self, v: &Value, sent: Instant) -> Result<()> {
        let step = if v["step"] == "collection" { "collection" } else { "approval" };
        let left = millis(text(v, "expires")).zip(millis(text(v, "serverNow")))
            .map(|(e, n)|e-n).ok_or_else(ambiguous)?;
        if left <= 0 || left>if step == "collection" { 600000 } else { 1800000 }
             || (!self.expires.is_empty() && ((step == self.step && v["expires"] != self.expires)
                 || (self.step == "collection" && step != "collection"))) { return Err(ambiguous()) }
        self.expires = text(v, "expires").into();
        self.step = step;
        self.deadline = sent+Duration::from_millis(left as u64);
        Ok(())
    }
}
struct Access { bearer: Zeroizing<String>, sent: Instant }
struct Worker<V, S> {
    keys: Keys<V>, service: S, gate: Arc<Mutex<Gate>>,
    meta: Meta, generation: String, phase: &'static str, notice: Option<&'static str>,
    pending: Option<Pending>, access: Option<Access>, hint: Option<String>,
    denial: Option<Meta>,
    initial_locked: bool,
}

impl<V: Vault, S: Service> Worker<V, S> {
    fn new(vault: V, service: S, gate: Arc<Mutex<Gate>>) -> Self {
        let mut w = Self { keys: Keys { vault, memory: None }, service, gate, meta: Meta::erased(),
            generation: generation(), phase: "locked", notice: None, pending: None, access: None, hint: None, denial: None, initial_locked: false };
        w.boot(Duration::from_secs(3));
        w.initial_locked = w.phase == "locked";
        w.publish();
        w
    }

    fn publish(&self) {
        let mut g = self.gate.lock().unwrap();
        g.generation.clone_from(&self.generation);
        g.pending = self.phase == "pending";
    }

    fn boot(&mut self, budget: Duration) {
        let deadline = self.keys.vault.now() + budget;
        self.notice = Some("locked");
        if let Some(m) = self.denial.clone() {
            if self.keys.vault.commit(&m).is_err() { self.notice = Some("storage"); return }
            self.denial = None;
        }
        let Ok(m) = self.keys.vault.load() else { self.notice = Some("storage"); return };
        self.meta = m;
        if !self.keys.vault.held() {
            if self.meta.mode != Mode::Erased { return }
            self.keys.memory = Some([None, None]);
        }
        self.keys.vault.clean_temps();
        match self.meta.mode {
            Mode::Erased|Mode::Disconnected => {
                self.phase = if self.meta.mode == Mode::Erased { "guest" } else { "disconnected" };
                self.notice = (self.meta.mode == Mode::Disconnected).then_some("proof-failed");
                self.cleanup();
            }
            Mode::Ready|Mode::Rotating => {
                let slot = self.meta.slot;
                for i in [slot, 1-slot] {
                    if i != slot && self.meta.mode == Mode::Ready { break }
                    let slot_deadline = deadline.min(self.keys.vault.now() + Duration::from_secs(5));
                    let result = self.keys.get_by(i, Some(slot_deadline));
                    if self.check().is_err() || self.keys.vault.now() >= deadline { return }
                    if let Err(e) = result {
                        if e.code == "proof-failed" { let _ = self.disconnect("proof-failed"); }
                        return
                    }
                }
                if self.meta.mode == Mode::Ready { self.keys.remove(1-slot); }
                self.notice = None;
                self.phase = "offline";
            }
        }
        self.generation = generation();
    }

    fn cleanup(&mut self) { self.keys.remove(0); self.keys.remove(1); }
    fn snapshot(&self) -> Value {
        let p = self.pending.as_ref();
        let show = self.phase != "locked";
        json!({ "phase": self.phase, "account": show.then_some(&self.meta.account), "device": show.then_some(&self.meta.device),
            "last": show.then_some(&self.meta.last), "generation": self.generation, "accountHint": self.hint,
            "store": if self.keys.memory.is_some() { "memory" } else { "system" },
            "step": p.map(|p|p.step), "code": p.filter(|p|p.step == "approval").map(|p|&p.code),
            "expires": p.map(|p|&p.expires), "remainingMs": p.map(|p|p.deadline.saturating_duration_since(Instant::now()).as_millis() as u32),
            "notice": self.notice.or_else(|| (self.keys.memory.is_some() && self.phase == "connected").then_some("memory")) })
    }

    fn check(&self) -> Result<()> {
        if self.gate.lock().unwrap().barred { Err(fail("changed")) } else { Ok(()) }
    }

    fn call(&mut self, op: Op<'_>) -> Result<Value> {
        self.check()?;
        let result = self.service.send(&op, None);
        self.check()?;
        let (status, v) = result?;
        transport::validate(&op, status, v)
    }

    fn run(&mut self, req: &Request) -> Value {
        let result = self.execute(req);
        let error = result.as_ref().err().map(|e|e.code);
        // Finish potentially large serialization before the final fence check.
        let reply = response(result);
        let gate = self.gate.clone();
        let mut g = gate.lock().unwrap();
        if g.barred && !req.fence() { return fail("changed").reply() }
        if let Some(code) = error {
            if !matches!(code, "changed"|"forbidden"|"bad-request") && self.notice != Some("remote") {
                self.notice = Some(code);
            }
        }
        g.generation.clone_from(&self.generation);
        g.pending = self.phase == "pending";
        g.barred = false;
        drop(g);
        reply
    }

    fn execute(&mut self, req: &Request) -> Result<Value> {
        use Request::*;
        if !req.fence() { self.check()? }
        if matches!(req, Cancel { .. }) && self.phase != "pending" && !self.gate.lock().unwrap().barred {
            return Err(fail("forbidden"))
        }
        if req.generation().is_some_and(|g|g != self.generation && !(req.fence() && self.gate.lock().unwrap().barred)) {
            return Err(fail("changed"))
        }
        if let Some((a, d)) = req.bound() {
            if !matches!(self.phase, "offline"|"connected") { return Err(fail("forbidden")) }
            if self.meta.account.as_deref() != Some(a) || self.meta.device.as_deref() != Some(d) { return Err(fail("changed")) }
        }
        match req {
            Status {} => {
                // Deliver startup's settled answer once. Only a subsequent
                // status (Try again) gets ten seconds shared by both slots.
                if !std::mem::take(&mut self.initial_locked) && self.phase == "locked" {
                    self.boot(Duration::from_secs(10));
                }
            }
            Exclusive { .. } => return Ok(json!({ "held": self.keys.vault.held() })),
            Start { .. } if self.phase == "guest" => {
                if let Err(e) = self.start() {
                    self.notice = Some(e.code);
                    return Err(e)
                }
            }
            Poll { claim, .. } if self.phase == "pending" => self.poll(*claim)?,
            Cancel { .. } => self.forget(false)?,
            SignOut { .. } => self.forget(true)?,
            Resume { .. } => {
                self.ensure()?;
                self.phase = "connected";
                self.notice = None;
            }
            Push { source: s, events, device, .. } => {
                batch(s, events)?;
                return self.data(Op::Push { source: s, events, device })
            }
            Pull { after, device, .. } => {
                if cursor(after).is_none() { return Err(fail("bad-request")) }
                return self.data(Op::Pull { after, device })
            }
            _ => return Err(fail("forbidden")),
        }
        Ok(self.snapshot())
    }

    fn start(&mut self) -> Result<()> {
        // Guest already means absent or erased. No persistent write is
        // needed to start a memory-only connection.
        self.generation = generation();
        self.notice = None;
        let mut bytes = Zeroizing::new([0u8; 32]);
        SystemRandom::new().fill(&mut bytes[..]).map_err(|_|fail("storage"))?;
        let sent = Instant::now();
        let reply = self.call(Op::Start { verifier: &hash(&bytes[..]) })?;
        if !self.keys.vault.held() {
            self.keys.memory = Some([None, None]);
        }
        let key = match self.keys.create(0) {
            Ok(k) => k,
            Err(e) if e.code == "changed" => return Err(e),
            Err(_) if self.keys.memory.is_none() => {
                self.check()?;
                self.keys.remove(0);
                self.keys.vault.clean_temps();
                self.keys.memory = Some([None, None]);
                self.keys.create(0)?
            }
            Err(e) => return Err(e),
        };
        self.check()?;
        if let Err(e) = self.keys.commit(&Meta::erased()) {
            self.keys.remove(0);
            return Err(e)
        }
        let mut p = Pending { request: text(&reply, "request").into(), secret: Zeroizing::new(B64.encode(&bytes[..])),
            public: key, code: text(&reply, "code").into(), step: "approval", expires: String::new(), deadline: sent, confirmed: None };
        if let Err(e) = p.update(&reply, sent) {
            self.keys.remove(0);
            return Err(e)
        }
        self.pending = Some(p);
        self.phase = "pending";
        Ok(())
    }

    fn poll(&mut self, claim: bool) -> Result<()> {
        let mut p = self.pending.take().ok_or_else(|| fail("forbidden"))?;
        let epoch = {
            let g = self.gate.lock().unwrap();
            if g.background || claim && p.confirmed != Some(g.visibility_epoch) {
                p.confirmed = None;
                self.pending = Some(p);
                return Err(fail("forbidden"))
            }
            g.visibility_epoch
        };
        p.confirmed = None;
        if claim {
            // A key can disappear between the probe and the consuming call.
            match self.keys.get(0) {
                Ok(key) if public(&key) == p.public => (),
                Err(e) if e.code == "changed" => return Err(e),
                Err(e) if e.code == "locked" => {
                    self.pending = Some(p);
                    return Err(fail("retry"))
                }
                _ => {
                    self.forget(false)?;
                    return Err(fail("proof-failed"))
                }
            }
            // Reading the key may block through a hide and restore.
            let g = self.gate.lock().unwrap();
            if g.background || g.visibility_epoch != epoch {
                self.pending = Some(p);
                return Err(fail("forbidden"))
            }
        }
        let sent = Instant::now();
        let result = self.call(Op::Collect { request: &p.request, secret: &p.secret, public: &p.public, claim });
        match result {
            Ok(v) if v.get("step").is_some() => {
                let updated = p.update(&v, sent);
                p.confirmed = (updated.is_ok() && !claim && p.step == "collection").then_some(epoch);
                self.pending = Some(p);
                updated?;
                self.notice = None;
                Ok(())
            }
            Ok(v) => {
                let result = self.lease(v, sent, true);
                if result.is_err() && self.check().is_ok() { self.forget(false)?; }
                result
            }
            Err(e) if e.code == "changed" => Err(e),
            Err(e) if matches!(e.code, "paused"|"offline") || e.code == "retry" && (!claim || !e.uncertain) => {
                self.pending = Some(p);
                Err(e)
            }
            Err(e) => { self.forget(false)?; self.notice = Some(e.code); Err(e) }
        }
    }

    fn lease(&mut self, mut v: Value, sent: Instant, first: bool) -> Result<()> {
        if !first && self.meta.account.as_deref() != v["account"].as_str() { return Err(ambiguous()) }
        let old = self.meta.slot;
        let ready = Meta { mode: Mode::Ready, slot: if first { 0 } else { 1-old }, v: 1,
            account: Some(text(&v, "account").into()), device: Some(text(&v, "device").into()), last: Some(text(&v, "last").into()) };
        let Value::String(token) = v["access"].take() else { return Err(ambiguous()) };
        let bearer = Zeroizing::new(token);
        self.check()?;
        self.keys.commit(&ready)?;
        // Linearize publication against a sign-out/cancel received during I/O.
        let mut g = self.gate.lock().unwrap();
        if g.barred { return Err(fail("changed")) }
        self.meta = ready;
        if first { self.generation = generation(); g.generation.clone_from(&self.generation); g.pending = false; }
        self.hint = v["accountHint"].as_str().map(str::to_owned);
        self.access = Some(Access { bearer, sent });
        self.phase = "connected";
        self.notice = None;
        drop(g);
        if !first { self.keys.remove(old); }
        Ok(())
    }

    fn renew(&mut self) -> Result<()> {
        let slot = self.meta.slot;
        let old = self.keys.get(slot)?;
        let public = public(&old);
        let next = if self.meta.mode == Mode::Rotating {
            store::public(&self.keys.get(1-slot)?)
        } else {
            let rotating = Meta { mode: Mode::Rotating, ..self.meta.clone() };
            // A prior commit may have failed after rename but before the
            // directory sync or readback. Preserve its pair and finish a
            // durable commit before the first dispatch, even without restart.
            let next = if self.keys.memory.is_none() && self.keys.vault.load()? == rotating {
                store::public(&self.keys.get(1-slot)?)
            } else {
                self.keys.create(1-slot)?
            };
            if public == next { return Err(fail("storage")) }
            self.check()?;
            self.keys.commit(&rotating)?;
            self.meta = rotating;
            next
        };
        self.access = None;
        if public == next { return Err(fail("proof-failed")) }
        let device = self.meta.device.clone().ok_or_else(|| fail("locked"))?;
        let message = format!("omalang-installed-v1\nrenew\n{device}\n{public}\n{next}");
        for delay in [0, 1, 3] {
            self.check()?;
            if delay>0 {
                if self.gate.lock().unwrap().background { return Err(ambiguous()) }
                self.service.wait(delay);
                if self.gate.lock().unwrap().background { return Err(ambiguous()) }
            }
            let signature = old.sign(&SystemRandom::new(), message.as_bytes()).map_err(|_|fail("locked"))?;
            let proof = Zeroizing::new(B64.encode(signature.as_ref()));
            let sent = Instant::now();
            let result = self.call(Op::Renew { device: &device, public: &public, next: &next, proof: &proof })
                .and_then(|v|self.lease(v, sent, false));
            if !matches!(&result, Err(e) if e.uncertain) { return result }
        }
        Err(ambiguous())
    }

    fn ensure(&mut self) -> Result<()> {
        if self.access.as_ref().is_some_and(|a|a.sent.elapsed()<Duration::from_secs(870)) { return Ok(()) }
        if let Err(e) = self.renew() {
            self.failure(e.code)?;
            return Err(e)
        }
        Ok(())
    }

    fn data(&mut self, op: Op<'_>) -> Result<Value> {
        self.ensure()?;
        for attempt in 0..2 {
            self.check()?;
            let token = self.access.as_ref().ok_or_else(|| fail("access-ended"))?;
            let result = self.service.send(&op, Some(token.bearer.as_str()));
            self.check()?;
            let result = result.and_then(|(status, v)|transport::validate(&op, status, v))
                .and_then(|v|if v["account"].as_str() == self.meta.account.as_deref() { Ok(v) } else { Err(ambiguous()) });
            match result {
                Ok(mut v) => {
                    let meta = Meta { last: Some(text(&v, "last").into()), ..self.meta.clone() };
                    if let Err(e) = self.keys.commit(&meta) {
                        self.failure(e.code)?;
                        return Err(e)
                    }
                    self.meta = meta;
                    self.phase = "connected";
                    self.notice = None;
                    // The service envelope has already passed exact validation.
                    // IPC carries the data fields and the local binding instead.
                    let fields = v.as_object_mut().ok_or_else(ambiguous)?;
                    fields.remove("v");
                    fields.remove("op");
                    v["generation"] = json!(self.generation);
                    return Ok(v)
                }
                Err(e) if e.code == "access-ended" && attempt == 0 => {
                    self.access = None;
                    self.ensure()?;
                }
                Err(e) => {
                    if e.code == "access-ended" { self.access = None }
                    self.failure(e.code)?;
                    return Err(e)
                }
            }
        }
        Err(fail("access-ended"))
    }

    fn failure(&mut self, code: &'static str) -> Result<()> {
        match code {
            "proof-failed"|"unavailable" => self.disconnect(code)?,
            "locked" => { self.access = None; self.hint = None; self.phase = "locked"; self.generation = generation(); }
            "changed" => (),
            _ => { self.phase = "offline"; self.notice = Some(code); },
        }
        Ok(())
    }

    fn disconnect(&mut self, code: &'static str) -> Result<()> {
        let m = Meta { mode: Mode::Disconnected, slot: 0, ..self.meta.clone() };
        self.access = None;
        self.hint = None;
        self.generation = generation();
        self.phase = "disconnected";
        self.notice = Some(code);
        self.meta = m.clone();
        let result = self.keys.commit(&m);
        if result.is_err() { self.denial = Some(m); self.phase = "locked"; self.notice = Some("storage"); }
        else { self.cleanup(); }
        result
    }

    fn forget(&mut self, remote: bool) -> Result<()> {
        self.forget_with_clock(remote, Instant::now)
    }

    fn forget_with_clock(&mut self, remote: bool, now: impl FnOnce() -> Instant) -> Result<()> {
        self.initial_locked = false;
        let device = self.meta.device.clone();
        let access = self.access.take();
        let was_owner = device.is_some() && self.meta.mode != Mode::Disconnected;
        self.pending = None;
        self.hint = None;
        self.generation = generation();
        let erased = Meta::erased();
        if self.keys.vault.held() {
            if self.keys.commit(&erased).is_err() {
                self.phase = "locked";
                self.denial = Some(erased);
                return Err(fail("storage"))
            }
        } else if self.phase == "locked" { return Err(fail("storage")) }
        self.denial = None;
        self.meta = erased;
        self.phase = "guest";
        self.cleanup();
        self.keys.vault.clean_temps();
        if self.keys.vault.held() { self.keys.memory = None; }
        // Check at dispatch, after potentially slow local cleanup. The
        // proactive renewal threshold never applies to sign-out.
        let live = access.filter(|a| now().duration_since(a.sent) < Duration::from_secs(900));
        let confirmed = if remote && was_owner {
            if let (Some(d), Some(a)) = (device, live) {
                let op = Op::Disconnect { device: &d };
                self.service.send(&op, Some(a.bearer.as_str())).and_then(|(s, v)|transport::validate(&op, s, v)).is_ok()
            } else { false }
        } else { true };
        self.notice = (!confirmed || self.notice == Some("remote")).then_some("remote");
        Ok(())
    }
}

// Frozen v1 outbound event boundary. Unknown future payloads are kept on
// pull for the queue's deferred validation, never reflected into a push.
fn source(s: &str) -> bool { (1..=128).contains(&s.len()) && s.bytes().all(|b|b.is_ascii_alphanumeric() || b"_-".contains(&b)) }
fn ulid(s: &str) -> bool { s.len() == 26 && s.bytes().all(|b|ALPHABET.contains(&b)) }
fn envelope(e: &Value) -> bool {
    ulid(text(e, "id")) && source(text(e, "device")) && !text(e, "type").is_empty()
         && millis(text(e, "ts")).is_some_and(|t|t >= 1577836800000) && fits(e, 8192)
}

fn prohibited(e: &Value) -> bool {
    matches!(text(e, "type"), "pedagogy_judgment"|"curation_decision") || e.get("clock_offset_days").is_some()
}

fn batch(s: &str, events: &[Value]) -> Result<()> {
    if !source(s) || !(1..=100).contains(&events.len()) || !fits(events, 786432) { return Err(fail("bad-request")) }
    let mut ids = std::collections::HashSet::new();
    for (i, e) in events.iter().enumerate() {
        if !e.is_object() || !ids.insert(text(e, "id")) { return Err(fail("bad-request")) }
        if prohibited(e) { return Err(fail("forbidden")) }
        let mut invalid = fail("invalid-event");
        invalid.extra = json!({ "index": i });
        if !envelope(e) || e["device"] != s { return Err(invalid) }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_|fail("retry"))?;
        if millis(text(e, "ts")).unwrap_or_default()>now.as_millis() as i64+172800000 { return Err(invalid) }
        match event(e) {
            None => return Err(Failure { code: "unsupported", ..invalid }),
            Some(false) => return Err(invalid),
            Some(true) => (),
        }
    }
    Ok(())
}

fn one(s: &str, choices: &str) -> bool { choices.split_ascii_whitespace().any(|c|c == s) }
fn hex(s: &str, n: usize) -> bool { s.len() == n && s.bytes().all(lower_hex) }
fn bounded(s: &str, max: usize) -> bool { !s.is_empty() && s.len() <= max }
fn int(v: &Value, min: u64, max: u64) -> bool { v.as_u64().is_some_and(|n|(min..=max).contains(&n)) }
fn list(v: &Value, max: usize, f: impl Fn(&str) -> bool) -> bool {
    v.as_array().is_some_and(|a|a.len() <= max && a.iter().all(|s|s.as_str().is_some_and(&f)))
}

fn lang(s: &str) -> bool {
    let mut parts = s.split('-');
    let base = parts.next().unwrap_or_default();
    s.len() <= 32 && (2..=3).contains(&base.len()) && base.bytes().all(|b|b.is_ascii_lowercase())
         && parts.all(|p|!p.is_empty() && p.bytes().all(|b|b.is_ascii_alphanumeric()))
}

fn slug(s: &str) -> bool { s.split('-').all(|p|!p.is_empty() && p.bytes().all(|b|b.is_ascii_lowercase() || b.is_ascii_digit())) }
fn concept(s: &str) -> bool { s.split_once('-').is_some_and(|(l, c)|l.len() == 2 && lang(l) && slug(c)) }
fn identifier(s: &str, max: usize) -> bool { bounded(s, max) && s.bytes().all(|b|b.is_ascii_alphanumeric() || b"._:-".contains(&b)) }
fn prefixed(s: &str, prefix: &str) -> bool { s.strip_prefix(prefix).is_some_and(|id|identifier(id, 120)) }
fn sentence(s: &str) -> bool {
    prefixed(s, "sent_") || s.split_once("-gram-").is_some_and(|(l, id)|one(l, "da de ee es fi fr it no pt ru sv uk") && hex(id, 12))
}

fn setting(p: &Value) -> Option<bool> {
    if !exact(p, "key value") { return Some(false) }
    let s = text(p, "value");
    Some(match text(p, "key") {
        "language" => lang(s), "learn_at_once" => int(&p["value"], 1, 100), "forgiving_case" => p["value"].is_boolean(),
        "exercise_types" => one(s, "flip mc typed flip,mc flip,typed mc,typed flip,mc,typed"),
        "sentence_practice" => one(s, "typed multiple_choice"),
        k if k.starts_with("learning_mode:") => lang(&k[14..]) && one(s, "guided self_directed"),
        _ => return None,
    })
}

// handler.ts:1073–1384. Check only evidence already present on the event.
fn attempt_concept(s: &str) -> bool {
    // ECMAScript trim includes the BOM and excludes NEXT LINE.
    bounded(s, 256) && s.chars().any(|c| c == '\u{85}' || (!c.is_whitespace() && c != '\u{feff}'))
}

fn hidden_variant(v: &Value) -> bool {
    v.as_str().is_some_and(|s| bounded(s, 128)
        && !s.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')))
}

fn word(s: &str) -> bool {
    use glib::{Unichar, UnicodeType::*};
    let letter = |c: char| matches!(c.unicode_type(),
        LowercaseLetter | ModifierLetter | OtherLetter | TitlecaseLetter | UppercaseLetter);
    let mut chars = s.chars();
    if s.len() > 128 || !chars.next().is_some_and(letter) {
        return false;
    }
    let mut separator = false;
    for c in chars {
        if letter(c) || c.is_mark() {
            separator = false;
        } else if !separator && matches!(c, '\'' | '’' | '-') {
            separator = true;
        } else {
            return false;
        }
    }
    !separator
}

fn soft_miss(v: &Value) -> bool {
    if exact(v, "") {
        return true;
    }
    if !exact(v, "typed_text normalized_text") {
        return false;
    }
    let typed = text(v, "typed_text");
    let normalized = text(v, "normalized_text");
    // Swedish uses the default Unicode lowercase mapping. Compose before
    // lowercasing, and compare without changing either supplied string.
    word(typed) && word(normalized)
        && glib::normalize(typed, glib::NormalizeMode::DefaultCompose).as_str().to_lowercase() == normalized
}

fn attempt_integer(v: &Value, min: u32, max: u32) -> bool {
    // Number.isInteger also accepts an integral JSON decimal such as 1.0.
    if v.is_f64() {
        return v.as_f64().is_some_and(|n| n.fract() == 0.0 && (f64::from(min)..=f64::from(max)).contains(&n));
    }
    int(v, min.into(), max.into())
}

fn attempt(p: &Value, language: bool) -> bool {
    let mode = text(p, "mode");
    let outcome = text(p, "outcome");
    let optional_count = |key: &str, min, max| p.get(key).is_none_or(|v| attempt_integer(v, min, max));
    if p.get("hint_used").is_some_and(|v| !v.is_boolean()) {
        return false;
    }
    if text(p, "context") != "cloze" {
        return allowed_fields(p, "context mode outcome rating selected_distractor hint_used typed_submissions response_ms graduation_misses confirmed_failure hidden_variant")
            && one(text(p, "context"), "learn review practice")
            && one(mode, "flip_fwd flip_back mc_fwd mc_back typed gender")
            && one(outcome, "correct incorrect graded revealed")
            && optional_count("rating", 1, 4)
            && p.get("selected_distractor").is_none_or(|v| v.as_str().is_some_and(|s| s.len() <= 256))
            && optional_count("typed_submissions", 0, 20)
            && optional_count("response_ms", 0, 600000)
            && optional_count("graduation_misses", 0, 100)
            && p.get("confirmed_failure").is_none_or(Value::is_boolean)
            && p.get("hidden_variant").is_none_or(|v| mode == "typed" && outcome == "correct" && hidden_variant(v));
    }
    let typed = one(mode, "typed cloze_typed");
    let answer = text(p, "answer_match");
    let correct = one(answer, "exact accepted_variant optional_affix_variant");
    let failure = text(p, "failure_class");
    let classification = text(p, "classification_source");
    let classified = p.get("failure_class").is_some() || p.get("classification_source").is_some();
    let submissions = if typed {
        attempt_integer(&p["typed_submissions"], if correct { 1 } else { 2 }, 2)
    } else {
        one(mode, "multiple_choice english_definition") && p.get("typed_submissions").is_none()
    };
    language && submissions
        && allowed_fields(p, "context mode outcome sentence_id sentence_revision_id occurrence_id cloze_content_version answer_match typed_submissions response_ms failure_class classification_source hint_used hint_level surface soft_miss hidden_variant")
        && prefixed(text(p, "sentence_id"), "sent_") && prefixed(text(p, "sentence_revision_id"), "srev_")
        && prefixed(text(p, "occurrence_id"), "occ_") && hex(text(p, "cloze_content_version"), 64)
        && attempt_integer(&p["response_ms"], 0, 600000)
        && p.get("hint_level").is_none_or(|n| attempt_integer(n, 1, 3) && p["hint_used"] == true)
        && p.get("surface").is_none_or(|v| v.as_str().is_some_and(|s| (1..=64).contains(&s.chars().count())))
        && (if correct { outcome == "correct" && !classified } else { one(outcome, "incorrect revealed") && one(answer, "diagnostic_form orthographic_near_match no_match") })
        && (!classified || one(failure, "target_recall form_production spelling surrounding_context defective_item") &&
            (classification == "learner" || classification == "system" && matches!((answer, failure), ("diagnostic_form", "form_production")|("orthographic_near_match", "spelling"))))
        && p.get("hidden_variant").is_none_or(|v| typed && answer == "accepted_variant" && hidden_variant(v))
        && p.get("soft_miss").is_none_or(|v| typed && outcome == "incorrect" && answer == "no_match" && !classified && soft_miss(v))
}

fn report(e: &Value) -> bool {
    let c = text(e, "concept");
    let opaque = |s: &str|s.strip_prefix("reader:r:").is_some_and(ulid);
    let route = |s: &str|one(s, "home lesson review reader library settings account other");
    let reader = c.to_ascii_lowercase().starts_with("reader:") || e["screen"] == "reader";
    if c.is_empty() || reader && !opaque(c) || c.strip_prefix("app:").is_some_and(|s|!route(s))
         || e.get("lang").is_some_and(|_|text(e, "lang").len()>3) { return false }
    if e["type"] == "report_retract" { return e.get("cancels").is_none_or(|v|list(v, 8192, opaque)) }
    let screen = text(e, "screen");
    let card = &e["card"];
    if reader && c != format!("reader:r:{}", text(e, "id")) || !one(text(e, "kind"), "wrong_translation wrong_synonym too_early bad_notion wrong_pos other")
         || !allowed_fields(card, "target syns en def teaching_cue_en") || !card["target"].is_string()
         || !list(&card["syns"], 8192, |_|true) || ["en", "def", "teaching_cue_en"].iter().any(|k|card.get(*k).is_some_and(|v|!v.is_string()))
         || e.get("note").is_some_and(|v|!v.as_str().is_some_and(|s|s.len() <= 2048))
         || e.get("remove").is_some_and(|v|v != true)
         || e.get("route").is_some_and(|_|!route(text(e, "route")))
         || e.get("screen").is_some_and(|_|!one(screen, "vocab_card sentence grammar_exercise grammar_explanation reader app"))
         || e.get("look").is_some_and(|_|!one(text(e, "look"), "forest lakeland"))
         || e.get("build").is_some_and(|_|!identifier(text(e, "build"), 40) || !text(e, "build").as_bytes()[0].is_ascii_alphanumeric())
         || e.get("reasons").is_some_and(|v|!list(v, 10, |s|s.split_once('.').is_some_and(|(a, b)|[a, b].iter().all(|s|!s.is_empty() && s.bytes().all(|b|b == b'_' || b.is_ascii_lowercase()))))) { return false }
    for (key, prefix) in [("sentence_id", "sent_"), ("sentence_revision_id", "srev_"), ("occurrence_id", "occ_")] {
        if e.get(key).is_some() && (reader || !one(screen, "sentence grammar_exercise grammar_explanation")
             || !(prefixed(text(e, key), prefix) || key == "sentence_id" && screen != "sentence" && sentence(text(e, key)))) { return false }
    }
    let g = &e["grammar"];
    if e.get("grammar").is_none() && !c.starts_with("grammar:") { return true }
    let lesson = text(g, "lesson_id");
    exact(g, "lesson_id exercise_index exercise_type sentence") && slug(lesson) && lesson.len() <= 256
         && int(&g["exercise_index"], 0, 10000) && one(text(g, "exercise_type"), "J2 C1 C3")
         && c == format!("grammar:{lesson}:{}", g["exercise_index"]) && e["kind"] == "other"
         && !text(e, "note").trim().is_empty() && bounded(text(g, "sentence").trim(), 2048)
         && exact(card, "target syns") && card["target"] == g["sentence"] && list(&card["syns"], 0, |_|true)
}

fn event(e: &Value) -> Option<bool> {
    let kind = text(e, "type");
    let p = &e["payload"];
    let c = text(e, "concept");
    let l = text(e, "lang");
    let has_lang = e.get("lang").is_some();
    if has_lang && !lang(l) { return Some(false) }
    let fields = |names: &str|allowed_fields(e, &format!("id device ts type {names}"));
    Some(match kind {
        "setting_changed" => fields("payload") && setting(p)?,
        "progress_reset" => fields("lang"),
        "mark_known"|"mark_unknown"|"custom_remove" => fields("concept lang") && !c.is_empty(),
        "custom_add" => fields("concept lang source notion") && !c.is_empty() && e.get("source").is_none_or(|_|one(text(e, "source"), "search reader")) && e.get("notion").is_none_or(Value::is_string),
        "set_relevance" => fields("payload") && exact(p, "theme r lesson") && p["theme"].is_string() && p["lesson"].is_string() && p["r"].is_number(),
        "set_personal_adjustment" => fields("payload") && exact(p, "lesson u") && !text(p, "lesson").is_empty() && p["u"].as_i64().is_some_and(|u|(-2..=2).contains(&u)),
        "attempt" => fields("lang concept payload") && attempt_concept(c) && attempt(p, has_lang),
        "review" => fields("lang concept mode rating cloze_item_key occurrence_id sentence_id sentence_revision_id payload") && !c.is_empty()
             && one(text(e, "mode"), "flip_fwd flip_back mc typed cloze_typed cloze_mc") && int(&e["rating"], 1, 4)
             && ["cloze_item_key", "occurrence_id", "sentence_id", "sentence_revision_id"].iter().all(|k|e.get(*k).is_none_or(Value::is_string))
             && (e.get("payload").is_none() || allowed_fields(p, "step learning_step immediate_review") && p.get("step").is_none_or(Value::is_boolean)
                 && p.get("immediate_review").is_none_or(Value::is_boolean) && p.get("learning_step").is_none_or(|_|one(text(p, "learning_step"), "graduation immediate_review"))),
        "report_retract" => fields("concept lang cancels") && report(e),
        "report_error" => fields("concept lang kind note grammar card screen reasons remove sentence_id sentence_revision_id occurrence_id build look route") && report(e),
        "lesson_reached" => has_lang && fields("lang payload") && exact(p, "lesson_id") && bounded(text(p, "lesson_id"), 64),
        "sentence_practice" => has_lang && fields("lang payload") && allowed_fields(p, "result mode") && one(text(p, "result"), "served none_open all_done") && p.get("mode").is_none_or(|_|one(text(p, "mode"), "review learn")),
        _ => return study_event(e, kind).map(|ok|ok && has_lang),
    })
}

fn pathway(s: &str) -> bool {
    bounded(s, 64) && s.as_bytes()[0].is_ascii_lowercase() && s.bytes().all(|b|b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn study_event(e: &Value, kind: &str) -> Option<bool> {
    let s = |k: &str|text(e, k);
    let time = |k: &str|millis(s(k)).is_some();
    let fields = |names: &str|allowed_fields(e, &format!("id device ts type lang {names}"));
    let session = !s("session_id").is_empty();
    let lesson = slug(s("lesson_id")) && bounded(s("lesson_revision"), 64);
    let revision = int(&e["base_concept_state_revision"], 0, 2147483647);
    let exercise = |s: &str|s.strip_prefix("gex_").is_some_and(|id|hex(id, 16));
    let batch = e.get("batch_id").is_none_or(|_|ulid(s("batch_id")));
    Some(match kind {
        "sentence_exposed" => fields("session_id presentation_id sentence_id sentence_revision_id novelty_key source_mode concept_ids facet_ids exposed_at")
             && bounded(s("session_id"), 128) && bounded(s("presentation_id"), 128)
             && prefixed(s("sentence_id"), "sent_") && prefixed(s("sentence_revision_id"), "srev_")
             && hex(s("novelty_key"), 64) && one(s("source_mode"), "lesson_example lesson_check grammar_drill concept_review cloze")
             && e.get("concept_ids").is_none_or(|v|list(v, 16, |id|id.len() <= 128)) && e.get("facet_ids").is_none_or(|v|list(v, 32, |id|id.len() <= 64)) && time("exposed_at"),
        "grammar_lesson_completed" => fields("lesson_id") && slug(s("lesson_id")) && s("lesson_id").len() <= 256,
        "grammar_step_completed" => fields("session_id lesson_id lesson_revision concept_id step_id step_index facet_ids example_sentence_ids completed_at")
             && session && lesson && concept(s("concept_id")) && slug(s("step_id")) && int(&e["step_index"], 0, 17)
             && list(&e["facet_ids"], 16, slug) && list(&e["example_sentence_ids"], 32, sentence) && time("completed_at"),
        "grammar_attempt" => fields("session_id presentation_id exercise_instance_id sentence_id sentence_revision_id concept_ids facet_ids answer_mode outcome first_attempt assisted explanation_opened hint_level retry_count response_ms attempted_at")
             && session && !s("presentation_id").is_empty() && exercise(s("exercise_instance_id")) && sentence(s("sentence_id")) && prefixed(s("sentence_revision_id"), "srev_")
             && list(&e["concept_ids"], 16, concept) && e["concept_ids"].get(0).is_some() && list(&e["facet_ids"], 32, slug)
             && one(s("answer_mode"), "typed multiple_choice choice_blank meaning_discrimination form_identification ending_selection linked_blanks constrained_transformation word_order")
             && one(s("outcome"), "correct incorrect revealed") && e["first_attempt"].is_boolean() && e["assisted"].is_boolean() && e["explanation_opened"].is_boolean()
             && e.get("hint_level").is_none_or(|v|int(v, 0, 8)) && int(&e["retry_count"], 0, 10) && int(&e["response_ms"], 0, 600000) && time("attempted_at"),
        "grammar_lesson_completed_v2" => fields("session_id lesson_id lesson_revision primary_concept_id covered_facets completed_at coverage_transition_id base_concept_state_revision")
             && session && lesson && concept(s("primary_concept_id")) && list(&e["covered_facets"], 16, slug) && e["covered_facets"].get(0).is_some() && time("completed_at")
             && (8..=128).contains(&s("coverage_transition_id").len()) && revision,
        "grammar_record_completed" => fields("session_id record_id curriculum_id exercised_facets exercise_instance_ids completed_at")
             && bounded(s("session_id"), 128) && s("record_id").strip_prefix("cr-").is_some_and(slug) && bounded(s("curriculum_id"), 64)
             && list(&e["exercised_facets"], 16, slug) && e["exercised_facets"].get(0).is_some() && list(&e["exercise_instance_ids"], 64, exercise) && time("completed_at"),
        "grammar_concept_review_completed" => {
            let common = "concept_id source transition_id base_concept_state_revision scheduler_version policy_id session_id";
            let rating = |k: &str|one(s(k), "Again Hard Good Easy");
            concept(s("concept_id")) && (8..=128).contains(&s("transition_id").len()) && revision
                 && !s("scheduler_version").is_empty() && !s("policy_id").is_empty() && e.get("session_id").is_none_or(Value::is_string)
                 && match s("source") {
                    "batch" => fields(&format!("{common} batch_id attempt_ids derived_rating learner_rating applied_rating rating_source override item_count correct_first_attempt_count assisted_count facets_covered production_met completed_at"))
                         && !s("batch_id").is_empty() && list(&e["attempt_ids"], 8192, |_|true)
                         && rating("derived_rating") && rating("applied_rating") && (e["learner_rating"].is_null() || rating("learner_rating"))
                         && one(s("rating_source"), "derived learner") && e["override"].is_boolean() && int(&e["item_count"], 0, 2147483647)
                         && ["correct_first_attempt_count", "assisted_count"].iter().all(|k|e.get(*k).is_none_or(|v|int(v, 0, 2147483647)))
                         && e.get("facets_covered").is_none_or(|v|list(v, 8192, slug)) && e.get("production_met").is_none_or(Value::is_boolean) && time("completed_at"),
                    "learner_action" => fields(&format!("{common} action rating action_at interval_days target_due action_session_id initial_stability initial_difficulty initialization_source"))
                         && s("action") == "review_much_later" && s("rating") == "Manual" && e["interval_days"] == 180 && !s("action_session_id").is_empty()
                         && one(s("initialization_source"), "existing_card easy_preview") && e.get("initial_stability").is_none_or(Value::is_number) && e.get("initial_difficulty").is_none_or(Value::is_number)
                         && millis(s("target_due")).zip(millis(s("action_at"))).is_some_and(|(t, a)|t-a == 180*86400000),
                    _ => false,
                }
        }
        "grammar_point_met" => fields("point_id met_at") && slug(s("point_id")) && s("point_id").len() <= 128 && time("met_at"),
        "grammar_point_learned" => fields("point_id via learned_at") && slug(s("point_id")) && s("point_id").len() <= 128 && s("via") == "guided" && time("learned_at"),
        "guided_checked_card_completed" => {
            let evidence = s("evidence_key").split_once(".L").is_some_and(|(prefix, n)| {
                let base = prefix.strip_suffix(|c: char|c.is_ascii_lowercase()).unwrap_or(prefix);
                base.is_ascii() && (4..=5).contains(&base.len()) && base[..2].bytes().all(|b|b.is_ascii_uppercase())
                     && base[2..].bytes().all(|b|b.is_ascii_digit()) && bounded(n, 2) && n.bytes().all(|b|b.is_ascii_digit())
            });
            fields("evidence_key evidence_version lesson_ordinal node_index card_id") && evidence && e["evidence_version"] == 1
                 && int(&e["lesson_ordinal"], 1, 100000) && int(&e["node_index"], 0, 100000) && identifier(s("card_id"), 128) && s("card_id").as_bytes()[0].is_ascii_alphanumeric()
        }
        "pathway_reveal_seen" => fields("pathway_id") && pathway(s("pathway_id")),
        "pathway_unlock" => fields("pathway_id source content_version frontier_index frontier_p threshold_p release_index batch_id") && pathway(s("pathway_id"))
             && one(s("source"), "frontier rollout") && bounded(s("content_version"), 64) && batch && int(&e["frontier_index"], 0, 100000)
             && int(&e["release_index"], 0, 100000) && ["frontier_p", "threshold_p"].iter().all(|k|e.get(*k).is_some_and(|v|v.is_number() || v.is_null())),
        "checkpoint_reached"|"checkpoint_seen"|"checkpoint_words"|"checkpoint_sentences" => checkpoint(e, kind) && batch,
        _ => return None,
    })
}

fn checkpoint(e: &Value, kind: &str) -> bool {
    let key = text(e, "lake_key");
    let parts = key.split('|').collect::<Vec<_>>();
    let [l, epoch, schedule, lake] = parts.as_slice() else { return false };
    if *l != text(e, "lang") || l.len()>3 || !hex(schedule, 16) || !cursor(lake).is_some_and(|n|(1..=9999).contains(&n))
         || !(millis(epoch).is_some() || epoch.len() == 20 && epoch.strip_suffix('Z').is_some_and(|s|millis(&format!("{s}.000Z")).is_some())) { return false }
    let fields = |names: &str|allowed_fields(e, &format!("id device ts type lang lake_key {names}"));
    let words = list(&e["words"], 2000, |s|identifier(s, 64));
    let sid = |s: &str|prefixed(s, "sent_");
    match kind {
        "checkpoint_seen" => fields(""),
        "checkpoint_words" => fields("reached_id part words") && ulid(text(e, "reached_id")) && int(&e["part"], 1, 100) && words && e["words"].get(0).is_some(),
        "checkpoint_sentences" => {
            let Some(ids) = e["ids"].as_array() else { return false };
            fields("reached_id release ordinal_watermark count ids deferred") && ulid(text(e, "reached_id")) && list(&e["ids"], 50, sid)
                 && match e["deferred"].as_bool() {
                    Some(true) => e.get("release") == Some(&Value::Null) && e.get("ordinal_watermark") == Some(&Value::Null) && e["count"] == 0 && ids.is_empty(),
                    Some(false) => hex(text(e, "release"), 64) && int(&e["ordinal_watermark"], 0, 100000000) && int(&e["count"], ids.len() as u64, 1000000)
                         && ids.iter().filter_map(Value::as_str).collect::<std::collections::HashSet<_>>().len() == ids.len(),
                    _ => false,
                }
        }
        _ => {
            let snap = &e["snapshot"];
            fields("lake_index at n schedule_id content_version reset_epoch unlocks words words_total words_parts snapshot sentences_new sentences_new_count grammar_new reader_new batch_id")
                 && e["lake_index"].as_u64() == cursor(lake) && text(e, "reset_epoch") == *epoch && text(e, "schedule_id") == *schedule
                 && int(&e["at"], 1, 100000) && int(&e["n"], e["at"].as_u64().unwrap_or_default(), 100000) && bounded(text(e, "content_version"), 64)
                 && list(&e["unlocks"], 20, |s|one(s, "feature:grammar feature:sentences feature:reader") || s.strip_prefix("pathway:").is_some_and(pathway))
                 && words && int(&e["words_total"], 0, 1000000) && e.get("words_parts").is_none_or(|v|int(v, 1, 100))
                 && allowed_fields(snap, "learned_digest sentence_release") && bounded(text(snap, "learned_digest"), 128)
                 && snap.get("sentence_release").is_none_or(|_|bounded(text(snap, "sentence_release"), 128))
                 && list(&e["sentences_new"], 50, sid) && e.get("sentences_new_count").is_none_or(|v|int(v, 0, 1000000))
                 && list(&e["grammar_new"], 200, concept) && list(&e["reader_new"], 200, |id|identifier(id, 128))
        }
    }
}

#[cfg(test)]
mod tests;
